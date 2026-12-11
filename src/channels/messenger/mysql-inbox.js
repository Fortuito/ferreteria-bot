export function createMySqlMessengerInbox(db) {
  return {
    async enqueue(events) {
      await db.query(
        `INSERT INTO messenger_inbox (page_id, sender_id, message_id, event_ms, incoming_text)
         VALUES ? ON DUPLICATE KEY UPDATE message_id = messenger_inbox.message_id`,
        [events.map(({ pageId, senderId, messageId, timestamp, text }) => [pageId, senderId, messageId, timestamp, text])]
      );
    },

    async next(pageId) {
      const [[job]] = await db.execute(
        `SELECT CAST(job.inbox_id AS CHAR) AS id, job.page_id AS pageId, job.sender_id AS senderId,
                job.event_ms AS timestamp, job.incoming_text AS text, job.reply_text AS reply,
                job.state, job.next_part AS nextPart, job.attempts
         FROM messenger_inbox AS job
         WHERE job.page_id = ? AND job.state IN ('pending', 'ready') AND job.available_at <= UTC_TIMESTAMP(3)
           AND NOT EXISTS (
             SELECT 1 FROM messenger_inbox AS earlier
             WHERE earlier.page_id = job.page_id AND earlier.sender_id = job.sender_id
               AND earlier.state IN ('pending', 'ready')
               AND (earlier.event_ms < job.event_ms
                 OR (earlier.event_ms = job.event_ms AND earlier.inbox_id < job.inbox_id))
           )
         ORDER BY job.event_ms, job.inbox_id LIMIT 1`,
        [pageId]
      );
      return job ?? null;
    },

    async findContact(pageId, senderId) {
      const [[contact]] = await db.execute(
        `SELECT conversation_id AS conversationId, last_event_ms AS lastEvent
         FROM messenger_contacts WHERE page_id = ? AND sender_id = ?`,
        [pageId, senderId]
      );
      return contact ?? null;
    },

    async saveReply(job, contact, { conversationId, reply }) {
      const [updated] = await db.execute(
        `UPDATE messenger_inbox
         SET state = 'ready', reply_text = ?, incoming_text = NULL, attempts = 0,
             available_at = UTC_TIMESTAMP(3), last_error = NULL
         WHERE inbox_id = ? AND state = 'pending'`,
        [reply, job.id]
      );
      if (updated.affectedRows !== 1) throw new Error('El evento de Messenger ya tiene una respuesta.');
      if (contact) {
        await db.execute(
          'UPDATE messenger_contacts SET last_event_ms = ? WHERE page_id = ? AND sender_id = ?',
          [job.timestamp, job.pageId, job.senderId]
        );
      } else {
        await db.execute(
          'INSERT INTO messenger_contacts (page_id, sender_id, conversation_id, last_event_ms) VALUES (?, ?, ?, ?)',
          [job.pageId, job.senderId, conversationId, job.timestamp]
        );
      }
    },

    async advance(job, sentAll) {
      await db.execute(
        `UPDATE messenger_inbox
         SET next_part = next_part + 1, state = ?, reply_text = IF(?, NULL, reply_text),
             attempts = 0, last_error = NULL
         WHERE inbox_id = ? AND state = 'ready' AND next_part = ?`,
        [sentAll ? 'sent' : 'ready', sentAll, job.id, job.nextPart]
      );
    },

    async fail(job, code, retryAfterSeconds) {
      if (retryAfterSeconds === null) {
        await db.execute(
          `UPDATE messenger_inbox
           SET state = 'failed', attempts = attempts + 1, last_error = ?, incoming_text = NULL, reply_text = NULL
           WHERE inbox_id = ? AND state = ? AND next_part = ?`,
          [code, job.id, job.state, job.nextPart]
        );
        return;
      }
      await db.execute(
        `UPDATE messenger_inbox
         SET attempts = attempts + 1, last_error = ?, available_at = TIMESTAMPADD(SECOND, ?, UTC_TIMESTAMP(3))
         WHERE inbox_id = ? AND state = ? AND next_part = ?`,
        [code, retryAfterSeconds, job.id, job.state, job.nextPart]
      );
    }
  };
}

export function createMessengerPageLock(pool, pageId) {
  const lock = `ferreteria:messenger:${pageId}`;
  return async function withPageLock(work) {
    const connection = await pool.getConnection();
    let locked = false;
    try {
      const [[status]] = await connection.execute('SELECT GET_LOCK(?, 0) AS acquired', [lock]);
      locked = Number(status.acquired) === 1;
      return locked ? await work(createMySqlMessengerInbox(connection)) : false;
    } finally {
      // An advisory lock belongs to the connection, so a failed release must never be pooled.
      try {
        if (locked) await connection.execute('SELECT RELEASE_LOCK(?)', [lock]);
        connection.release();
      } catch (error) {
        connection.destroy();
        throw error;
      }
    }
  };
}

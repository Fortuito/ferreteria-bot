import { ConversationConflictError } from '../application/chat-errors.js';

export function createMySqlConversationStore(pool) {
  return {
    async load(id, limit) {
      const [rows] = await pool.query(
        `SELECT c.revision, t.user_message, t.assistant_message
         FROM conversations c
         LEFT JOIN conversation_turns t ON t.conversation_id = c.id
         WHERE c.id = ?
         ORDER BY t.turn_number DESC
         LIMIT ?`,
        [id, limit]
      );
      if (!rows.length) return null;
      return {
        revision: rows[0].revision,
        turns: rows
          .filter((row) => row.user_message !== null)
          .reverse()
          .map((row) => ({ message: row.user_message, reply: row.assistant_message }))
      };
    },

    async append({ id, expectedRevision, message, ...response }, finalize) {
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        const turnNumber = (expectedRevision ?? 0) + 1;
        if (expectedRevision === null) {
          await connection.execute('INSERT INTO conversations (id, revision) VALUES (?, ?)', [id, turnNumber]);
        } else {
          const [result] = await connection.execute(
            'UPDATE conversations SET revision = ? WHERE id = ? AND revision = ?',
            [turnNumber, id, expectedRevision]
          );
          if (result.affectedRows !== 1) throw new ConversationConflictError();
        }
        const saved = finalize ? await finalize(connection) : response;
        await connection.execute(
          `INSERT INTO conversation_turns (conversation_id, turn_number, user_message, assistant_message, sources)
           VALUES (?, ?, ?, ?, ?)`,
          [id, turnNumber, message, saved.reply, JSON.stringify(saved.sources)]
        );
        await connection.commit();
        return saved;
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }
    }
  };
}

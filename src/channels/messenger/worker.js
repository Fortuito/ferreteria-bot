import { setTimeout as delay } from 'node:timers/promises';
import { MessengerSendError } from './graph-client.js';

const replyLimit = 2000;
const responseWindowMs = 24 * 60 * 60 * 1000;
const maxAttempts = 5;

export function splitReply(reply) {
  const parts = [];
  let remaining = reply.trim();
  while (remaining.length > replyLimit) {
    let end = replyLimit;
    const separator = Math.max(remaining.lastIndexOf('\n', end - 1), remaining.lastIndexOf(' ', end - 1));
    if (separator > replyLimit / 2) end = separator;
    const lastCode = remaining.charCodeAt(end - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) end -= 1;
    parts.push(remaining.slice(0, end).trimEnd());
    remaining = remaining.slice(end).trimStart();
  }
  if (remaining) parts.push(remaining);
  return parts;
}

export function createMessengerWorker({ pageId, withPageLock, processMessage, sendText, logger = console, clock = Date.now }) {
  async function processPending(inbox, job) {
    const contact = await inbox.findContact(job.pageId, job.senderId);
    if (contact && Number(job.timestamp) < Number(contact.lastEvent)) {
      await inbox.fail(job, 'late_event', null);
      return;
    }
    await processMessage({ conversationId: contact?.conversationId, message: job.text },
      ({ messengerInbox }, turn) => messengerInbox.saveReply(job, contact, turn));
  }

  function processNext() {
    return withPageLock(async (inbox) => {
      const job = await inbox.next(pageId);
      if (!job) return false;
      if (clock() - Number(job.timestamp) >= responseWindowMs) {
        await inbox.fail(job, 'window_expired', null);
        return true;
      }

      try {
        if (job.state === 'pending') {
          await processPending(inbox, job);
        } else {
          const parts = splitReply(job.reply);
          const part = parts[job.nextPart];
          if (!part) throw new MessengerSendError('missing_reply_part', false);
          await sendText(job.senderId, part);
          await inbox.advance(job, job.nextPart + 1 === parts.length);
        }
      } catch (error) {
        const sendFailure = error instanceof MessengerSendError;
        const recurring = !sendFailure || error.retryable;
        const retryAfter = recurring && job.attempts + 1 < maxAttempts ? 2 ** (job.attempts + 1) : null;
        const code = sendFailure ? error.code : job.state === 'pending' ? 'processing_failed' : 'delivery_write_failed';
        await inbox.fail(job, code, retryAfter);
        logger.warn('Fallo de Messenger.', { stage: job.state, code, retrying: retryAfter !== null });
      }
      return true;
    });
  }

  function start() {
    const controller = new AbortController();
    const task = (async () => {
      while (!controller.signal.aborted) {
        try {
          if (await processNext()) continue;
        } catch {
          logger.warn('La bandeja de Messenger está temporalmente inaccesible.');
        }
        await delay(500, undefined, { signal: controller.signal }).catch((error) => {
          if (!controller.signal.aborted) throw error;
        });
      }
    })();
    return async () => {
      controller.abort();
      await task;
    };
  }

  return { processNext, start };
}

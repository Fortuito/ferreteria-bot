import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { TextDecoder } from 'node:util';
import express from 'express';

const eventBody = express.raw({ type: 'application/json', limit: '2mb', inflate: false });
const idPattern = /^\d{1,32}$/;
const messageIdPattern = /^[\x21-\x7e]{1,255}$/;
const utf8 = new TextDecoder('utf-8', { fatal: true });

function tokenMatches(input, expected) {
  if (typeof input !== 'string') return false;
  const digest = (value) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(input), digest(expected));
}

function signed(rawBody, signature, appSecret) {
  if (typeof signature !== 'string' || !/^sha256=[\da-f]{64}$/i.test(signature)) return false;
  const expected = createHmac('sha256', appSecret).update(rawBody).digest();
  return timingSafeEqual(expected, Buffer.from(signature.slice(7), 'hex'));
}

function textEvent(event, pageId) {
  const senderId = event?.sender?.id;
  const message = event?.message;
  const timestamp = event?.timestamp;
  if (typeof senderId !== 'string' || !idPattern.test(senderId) || senderId === pageId
    || event.recipient?.id !== pageId || message?.is_echo || message?.is_deleted || message?.is_unsupported
    || typeof message?.mid !== 'string' || !messageIdPattern.test(message.mid)
    || !Number.isSafeInteger(timestamp) || timestamp <= 0 || typeof message.text !== 'string') {
    return null;
  }
  const text = message.text.trim();
  if (!text || text.length > 2000) return null;
  return { pageId, senderId, messageId: message.mid, timestamp, text };
}

function readEvents(body, pageId) {
  if (body?.object !== 'page' || !Array.isArray(body.entry)) return [];
  return body.entry
    .filter((entry) => entry?.id === pageId && Array.isArray(entry.messaging))
    .flatMap((entry) => entry.messaging.map((event) => textEvent(event, pageId)).filter(Boolean));
}

export function createMessengerWebhook({ pageId, verifyToken, appSecret, inbox, logger = console }) {
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  app.get('/webhook/messenger', (req, res) => {
    const challenge = req.query['hub.challenge'];
    if (req.query['hub.mode'] !== 'subscribe' || !tokenMatches(req.query['hub.verify_token'], verifyToken)) {
      return res.sendStatus(403);
    }
    if (typeof challenge !== 'string' || !challenge || challenge.length > 256) return res.sendStatus(400);
    res.type('text/plain').send(challenge);
  });

  app.post('/webhook/messenger', eventBody, async (req, res) => {
    if (!Buffer.isBuffer(req.body)) return res.sendStatus(415);
    if (!signed(req.body, req.get('X-Hub-Signature-256'), appSecret)) return res.sendStatus(401);
    let body;
    try {
      body = JSON.parse(utf8.decode(req.body));
    } catch {
      return res.sendStatus(400);
    }
    const events = readEvents(body, pageId);
    if (events.length) await inbox.enqueue(events);
    res.type('text/plain').send('EVENT_RECEIVED');
  });

  app.use((_req, res) => res.sendStatus(404));
  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.status === 400 || error.status === 413 || error.status === 415) return res.sendStatus(error.status);
    logger.error('No se pudo guardar la notificación de Messenger.', { code: error.code });
    return res.sendStatus(503);
  });
  return app;
}

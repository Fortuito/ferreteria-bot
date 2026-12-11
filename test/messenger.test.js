import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { createMessengerSender, MessengerSendError } from '../src/channels/messenger/graph-client.js';
import { createMessengerWebhook } from '../src/channels/messenger/webhook-app.js';
import { splitReply } from '../src/channels/messenger/worker.js';
import { messengerConfig } from '../src/config.js';

const pageId = '10000001234';
const senderId = '10000009999';
const appSecret = 'test-signer-secret';
const verifyToken = 'test-verify-token';

function signature(body) {
  return `sha256=${createHmac('sha256', appSecret).update(body).digest('hex')}`;
}

async function start(t, enqueue) {
  const app = createMessengerWebhook({
    pageId, verifyToken, appSecret, inbox: { enqueue }, logger: { error() {} }
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

test('la verificación devuelve el desafío en texto plano y requiere el token configurado', async (t) => {
  const base = await start(t, () => assert.fail('El desafío no debe acceder a la bandeja.'));
  const url = new URL('/webhook/messenger', base);
  url.search = new URLSearchParams({
    'hub.mode': 'subscribe', 'hub.verify_token': verifyToken, 'hub.challenge': '1158201444'
  });
  const response = await fetch(url);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/plain/);
  assert.equal(await response.text(), '1158201444');
  url.searchParams.set('hub.verify_token', 'malo');
  assert.equal((await fetch(url)).status, 403);
  assert.equal((await fetch(new URL('/chat/messages', base), { method: 'POST' })).status, 404);
});

test('verifica los bytes originales y extrae solo mensajes de texto entrantes de la página', async (t) => {
  let queued;
  const base = await start(t, async (events) => { queued = events; });
  const timestamp = Date.now();
  const event = {
    timestamp, sender: { id: senderId }, recipient: { id: pageId },
    message: { mid: 'mid.test.1', text: '¿Tienen cemento? 🧰' }
  };
  const payload = {
    object: 'page',
    entry: [
      {
        id: pageId,
        messaging: [
          event,
          { ...event, message: { ...event.message, is_echo: true } },
          { ...event, message: { mid: 'mid.attachment', attachments: [{ type: 'image' }] } },
          { ...event, message: undefined, delivery: { mids: ['mid.test.1'] } },
          { ...event, message: undefined, read: { watermark: timestamp } },
          { ...event, recipient: { id: '900' } }
        ]
      },
      { id: '900', messaging: [event] }
    ]
  };
  const body = JSON.stringify(payload, null, 2);
  async function post(rawBody, sig) {
    return fetch(new URL('/webhook/messenger', base), {
      method: 'POST', headers: { 'content-type': 'application/json', ...(sig && { 'x-hub-signature-256': sig }) }, body: rawBody
    });
  }

  assert.equal((await post(body)).status, 401);
  assert.equal((await post(JSON.stringify(payload), signature(body))).status, 401);
  assert.equal((await post('{', signature('{'))).status, 400);
  assert.equal(queued, undefined);
  const accepted = await post(body, signature(body));
  assert.equal(accepted.status, 200);
  assert.equal(await accepted.text(), 'EVENT_RECEIVED');
  assert.deepEqual(queued, [{ pageId, senderId, messageId: 'mid.test.1', timestamp, text: event.message.text }]);
});

test('el webhook devuelve un error recuperable si la bandeja no pudo guardar el lote', async (t) => {
  const base = await start(t, async () => { throw new Error('MySQL de prueba no disponible'); });
  const body = JSON.stringify({ object: 'page', entry: [{ id: pageId, messaging: [{
    sender: { id: senderId }, recipient: { id: pageId }, timestamp: Date.now(), message: { mid: 'mid.db', text: 'Hola' }
  }] }] });
  const response = await fetch(new URL('/webhook/messenger', base), {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature(body) }, body
  });
  assert.equal(response.status, 503);
});

test('la respuesta se envía a la Send API con el PSID y los fallos de Meta indican si son reintentables', async () => {
  const responses = [
    Response.json({ message_id: 'mid.sent' }),
    Response.json({ error: { code: 4 } }, { status: 400 }),
    Response.json({ error: { code: 190 } }, { status: 400 })
  ];
  const sendText = createMessengerSender(
    { pageId, pageAccessToken: 'test-page-token', graphVersion: 'v26.0' },
    async (url, options) => {
      assert.equal(url, `https://graph.facebook.com/v26.0/${pageId}/messages`);
      assert.equal(options.headers.authorization, 'Bearer test-page-token');
      assert.equal(options.method, 'POST');
      assert.deepEqual(JSON.parse(options.body), {
        messaging_type: 'RESPONSE', recipient: { id: senderId }, message: { text: '¡Hola!' }
      });
      return responses.shift();
    }
  );
  await sendText(senderId, '¡Hola!');
  await assert.rejects(sendText(senderId, '¡Hola!'), (error) => error instanceof MessengerSendError && error.retryable);
  await assert.rejects(sendText(senderId, '¡Hola!'), (error) => error instanceof MessengerSendError && !error.retryable);
});

test('divide respuestas largas sin partir un carácter Unicode', () => {
  const original = `${'x'.repeat(1999)}🧰${'y'.repeat(99)}`;
  const parts = splitReply(original);
  assert.ok(parts.every((part) => part.length <= 2000));
  assert.equal(parts.join(''), original);
});

test('Messenger es opcional y el puerto público se separa del de la API local', () => {
  assert.equal(messengerConfig({}), null);
  const env = {
    MESSENGER_ENABLED: 'true', META_PAGE_ID: pageId, META_APP_SECRET: appSecret,
    META_VERIFY_TOKEN: verifyToken, META_PAGE_ACCESS_TOKEN: 'fake-page-token'
  };
  assert.equal(messengerConfig(env).port, 3001);
  assert.throws(() => messengerConfig({ ...env, PORT: '3001' }), /distinto/);
});

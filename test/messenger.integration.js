import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomInt } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { bootstrap } from '../src/bootstrap.js';

const appSecret = 'fake-integration-secret';
const pageAccessToken = 'fake-integration-page-token';
const sender = '20000000420';
const otherSender = '20000000500';
const fullDelivery = 'Nombre Ana Pérez, celular 987654321, dirección Avenida Ejemplo 123, Lima';
const blankDelivery = { name: null, phone: null, address: null };
const faq = { question: '¿Hacen entregas?', answer: 'Sí, ofrecemos entrega a domicilio.' };

function responseItem(item) {
  return Response.json({ status: 'completed', output: [item] });
}

function structured(value) {
  return responseItem({ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(value) }] });
}

async function drain(worker) {
  for (let iteration = 0; iteration < 40; iteration += 1) {
    if (!await worker.processNext()) return;
  }
  assert.fail('La bandeja no quedó vacía.');
}

test('webhook firmado, historial, FAQ, pedido y reintento duradero de la respuesta', { timeout: 30_000 }, async () => {
  const pageId = String(randomInt(10_000_000, 90_000_000));
  const suffix = randomBytes(3).toString('hex');
  const cement = `TM-C-${suffix}`;
  const brush = `TM-B-${suffix}`;
  const env = {
    ...process.env,
    PORT: '3000',
    MESSENGER_ENABLED: 'true',
    MESSENGER_PORT: '3001',
    META_GRAPH_VERSION: 'v26.0',
    META_PAGE_ID: pageId,
    META_APP_SECRET: appSecret,
    META_PAGE_ACCESS_TOKEN: pageAccessToken,
    META_VERIFY_TOKEN: 'fake-integration-verify',
    OPENAI_API_KEY: 'fake-integration-openai',
    QDRANT_URL: 'http://qdrant.test'
  };
  const sent = [];
  let requestedSendFailure = true;
  const items = [
    { sku: cement, label: 'cemento', quantity: 2, operation: 'set' },
    { sku: brush, label: 'brocha', quantity: 1, operation: 'set' }
  ];

  async function fetchImpl(url, { body: raw, headers }) {
    const body = JSON.parse(raw);
    if (url === `https://graph.facebook.com/v26.0/${pageId}/messages`) {
      assert.equal(headers.authorization, `Bearer ${pageAccessToken}`);
      assert.equal(body.messaging_type, 'RESPONSE');
      const value = body.message.text;
      if (requestedSendFailure && value.startsWith('Pedido confirmado.')) {
        requestedSendFailure = false;
        return Response.json({ error: { code: 2, is_transient: true } }, { status: 503 });
      }
      sent.push({ senderId: body.recipient.id, text: value });
      return Response.json({ message_id: `mid.simulated.${sent.length}` });
    }

    if (url === 'https://api.openai.com/v1/embeddings') {
      return Response.json({ data: [{ index: 0, embedding: [1, 0] }] });
    }
    if (url.startsWith('http://qdrant.test/')) {
      assert.match(url, /\/points\/query$/);
      return Response.json({ result: { points: [{ id: 7, payload: faq }] } });
    }

    assert.equal(url, 'https://api.openai.com/v1/responses');
    if (body.tools) {
      return responseItem({ type: 'function_call', name: 'search_faqs', arguments: '{"queries":["entrega"]}' });
    }
    if (body.text.format.name === 'faq_evidence') return structured({ ids: [7], complete: true });
    assert.equal(body.text.format.name, 'commerce_intent');
    const { message } = JSON.parse(body.input);
    const common = { items: [], replaceItems: false, delivery: blankDelivery, faqQuery: null };
    if (message === '¿Tienen cemento y brochas?') return structured({ ...common, action: 'stock', items });
    if (message === 'Quiero dos bolsas de cemento y una brocha') return structured({ ...common, action: 'order', items });
    if (message === '¿Hacen entregas?') return structured({ ...common, action: 'none' });
    assert.equal(message, fullDelivery);
    return structured({
      ...common, action: 'order',
      delivery: { name: 'Ana Pérez', phone: '987654321', address: 'Avenida Ejemplo 123, Lima' }
    });
  }

  const options = { env, fetchImpl, logger: { error: console.error, warn() {} } };
  const { messenger, pool } = bootstrap(options);
  const server = messenger.app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const endpoint = `http://127.0.0.1:${server.address().port}/webhook/messenger`;
  const time = Date.now() - 1000;
  const event = (index, text, senderId = sender) => ({
    sender: { id: senderId }, recipient: { id: pageId },
    timestamp: time + index, message: { mid: `mid.integration.${suffix}.${index}`, text }
  });

  async function submit(...events) {
    const body = JSON.stringify({ object: 'page', entry: [{ id: pageId, messaging: events }] });
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': `sha256=${createHmac('sha256', appSecret).update(body).digest('hex')}`
      },
      body
    });
    assert.equal(response.status, 200, await response.text());
  }

  async function stock() {
    const [rows] = await pool.query('SELECT sku, stock FROM products WHERE sku IN (?)', [[cement, brush]]);
    return Object.fromEntries(rows.map(({ sku, stock: available }) => [sku, available]));
  }

  try {
    await pool.query('INSERT INTO products (sku, name, price_cents, stock) VALUES ?', [[
      [cement, 'Cemento para prueba de Messenger', 2850, 10],
      [brush, 'Brocha para prueba de Messenger', 850, 5]
    ]]);

    const first = event(1, 'Hola');
    const availability = event(2, '¿Tienen cemento y brochas?');
    await submit(availability, first, first, event(0, 'Hola', otherSender));
    assert.equal(sent.length, 0);
    await drain(messenger.worker);
    assert.deepEqual(sent.map(({ senderId }) => senderId), [otherSender, sender, sender]);
    assert.equal(sent[1].text, 'Hola, ¿en qué puedo ayudarte hoy?');
    assert.match(sent[2].text, /10 disponibles/);

    await submit(
      event(5, fullDelivery), event(3, 'Quiero dos bolsas de cemento y una brocha'), event(4, '¿Hacen entregas?')
    );
    await drain(messenger.worker);
    assert.match(sent[3].text, /Resumen del pedido/);
    assert.equal(sent[4].text, faq.answer);
    assert.match(sent[5].text, /Confirma|Confirmo el pedido/);
    assert.deepEqual(await stock(), { [cement]: 10, [brush]: 5 });

    const confirmation = event(6, 'Confirmo el pedido');
    await submit(confirmation, confirmation);
    await drain(messenger.worker);
    assert.equal(requestedSendFailure, false);
    assert.equal(sent.length, 6);
    assert.deepEqual(await stock(), { [cement]: 8, [brush]: 4 });
    const [[pending]] = await pool.execute(
      'SELECT state, attempts, last_error FROM messenger_inbox WHERE page_id = ? AND message_id = ?',
      [pageId, confirmation.message.mid]
    );
    assert.deepEqual(pending, { state: 'ready', attempts: 1, last_error: 'graph_code_2' });

    await pool.execute('UPDATE messenger_inbox SET available_at = UTC_TIMESTAMP(3) WHERE page_id = ? AND message_id = ?',
      [pageId, confirmation.message.mid]);
    const restarted = bootstrap(options);
    try {
      await drain(restarted.messenger.worker);
      await submit(confirmation);
      await drain(restarted.messenger.worker);
    } finally {
      await restarted.pool.end();
    }
    assert.equal(sent.length, 7);
    assert.match(sent[6].text, /^Pedido confirmado\./);
    assert.deepEqual(await stock(), { [cement]: 8, [brush]: 4 });

    const late = { ...event(7, 'Confirmo el pedido'), timestamp: time + 5 };
    await submit(late);
    await drain(messenger.worker);
    assert.equal(sent.length, 7);
    const [[lateJob]] = await pool.execute(
      'SELECT state, last_error FROM messenger_inbox WHERE page_id = ? AND message_id = ?', [pageId, late.message.mid]
    );
    assert.deepEqual(lateJob, { state: 'failed', last_error: 'late_event' });

    const [contacts] = await pool.execute(
      'SELECT conversation_id, sender_id FROM messenger_contacts WHERE page_id = ?', [pageId]
    );
    assert.equal(contacts.length, 2);
    assert.notEqual(contacts[0].conversation_id, contacts[1].conversation_id);
    const id = contacts.find(({ sender_id }) => sender_id === sender).conversation_id;
    const [orders] = await pool.execute('SELECT id, total_cents FROM orders WHERE conversation_id = ?', [id]);
    assert.equal(orders.length, 1);
    assert.match(sent[6].text, new RegExp(orders[0].id));
    assert.equal(Number(orders[0].total_cents), 6550);
    const [[turns]] = await pool.execute('SELECT COUNT(*) AS total FROM conversation_turns WHERE conversation_id = ?', [id]);
    assert.equal(Number(turns.total), 6);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    try {
      const [rows] = await pool.execute('SELECT conversation_id FROM messenger_contacts WHERE page_id = ?', [pageId]);
      const ids = rows.map(({ conversation_id }) => conversation_id);
      if (ids.length) {
        await pool.query('DELETE FROM orders WHERE conversation_id IN (?)', [ids]);
        await pool.query('DELETE FROM conversations WHERE id IN (?)', [ids]);
      }
      await pool.execute('DELETE FROM messenger_inbox WHERE page_id = ?', [pageId]);
      await pool.query('DELETE FROM products WHERE sku IN (?)', [[cement, brush]]);
    } finally {
      await pool.end();
    }
  }
});

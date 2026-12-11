import assert from 'node:assert/strict';
import { httpPort } from '../src/config.js';

const base = process.env.DEMO_BASE_URL || `http://127.0.0.1:${httpPort()}`;

async function request(path, data) {
  const response = await fetch(new URL(path, base), {
    ...(data && {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data)
    }),
    signal: AbortSignal.timeout(100_000)
  });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  return body;
}

async function stock() {
  const { products } = await request('/catalog/products');
  return Object.fromEntries(products.map(({ sku, stock: units }) => [sku, units]));
}

let conversationId;
async function chat(message, confirmationId) {
  const result = await request('/chat/messages', { conversationId, message, confirmationId });
  conversationId = result.conversationId;
  console.log(`\nCliente: ${message}\nBot: ${result.reply}`);
  return result.order;
}

const before = await stock();
assert.ok(before['CEM-01'] >= 2 && before['BRO-01'] >= 1, 'La demo requiere al menos dos bolsas de cemento y una brocha en stock.');

await chat('¿Cuántas bolsas de cemento y brochas quedan?');
const draft = await chat('Quiero pedir dos bolsas de cemento y una brocha.');
assert.equal(draft.status, 'awaiting_delivery');
assert.deepEqual(draft.lines.map(({ sku, quantity }) => [sku, quantity]).sort(), [['BRO-01', 1], ['CEM-01', 2]]);

const quote = await chat('Soy Ana Pérez, mi celular es 987 654 321 y mi dirección es Av. Ejemplo 123, Lima.');
assert.equal(quote.status, 'awaiting_confirmation');
assert.equal(quote.totalCents, draft.totalCents);
assert.deepEqual(await stock(), before, 'El borrador no debe reservar stock.');

const order = await chat('Confirmo el pedido', quote.confirmationId);
assert.equal(order.status, 'confirmed');
assert.equal(order.totalCents, quote.totalCents);
const repeated = await chat('Confirmo el pedido', quote.confirmationId);
assert.deepEqual(repeated, order);

const after = await stock();
assert.equal(after['CEM-01'], before['CEM-01'] - 2);
assert.equal(after['BRO-01'], before['BRO-01'] - 1);
console.log(`\nDemo correcta. Pedido ${order.id}. Cemento: ${before['CEM-01']} → ${after['CEM-01']}. Brochas: ${before['BRO-01']} → ${after['BRO-01']}.`);

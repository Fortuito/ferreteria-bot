import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { bootstrap } from '../src/bootstrap.js';
import { createMySqlProductCatalog } from '../src/modules/catalog/adapters/mysql-product-catalog.js';
import { createMySqlConversationStore } from '../src/modules/conversation/adapters/mysql-conversation-store.js';

const noDelivery = { name: null, phone: null, address: null };
const delivery = { name: 'Ana Pérez', phone: '+51 987 654 321', address: 'Av. Ejemplo 123, Lima' };
const deliveryMessage = 'Soy Ana Pérez, mi celular es +51 987 654 321 y vivo en Av. Ejemplo 123, Lima.';
const confirm = 'Confirmo el pedido';

function plan(action, items, contact = noDelivery) {
  return { action, items, replaceItems: false, delivery: contact, faqQuery: null };
}

test('stock y pedidos pasan por Express y persistencia real en MySQL', { timeout: 30_000 }, async (t) => {
  const prefix = randomBytes(4).toString('hex');
  const cement = `T-${prefix}-C`;
  const brush = `T-${prefix}-B`;
  const key = `T-${prefix}-L`;
  const skus = [cement, brush, key];
  const ids = new Set();
  const item = (sku, quantity) => ({ sku, label: sku, quantity, operation: 'set' });
  const plans = new Map([
    ['¿Tienen cemento y brochas?', plan('stock', [item(cement, null), item(brush, null)])],
    ['Quiero dos bolsas de cemento y una brocha', plan('order', [item(cement, 2), item(brush, 1)])],
    [deliveryMessage, plan('order', [], delivery)],
    ['Cambia el pedido a tres bolsas de cemento', plan('order', [item(cement, 3)])],
    ['Quiero una llave y una bolsa de cemento', plan('order', [item(key, 1), item(cement, 1)])],
    ['Quiero otra brocha', plan('order', [item(brush, 1)])],
    ['Quiero un destornillador', plan('stock', [{ ...item(null, 1), label: 'destornillador' }])]
  ]);
  const { app, pool } = bootstrap({
    env: { ...process.env, MESSENGER_ENABLED: 'false', OPENAI_API_KEY: 'fake-integration-key' },
    async fetchImpl(url, options) {
      assert.equal(url, 'https://api.openai.com/v1/responses');
      const body = JSON.parse(options.body);
      assert.equal(body.text.format.name, 'commerce_intent');
      const request = JSON.parse(body.input);
      const intent = plans.get(request.message);
      assert.ok(intent, 'El simulador debe tener un resultado para cada mensaje enviado a OpenAI.');
      assert.ok(request.products.some(({ sku }) => sku === cement));
      return Response.json({
        status: 'completed',
        output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(intent) }] }]
      });
    }
  });

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;

  async function send(message, conversationId, confirmationId) {
    const response = await fetch(`${base}/chat/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ conversationId, message, confirmationId })
    });
    const json = await response.json();
    assert.equal(response.status, 200, JSON.stringify(json));
    ids.add(json.conversationId);
    return json;
  }

  async function getProduct(sku) {
    const response = await fetch(`${base}/catalog/products`);
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.currency, 'PEN');
    return data.products.find((product) => product.sku === sku);
  }

  async function quote(message) {
    const { conversationId } = await send(message);
    const { order } = await send(deliveryMessage, conversationId);
    assert.equal(order.status, 'awaiting_confirmation');
    return { conversationId, confirmationId: order.confirmationId };
  }

  try {
    await pool.query('INSERT INTO products (sku, name, price_cents, stock) VALUES ?', [[
      [cement, 'Cemento de prueba', 2850, 10],
      [brush, 'Brocha de prueba', 850, 5],
      [key, 'Llave de prueba', 4600, 1]
    ]]);

    await t.test('consulta stock, edita un pedido, protege el resumen anterior y descuenta una sola vez', async () => {
      const stockAnswer = await send('¿Tienen cemento y brochas?');
      assert.match(stockAnswer.reply, /Cemento de prueba: 10 disponibles/);
      assert.match(stockAnswer.reply, /Brocha de prueba: 5 disponibles/);
      assert.match((await send('Quiero un destornillador')).reply, /no tenemos stock de destornillador/);

      const start = await send('Quiero dos bolsas de cemento y una brocha', stockAnswer.conversationId);
      const { conversationId } = start;
      assert.equal(start.order.status, 'awaiting_delivery');
      assert.equal(start.order.totalCents, 6550);
      const ready = await send(deliveryMessage, conversationId);
      assert.equal(ready.order.status, 'awaiting_confirmation');
      const changed = await send('Cambia el pedido a tres bolsas de cemento', conversationId);
      const { confirmationId } = changed.order;
      assert.equal(changed.order.totalCents, 9400);
      assert.notEqual(confirmationId, ready.order.confirmationId);
      assert.match((await send(confirm, conversationId, ready.order.confirmationId)).reply, /ya no está vigente/);
      assert.match((await send('¿Confirmo el pedido?', conversationId, confirmationId)).reply, /responde/);
      assert.equal((await getProduct(cement)).stock, 10, 'Un borrador no reserva stock.');

      const { order } = await send(confirm, conversationId, confirmationId);
      assert.deepEqual(order, { status: 'confirmed', id: confirmationId, totalCents: 9400 });
      assert.deepEqual((await send(confirm, conversationId, confirmationId)).order, order);
      assert.deepEqual((await send(confirm, conversationId)).order, order);
      assert.equal((await getProduct(cement)).stock, 7);
      assert.equal((await getProduct(brush)).stock, 4);

      const [[row]] = await pool.execute(
        'SELECT customer_name, customer_phone, delivery_address, total_cents FROM orders WHERE id = ?',
        [order.id]
      );
      assert.deepEqual(row, {
        customer_name: delivery.name, customer_phone: '987654321', delivery_address: delivery.address, total_cents: 9400
      });
      const [lines] = await pool.execute('SELECT sku, quantity, unit_price_cents FROM order_items WHERE order_id = ? ORDER BY sku', [order.id]);
      assert.deepEqual(lines, [
        { sku: brush, quantity: 1, unit_price_cents: 850 },
        { sku: cement, quantity: 3, unit_price_cents: 2850 }
      ]);
    });

    await t.test('dos clientes disputan la última unidad y el perdedor no descuenta otros productos', async () => {
      const [first, second] = await Promise.all([
        quote('Quiero una llave y una bolsa de cemento'),
        quote('Quiero una llave y una bolsa de cemento')
      ]);
      const results = await Promise.all([first, second].map(({ conversationId, confirmationId }) =>
        send(confirm, conversationId, confirmationId)));
      assert.deepEqual(results.map(({ order }) => order.status).sort(), ['confirmed', 'out_of_stock']);
      assert.equal((await getProduct(key)).stock, 0);
      assert.equal((await getProduct(cement)).stock, 6);
    });

    await t.test('una variación de precio exige un resumen nuevo antes de descontar stock', async () => {
      const { conversationId, confirmationId } = await quote('Quiero otra brocha');
      await pool.execute('UPDATE products SET price_cents = 950 WHERE sku = ?', [brush]);
      const { order: changed } = await send(confirm, conversationId, confirmationId);
      assert.equal(changed.status, 'awaiting_confirmation');
      assert.equal(changed.totalCents, 950);
      assert.notEqual(changed.confirmationId, confirmationId);
      assert.equal((await getProduct(brush)).stock, 4);
      const { order } = await send(confirm, conversationId, changed.confirmationId);
      assert.equal(order.status, 'confirmed');
      assert.equal(order.totalCents, 950);
      assert.equal((await getProduct(brush)).stock, 3);
    });

    await t.test('un error tras el descuento revierte el stock y la revisión del historial', async () => {
      const { conversationId } = await send('Hola');
      const conversations = createMySqlConversationStore(pool);
      await assert.rejects(conversations.append({
        id: conversationId, expectedRevision: 1, message: 'prueba de rollback'
      }, async (connection) => {
        await createMySqlProductCatalog(connection).deductStock([{ sku: cement, quantity: 1 }]);
        throw new Error('fallo simulado tras descontar');
      }), /fallo simulado/);
      assert.equal((await conversations.load(conversationId, 8)).revision, 1);
      assert.equal((await getProduct(cement)).stock, 6);
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    try {
      if (ids.size) {
        await pool.query('DELETE FROM orders WHERE conversation_id IN (?)', [[...ids]]);
        await pool.query('DELETE FROM conversations WHERE id IN (?)', [[...ids]]);
      }
      await pool.query('DELETE FROM products WHERE sku IN (?)', [skus]);
    } finally {
      await pool.end();
    }
  }
});

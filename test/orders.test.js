import assert from 'node:assert/strict';
import test from 'node:test';
import { createProcessMessage } from '../src/modules/conversation/application/process-message.js';
import { createOrderFlow } from '../src/modules/orders/application/order-flow.js';
import { editDelivery, editItems, missingDelivery } from '../src/modules/orders/domain/order-draft.js';

test('las ediciones suman, restan y retiran líneas, y rechazan cantidades inválidas', () => {
  const items = [{ sku: 'BRO-01', quantity: 1 }, { sku: 'CEM-01', quantity: 2 }];
  assert.deepEqual(editItems(items, [
    { sku: 'CEM-01', quantity: 1, operation: 'add' },
    { sku: 'BRO-01', quantity: null, operation: 'remove' }
  ], false), [{ sku: 'CEM-01', quantity: 3 }]);
  assert.deepEqual(editItems(items, [{ sku: 'CEM-01', quantity: 2, operation: 'subtract' }], false), [items[0]]);
  assert.equal(editItems(items, [{ sku: 'CEM-01', quantity: 3, operation: 'subtract' }], false), null);
  assert.equal(editItems(items, [{ sku: 'CEM-01', quantity: null, operation: 'set' }], false), null);
});

test('los datos de entrega pueden llegar en turnos distintos y se validan antes de cotizar', () => {
  const first = editDelivery({}, { name: 'Ana Pérez', phone: null, address: null });
  assert.deepEqual(missingDelivery(first), ['celular', 'dirección de entrega']);
  const second = editDelivery(first, { name: null, phone: '123', address: 'Av. Ejemplo 123' });
  assert.deepEqual(missingDelivery(second), ['celular']);
  const complete = editDelivery(second, { name: null, phone: '+51 (987) 654-321', address: null });
  assert.deepEqual(complete, { name: 'Ana Pérez', phone: '987654321', address: 'Av. Ejemplo 123' });
  assert.deepEqual(missingDelivery(complete), []);
});

test('una compra y una FAQ en el mismo mensaje se resuelven desde sus fuentes', async () => {
  const catalog = { list: async () => [{ sku: 'CEM-01', name: 'Cemento', priceCents: 2850, stock: 10 }] };
  let draft;
  const orders = {
    loadDraft: async () => draft,
    async saveDraft(_id, value) { draft = value; }
  };
  const handleCommerce = createOrderFlow({
    catalog,
    orders,
    interpret: async () => ({
      action: 'order',
      items: [{ sku: 'CEM-01', quantity: 2, operation: 'set' }],
      delivery: { name: null, phone: null, address: null },
      replaceItems: false,
      faqQuery: '¿Hacen entrega a domicilio?'
    })
  });
  const processMessage = createProcessMessage({
    store: { append: (_turn, finalize) => finalize({ catalog, orders }) },
    handleCommerce,
    async answerFaq({ message }) {
      assert.equal(message, '¿Hacen entrega a domicilio?');
      return { text: 'Ofrecemos entrega a domicilio.', sources: [{ id: 7 }] };
    }
  });
  const response = await processMessage({ message: 'Quiero dos bolsas de cemento, ¿hacen delivery?' });
  assert.match(response.reply, /2 × Cemento/);
  assert.match(response.reply, /Ofrecemos entrega a domicilio/);
  assert.deepEqual(response.sources, [{ id: 7 }]);
  assert.equal(response.order.status, 'awaiting_delivery');
  assert.deepEqual(draft.items, [{ sku: 'CEM-01', quantity: 2 }]);
});

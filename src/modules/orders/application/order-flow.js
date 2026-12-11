import { createQuote, editDelivery, editItems, emptyDraft, missingDelivery, priceDraft } from '../domain/order-draft.js';

const pen = new Intl.NumberFormat('es-PE', { style: 'currency', currency: 'PEN' });
const money = (cents) => pen.format(cents / 100);
const confirmPattern = /^(?:si[, ]+)?confirmo(?: (?:el|mi) pedido)?[.!]*$/;

function explicitConfirmation(text) {
  return confirmPattern.test(text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' '));
}

function result(text, order) {
  return { text, order };
}

function stockReply(items, products) {
  if (!items.length) return '¿Qué producto quieres consultar?';
  return items.map(({ sku, label, quantity }) => {
    const product = products.get(sku);
    if (!product) return `Por ahora no tenemos stock de ${label || 'ese producto'}.`;
    const info = `${product.name}: ${product.stock} disponibles a ${money(product.priceCents)} por unidad de venta.`;
    return quantity > product.stock ? `${info} Pediste ${quantity} para la consulta.` : info;
  }).join('\n');
}

function describeDraft(draft, pricing, prefix = '') {
  if (pricing.shortages.length) {
    const shortage = pricing.shortages.map(({ name, quantity, stock }) =>
      `${name}: solicitas ${quantity}, disponibles ${stock}.`).join('\n');
    return result(`${prefix}Hay productos sin stock suficiente:\n${shortage}\nIndícame si quieres ajustar las cantidades o retirar un producto.`,
      { status: 'out_of_stock' });
  }
  const lines = pricing.lines.map(({ name, quantity, unitPriceCents }) =>
    `- ${quantity} × ${name} a ${money(unitPriceCents)}`).join('\n');
  const details = draft.quote
    ? 'Si los productos, las cantidades y los datos de entrega son correctos, responde «Confirmo el pedido».'
    : `Para seguir, indícame: ${missingDelivery(draft.delivery).join(', ')}.`;
  return result(`${prefix}Resumen del pedido:\n${lines}\nTotal: ${money(pricing.totalCents)}.\n${details}`, {
    status: draft.quote ? 'awaiting_confirmation' : 'awaiting_delivery',
    totalCents: pricing.totalCents,
    lines: pricing.lines,
    ...(draft.quote && { confirmationId: draft.quote.id })
  });
}

function receipt({ id, totalCents }) {
  return result(`Pedido confirmado. Tu número de pedido es ${id}. Total: ${money(totalCents)}.`,
    { status: 'confirmed', id, totalCents });
}

function editDraft({ plan, draft, products }) {
  const unknown = plan.items.filter(({ sku }) => !products.has(sku));
  if (unknown.length) {
    const labels = unknown.map(({ label }) => label.trim().slice(0, 120) || 'ese producto').join(', ');
    return result(`Por ahora no tenemos stock de ${labels}. Indícame qué productos disponibles deseas incluir.`);
  }
  const items = editItems(draft.items, plan.items, plan.replaceItems);
  if (!items) return result('Indícame una cantidad válida del producto o dime si quieres retirarlo del pedido.');
  if (!items.length && !draft.items.length) {
    return result('Dime qué productos deseas pedir y cuántas unidades de cada uno.');
  }
  if (!items.length) {
    return {
      draft: { ...emptyDraft(), lastOrderId: draft.lastOrderId },
      ...result('El borrador quedó vacío. Puedes indicarme los productos para un nuevo pedido.')
    };
  }

  const delivery = editDelivery(draft.delivery, plan.delivery);
  const pricing = priceDraft(items, [...products.values()]);
  const quote = pricing.shortages.length || missingDelivery(delivery).length ? null : createQuote(pricing);
  const next = { items, delivery, quote, lastOrderId: draft.lastOrderId };
  return { draft: next, ...describeDraft(next, pricing) };
}

async function confirmOrder({ id, confirmationId }, { catalog, orders }) {
  const draft = await orders.loadDraft(id) ?? emptyDraft();
  const quoteId = confirmationId ?? draft.quote?.id ?? (!draft.items.length ? draft.lastOrderId : null);
  const existing = quoteId ? await orders.findConfirmed(id, quoteId) : null;
  if (existing) return receipt(existing);
  if (!draft.quote || draft.quote.id !== quoteId) {
    return result(confirmationId
      ? 'Ese resumen ya no está vigente. Continúa con el último resumen del pedido.'
      : 'Todavía no hay un pedido listo para confirmar. Indícame los productos, cantidades y datos de entrega.');
  }

  const products = await catalog.lockProducts(draft.items.map(({ sku }) => sku));
  const pricing = priceDraft(draft.items, products);
  if (pricing.shortages.length) {
    await orders.saveDraft(id, { ...draft, quote: null });
    return describeDraft(draft, pricing, 'El stock cambió. ');
  }

  const pricesChanged = pricing.lines.some(({ unitPriceCents, name }, index) => {
    const prior = draft.quote.lines[index];
    return prior.unitPriceCents !== unitPriceCents || prior.name !== name;
  });
  if (pricesChanged) {
    const next = { ...draft, quote: createQuote(pricing) };
    await orders.saveDraft(id, next);
    return describeDraft(next, pricing, 'El resumen cambió. Revisa los datos actualizados.\n');
  }

  await catalog.deductStock(pricing.lines);
  await orders.insertConfirmed(id, draft.quote, draft.delivery);
  await orders.saveDraft(id, { ...emptyDraft(), lastOrderId: draft.quote.id });
  return receipt(draft.quote);
}

export function createOrderFlow({ catalog, orders, interpret }) {
  return async function handleCommerce({ id, message, history, confirmationId }) {
    if (explicitConfirmation(message)) {
      return { commit: (ports) => confirmOrder({ id, confirmationId }, ports) };
    }
    if (confirmationId) return result('Para usar ese resumen, responde «Confirmo el pedido».');

    const [list, saved] = await Promise.all([catalog.list(), orders.loadDraft(id)]);
    const draft = saved ?? emptyDraft();
    const plan = await interpret({
      message,
      previousReply: history.at(-1)?.reply ?? '',
      products: list.map(({ sku, name }) => ({ sku, name })),
      activeItems: draft.items
    });
    if (plan.action === 'none') return null;

    const bySku = new Map(list.map((product) => [product.sku, product]));
    const faqQuery = plan.faqQuery?.trim().slice(0, 300) || null;
    if (plan.action === 'stock') return { text: stockReply(plan.items, bySku), faqQuery };

    const edit = editDraft({ plan, draft, products: bySku });
    if (!edit.draft) return { ...edit, faqQuery };
    return {
      faqQuery,
      async commit({ orders: transactionOrders }) {
        await transactionOrders.saveDraft(id, edit.draft);
        return result(edit.text, edit.order);
      }
    };
  };
}

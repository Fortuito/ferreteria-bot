import { randomUUID } from 'node:crypto';

const maxQuantity = 999;
const contactLabels = { name: 'nombre completo', phone: 'celular', address: 'dirección de entrega' };

export function emptyDraft() {
  return { items: [], delivery: {}, quote: null, lastOrderId: null };
}

export function editItems(currentItems, operations, replace) {
  const items = new Map(replace ? [] : currentItems.map(({ sku, quantity }) => [sku, quantity]));
  for (const { sku, operation, quantity } of operations) {
    if (operation === 'remove') {
      items.delete(sku);
      continue;
    }
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > maxQuantity) return null;
    const old = items.get(sku) ?? 0;
    const next = operation === 'set' ? quantity : old + (operation === 'add' ? quantity : -quantity);
    if (next < 0 || next > maxQuantity) return null;
    if (next === 0) items.delete(sku);
    else items.set(sku, next);
  }
  return [...items].sort(([left], [right]) => left.localeCompare(right)).map(([sku, quantity]) => ({ sku, quantity }));
}

export function editDelivery(delivery, changes) {
  const next = { ...delivery };
  if (changes.name !== null) {
    const name = changes.name.trim();
    next.name = name.length <= 120 && /^[\p{L}.'’-]+(?:\s+[\p{L}.'’-]+)+$/u.test(name) ? name : null;
  }
  if (changes.phone !== null) {
    const phone = changes.phone.replace(/[\s().-]/g, '');
    next.phone = /^(\+51)?9\d{8}$/.test(phone) ? phone.slice(-9) : null;
  }
  if (changes.address !== null) {
    const address = changes.address.trim();
    next.address = address.length >= 8 && address.length <= 200 && /\p{L}/u.test(address) ? address : null;
  }
  return next;
}

export function missingDelivery(delivery) {
  return Object.keys(contactLabels).filter((key) => !delivery[key]).map((key) => contactLabels[key]);
}

export function priceDraft(items, products) {
  const bySku = new Map(products.map((product) => [product.sku, product]));
  const shortages = [];
  const lines = [];
  for (const { sku, quantity } of items) {
    const product = bySku.get(sku);
    if (!product || product.stock < quantity) {
      shortages.push({ name: product?.name ?? sku, quantity, stock: product?.stock ?? 0 });
      continue;
    }
    lines.push({ sku, name: product.name, quantity, unitPriceCents: product.priceCents });
  }
  return { lines, shortages, totalCents: lines.reduce((total, line) => total + line.quantity * line.unitPriceCents, 0) };
}

export function createQuote({ lines, totalCents }) {
  return { id: randomUUID(), lines, totalCents };
}

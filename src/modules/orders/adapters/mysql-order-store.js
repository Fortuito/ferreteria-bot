export function createMySqlOrderStore(db) {
  return {
    async loadDraft(conversationId) {
      const [[row]] = await db.execute('SELECT state FROM order_drafts WHERE conversation_id = ?', [conversationId]);
      return row?.state ?? null;
    },

    async saveDraft(conversationId, draft) {
      const state = JSON.stringify(draft);
      await db.execute(
        'INSERT INTO order_drafts (conversation_id, state) VALUES (?, ?) ON DUPLICATE KEY UPDATE state = ?',
        [conversationId, state, state]
      );
    },

    async findConfirmed(conversationId, id) {
      const [[order]] = await db.execute(
        'SELECT id, total_cents AS totalCents FROM orders WHERE id = ? AND conversation_id = ?',
        [id, conversationId]
      );
      return order ? { id: order.id, totalCents: Number(order.totalCents) } : null;
    },

    async insertConfirmed(conversationId, quote, delivery) {
      await db.execute(
        `INSERT INTO orders (id, conversation_id, customer_name, customer_phone, delivery_address, total_cents)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [quote.id, conversationId, delivery.name, delivery.phone, delivery.address, quote.totalCents]
      );
      await db.query(
        'INSERT INTO order_items (order_id, sku, product_name, quantity, unit_price_cents) VALUES ?',
        [quote.lines.map(({ sku, name, quantity, unitPriceCents }) => [quote.id, sku, name, quantity, unitPriceCents])]
      );
    }
  };
}

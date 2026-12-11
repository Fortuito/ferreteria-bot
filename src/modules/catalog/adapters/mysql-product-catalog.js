const projection = 'sku, name, price_cents AS priceCents, stock';

export function createMySqlProductCatalog(db) {
  return {
    async list() {
      const [rows] = await db.execute(`SELECT ${projection} FROM products ORDER BY sku`);
      return rows;
    },

    async lockProducts(skus) {
      const products = [];
      for (const sku of [...skus].sort()) {
        const [[product]] = await db.execute(
          `SELECT ${projection} FROM products WHERE sku = ? FOR UPDATE`,
          [sku]
        );
        if (product) products.push(product);
      }
      return products;
    },

    async deductStock(lines) {
      for (const { sku, quantity } of lines) {
        const [result] = await db.execute(
          'UPDATE products SET stock = stock - ? WHERE sku = ? AND stock >= ?',
          [quantity, sku, quantity]
        );
        if (result.affectedRows !== 1) throw new Error(`Cambió el stock de ${sku} dentro de la transacción.`);
      }
    }
  };
}

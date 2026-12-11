import mysql from 'mysql2/promise';

export function createMySqlPool(config) {
  return mysql.createPool({
    ...config,
    charset: 'utf8mb4',
    connectionLimit: 8,
    queueLimit: 16,
    connectTimeout: 5_000
  });
}

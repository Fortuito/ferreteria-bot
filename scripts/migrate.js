import { readFile, readdir } from 'node:fs/promises';
import mysql from 'mysql2/promise';
import { mysqlConfig } from '../src/config.js';

let connection;
try {
  const directoryName = process.argv.includes('--seed') ? 'seeds' : 'migrations';
  const directory = new URL(`../database/${directoryName}/`, import.meta.url);
  const files = (await readdir(directory)).filter((name) => /^\d+_.+\.sql$/.test(name)).sort();
  connection = await mysql.createConnection({ ...mysqlConfig(), charset: 'utf8mb4', multipleStatements: true, connectTimeout: 5000 });
  for (const file of files) {
    await connection.query(await readFile(new URL(file, directory), 'utf8'));
    console.log(`${file} aplicado.`);
  }
} catch (error) {
  console.error(`Error al aplicar SQL. ${error.code ?? error.message}`);
  process.exitCode = 1;
} finally {
  await connection?.end();
}

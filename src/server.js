import { once } from 'node:events';
import { bootstrap } from './bootstrap.js';
import { httpPort } from './config.js';

let pool;
const servers = [];
let stopMessenger;

async function listen(app, port) {
  const server = app.listen(port, '127.0.0.1');
  servers.push(server);
  await once(server, 'listening');
}

async function closeServices() {
  try {
    const closing = servers.filter((server) => server.listening)
      .map((server) => new Promise((resolve) => server.close(resolve)));
    await Promise.all([...closing, stopMessenger?.()]);
  } finally {
    await pool?.end();
  }
}

try {
  const port = httpPort();
  const services = bootstrap();
  pool = services.pool;
  await pool.query('SELECT 1 FROM conversation_turns LIMIT 1');
  await pool.query('SELECT 1 FROM order_items LIMIT 1');

  if (services.messenger) await pool.query('SELECT 1 FROM messenger_inbox LIMIT 1');
  await listen(services.app, port);
  if (services.messenger) {
    await listen(services.messenger.app, services.messenger.port);
    stopMessenger = services.messenger.worker.start();
    console.log(`Webhook en http://127.0.0.1:${services.messenger.port}/webhook/messenger`);
  }
  console.log(`API disponible en http://127.0.0.1:${port}`);

  let shuttingDown = false;
  async function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      await closeServices();
    } catch {
      process.exitCode = 1;
    }
  }
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
} catch (error) {
  await closeServices();
  const reason = error.code === 'ER_NO_SUCH_TABLE' ? 'Aplica las migraciones con npm run db:migrate.' : error.code ?? error.message;
  console.error(`No se pudo iniciar la API. ${reason}`);
  process.exitCode = 1;
}

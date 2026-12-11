import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { mysqlConfig } from '../src/config.js';
import { createMySqlPool } from '../src/infrastructure/mysql/pool.js';
import { createMySqlConversationStore } from '../src/modules/conversation/adapters/mysql-conversation-store.js';
import { ConversationConflictError } from '../src/modules/conversation/application/chat-errors.js';

test('guarda turnos en MySQL y protege la revisión ante escrituras concurrentes', async () => {
  const pool = createMySqlPool(mysqlConfig());
  const store = createMySqlConversationStore(pool);
  const id = randomUUID();
  async function append(expectedRevision, message) {
    return store.append({ id, expectedRevision, message, reply: 'Respuesta de prueba', sources: [] });
  }
  try {
    assert.equal(await store.load(id, 8), null);
    await append(null, 'Hola');
    const results = await Promise.allSettled([append(1, '¿Atienden hoy?'), append(1, '¿Y mañana?')]);
    assert.equal(results.filter(({ status }) => status === 'fulfilled').length, 1);
    assert.ok(results.find(({ status }) => status === 'rejected').reason instanceof ConversationConflictError);
    const persisted = await store.load(id, 8);
    assert.equal(persisted.revision, 2);
    assert.equal(persisted.turns[0].message, 'Hola');
    assert.equal(persisted.turns.length, 2);
    assert.deepEqual((await store.load(id, 1)).turns, persisted.turns.slice(-1));
  } finally {
    try {
      await pool.execute('DELETE FROM conversations WHERE id = ?', [id]);
    } finally {
      await pool.end();
    }
  }
});

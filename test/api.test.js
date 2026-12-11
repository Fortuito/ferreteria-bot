import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { ProviderError } from '../src/infrastructure/http/json-client.js';
import { ConversationConflictError } from '../src/modules/conversation/application/chat-errors.js';
import { createProcessMessage } from '../src/modules/conversation/application/process-message.js';
import { createAnswerFaq } from '../src/modules/knowledge/application/answer-faq.js';

const saturday = { id: 9, question: '¿Cuál es el horario?', answer: 'Atendemos de lunes a sábado.' };
const sunday = { id: 10, question: '¿Atienden los domingos?', answer: 'No atendemos los domingos.' };
const welcome = 'Hola, ¿en qué puedo ayudarte hoy?';
const fallback = /Por ahora no cuento con la información/;

async function start(t, { model, findFaqs } = {}) {
  const saved = new Map();
  const store = {
    async load(id, limit) {
      const turns = saved.get(id);
      return turns ? { revision: turns.length, turns: turns.slice(-limit) } : null;
    },
    async append({ id, expectedRevision, message, reply, sources }) {
      const turns = saved.get(id) ?? [];
      if ((turns.length || null) !== expectedRevision) throw new ConversationConflictError();
      saved.set(id, [...turns, { message, reply, sources }]);
    }
  };
  const answerFaq = createAnswerFaq({
    model: model ?? {
      async planSearch({ history, message }) {
        if (message === '¿Y el domingo?') {
          assert.equal(history.at(-1).message, '¿Cuál es el horario?');
          return ['horario domingo'];
        }
        return ['horario'];
      },
      async selectEvidence({ candidates }) {
        return { ids: [candidates[0].id], complete: true };
      }
    },
    findFaqs: findFaqs ?? (async (query) => [query === 'horario domingo' ? sunday : saturday])
  });
  const processMessage = createProcessMessage({ store, answerFaq });
  const app = createApp({ processMessage, logger: { error() {} } });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const url = `http://127.0.0.1:${server.address().port}/chat/messages`;

  async function send(body, contentType = 'application/json') {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': contentType },
      body: typeof body === 'string' ? body : JSON.stringify(body)
    });
    return { status: response.status, body: await response.json() };
  }
  return { send, saved };
}

test('saluda al comenzar, conserva el contexto y guarda las fuentes de cada turno', async (t) => {
  const { send, saved } = await start(t);
  const first = await send({ message: '¡Hola!' });
  assert.equal(first.status, 200);
  const { conversationId, reply, sources } = first.body;
  assert.equal(reply, welcome);
  assert.deepEqual(sources, []);
  const schedule = await send({ conversationId, message: '¿Cuál es el horario?' });
  assert.equal(schedule.body.reply, saturday.answer);

  const followup = await send({ conversationId, message: '¿Y el domingo?' });
  assert.equal(followup.body.conversationId, conversationId);
  assert.equal(followup.body.reply, sunday.answer);
  assert.deepEqual(followup.body.sources, [{ id: 10, question: sunday.question }]);
  assert.equal(saved.get(conversationId).length, 3);
  assert.deepEqual(saved.get(conversationId)[2].sources, followup.body.sources);

  const otherClient = await send({ message: '¿Cuál es el horario?' });
  assert.notEqual(otherClient.body.conversationId, conversationId);
  assert.equal(otherClient.body.reply, `${welcome}\n\n${saturday.answer}`);
});

test('usa la contingencia si la búsqueda no recupera evidencia', async (t) => {
  const { send } = await start(t, { findFaqs: async () => [] });
  const result = await send({ message: '¿Qué garantía ofrecen?' });
  assert.equal(result.status, 200);
  assert.match(result.body.reply, fallback);
  assert.deepEqual(result.body.sources, []);
});

test('responde la parte sustentada y señala la parte sin evidencia', async (t) => {
  const { send } = await start(t, {
    model: {
      planSearch: async () => ['domingo', 'garantía'],
      selectEvidence: async () => ({ ids: [10], complete: false })
    },
    findFaqs: async (query) => query === 'domingo' ? [sunday] : []
  });
  const result = await send({ message: '¿Atienden el domingo y qué garantía ofrecen?' });
  assert.ok(result.body.reply.includes(sunday.answer));
  assert.match(result.body.reply, fallback);
  assert.deepEqual(result.body.sources.map(({ id }) => id), [10]);
});

test('rechaza referencias del modelo que no pertenecen a las FAQ recuperadas', async (t) => {
  const { send } = await start(t, {
    model: {
      planSearch: async () => ['domingo'],
      selectEvidence: async () => ({ ids: [999], complete: true })
    }
  });
  const result = await send({ message: '¿Atienden el domingo?' });
  assert.match(result.body.reply, fallback);
  assert.deepEqual(result.body.sources, []);
});

test('valida JSON, datos de entrada e identificadores de conversación', async (t) => {
  const { send, saved } = await start(t);
  assert.equal((await send({ message: '  ' })).body.error.code, 'invalid_message');
  assert.equal((await send({ message: 'a'.repeat(2001) })).status, 400);
  assert.equal((await send({ message: 'a'.repeat(17000) })).status, 413);
  assert.equal((await send({ message: 'Hola', conversationId: null })).body.error.code, 'invalid_conversation_id');
  assert.equal((await send({ message: 'Hola', conversationId: randomUUID() })).status, 404);
  assert.equal((await send('{')).body.error.code, 'invalid_json');
  assert.equal((await send('Hola', 'text/plain')).status, 415);
  assert.equal(saved.size, 0);
});

test('un fallo del proveedor devuelve 503 y conserva intacto el historial', async (t) => {
  const { send, saved } = await start(t, {
    findFaqs: async () => { throw new ProviderError('Qdrant', 503); }
  });
  const first = await send({ message: 'Hola' });
  const { conversationId } = first.body;
  const result = await send({ conversationId, message: '¿Atienden el domingo?' });
  assert.equal(result.status, 503);
  assert.equal(result.body.error.code, 'knowledge_unavailable');
  assert.equal(saved.get(conversationId).length, 1);
});

test('rechaza un turno generado con una revisión de historial que ya cambió', { timeout: 5000 }, async (t) => {
  let releaseSearch;
  const bothSearching = new Promise((resolve) => { releaseSearch = resolve; });
  let searchCount = 0;
  const { send, saved } = await start(t, {
    async findFaqs() {
      searchCount += 1;
      if (searchCount === 2) releaseSearch();
      await bothSearching;
      return [saturday];
    }
  });
  const { body: { conversationId } } = await send({ message: 'Hola' });
  const results = await Promise.all([
    send({ conversationId, message: '¿Qué horario tienen?' }),
    send({ conversationId, message: '¿Cuándo abren?' })
  ]);
  assert.deepEqual(results.map(({ status }) => status).sort(), [200, 409]);
  assert.equal(saved.get(conversationId).length, 2);
});

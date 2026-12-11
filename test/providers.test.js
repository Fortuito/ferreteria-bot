import assert from 'node:assert/strict';
import test from 'node:test';
import { mysqlConfig } from '../src/config.js';
import { createOpenAiRequest } from '../src/infrastructure/openai/request.js';
import { createOpenAiEmbeddings } from '../src/modules/knowledge/adapters/openai-embeddings.js';
import { createOpenAiFaqModel } from '../src/modules/knowledge/adapters/openai-faq-model.js';
import { createQdrantFaqIndex } from '../src/modules/knowledge/adapters/qdrant-faq-index.js';

test('permite recuperar la clave pública de MySQL solo en el contenedor local sin TLS', () => {
  const local = mysqlConfig({ MYSQL_PASSWORD: 'test-password' });
  assert.equal(local.allowPublicKeyRetrieval, true);
  assert.equal(local.ssl, undefined);
  const remote = mysqlConfig({ MYSQL_HOST: 'db.example.test', MYSQL_PASSWORD: 'test-password' });
  assert.equal(remote.allowPublicKeyRetrieval, false);
  assert.deepEqual(remote.ssl, { rejectUnauthorized: true, verifyIdentity: true });
});

test('OpenAI propone la búsqueda y selecciona evidencia con un esquema restringido a las FAQ candidatas', async () => {
  const requests = [];
  const calls = [
    {
      status: 'completed',
      output: [{ type: 'function_call', name: 'search_faqs', arguments: '{"queries":["horario domingo","horario domingo"]}' }]
    },
    {
      status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text: '{"ids":[10],"complete":true}' }] }]
    }
  ];
  const request = createOpenAiRequest({ apiKey: 'test-key' }, async (url, options) => {
    assert.equal(url, 'https://api.openai.com/v1/responses');
    assert.equal(options.headers.authorization, 'Bearer test-key');
    requests.push(JSON.parse(options.body));
    return Response.json(calls.shift());
  });
  const model = createOpenAiFaqModel({ request, chatModel: 'model-for-test' });
  const history = [{ message: '¿A qué hora abren?', reply: 'De lunes a sábado de 8 a 18.' }];
  const message = '¿Y el domingo?';
  assert.deepEqual(await model.planSearch({ history, message }), ['horario domingo']);
  assert.deepEqual(await model.selectEvidence({
    history,
    message,
    candidates: [{ id: 10, question: '¿Abren domingos?', answer: 'No atendemos domingos.' }]
  }), { ids: [10], complete: true });
  assert.deepEqual(requests[0].input.map(({ role }) => role), ['user', 'assistant', 'user']);
  assert.equal(requests[0].tools[0].name, 'search_faqs');
  assert.equal(requests[0].store, false);
  assert.deepEqual(requests[1].text.format.schema.properties.ids.items.enum, [10]);
});

test('los embeddings se devuelven en el orden de las entradas', async () => {
  const embed = createOpenAiEmbeddings({
    embeddingModel: 'embedding-for-test',
    async request(path, { body }) {
      assert.equal(path, '/embeddings');
      assert.deepEqual(body.input, ['entrega', 'horarios']);
      return { data: [{ index: 1, embedding: [0, 1] }, { index: 0, embedding: [1, 0] }] };
    }
  });
  assert.deepEqual(await embed(['entrega', 'horarios']), [[1, 0], [0, 1]]);
});

test('Qdrant crea la colección una vez, vuelve a indexar por ID y consulta con un umbral', async () => {
  const collectionPath = 'http://localhost:6333/collections/faqs';
  const faq = { id: 7, question: '¿Hacen entrega?', answer: 'Ofrecemos entrega a domicilio.' };
  const points = [{ id: 7, vector: [1, 0], payload: { question: faq.question, answer: faq.answer } }];
  let created = false;
  let upserts = 0;
  const index = createQdrantFaqIndex({
    baseUrl: 'http://localhost:6333', apiKey: 'test-key', collection: 'faqs', scoreThreshold: 0.30
  }, async (url, options) => {
    assert.equal(options.headers['api-key'], 'test-key');
    if (url === `${collectionPath}/exists`) return Response.json({ result: { exists: created } });
    if (url === collectionPath && options.method === 'PUT') {
      assert.equal(created, false);
      assert.deepEqual(JSON.parse(options.body), { vectors: { size: 2, distance: 'Cosine' } });
      created = true;
      return Response.json({ result: true });
    }
    if (url === collectionPath && options.method === 'GET') {
      return Response.json({ result: { config: { params: { vectors: { size: 2, distance: 'Cosine' } } } } });
    }
    if (url === `${collectionPath}/points?wait=true`) {
      upserts += 1;
      assert.deepEqual(JSON.parse(options.body), { points });
      return Response.json({ result: { status: 'completed' } });
    }
    assert.equal(url, `${collectionPath}/points/query`);
    assert.deepEqual(JSON.parse(options.body), {
      query: [1, 0], limit: 3, score_threshold: 0.30, with_payload: true
    });
    return Response.json({ result: { points } });
  });
  await index.upsert([faq], [[1, 0]]);
  await index.upsert([faq], [[1, 0]]);
  assert.equal(upserts, 2);
  assert.deepEqual(await index.search([1, 0]), [faq]);
});

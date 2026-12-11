import { readFile } from 'node:fs/promises';
import { openAiConfig, qdrantConfig } from '../src/config.js';
import { createOpenAiRequest } from '../src/infrastructure/openai/request.js';
import { createOpenAiEmbeddings } from '../src/modules/knowledge/adapters/openai-embeddings.js';
import { createQdrantFaqIndex } from '../src/modules/knowledge/adapters/qdrant-faq-index.js';

try {
  const faqs = JSON.parse(await readFile(new URL('../data/faqs.json', import.meta.url), 'utf8'));
  if (!Array.isArray(faqs) || !faqs.length || !faqs.every((faq) =>
    Number.isSafeInteger(faq?.id) && faq.id > 0 && typeof faq.question === 'string' && faq.question.trim()
    && typeof faq.answer === 'string' && faq.answer.trim()
  ) || new Set(faqs.map(({ id }) => id)).size !== faqs.length) {
    throw new Error('Cada FAQ debe tener un ID entero positivo y único, una pregunta y una respuesta.');
  }

  const openAi = openAiConfig();
  const qdrant = qdrantConfig();
  const embed = createOpenAiEmbeddings({ ...openAi, request: createOpenAiRequest(openAi) });
  const vectors = await embed(faqs.map(({ question, answer }) => `${question}\n${answer}`));
  await createQdrantFaqIndex(qdrant).upsert(faqs, vectors);
  console.log(`${faqs.length} FAQ indexadas en ${qdrant.collection}.`);
} catch (error) {
  console.error(`Error al indexar las FAQ. ${error.message}${error.status ? ` HTTP ${error.status}.` : ''}`);
  process.exitCode = 1;
}

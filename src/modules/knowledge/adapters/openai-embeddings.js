import { ProviderError } from '../../../infrastructure/http/json-client.js';

export function createOpenAiEmbeddings({ request, embeddingModel }) {
  return async function embed(texts) {
    const response = await request('/embeddings', {
      method: 'POST',
      body: { model: embeddingModel, encoding_format: 'float', input: texts }
    });
    const data = response?.data;
    if (!Array.isArray(data) || data.length !== texts.length) throw new ProviderError('OpenAI');
    const ordered = [...data].sort((left, right) => left.index - right.index);
    const dimensions = ordered[0]?.embedding?.length;
    if (!dimensions || !ordered.every(({ index, embedding }, position) =>
      index === position && Array.isArray(embedding) && embedding.length === dimensions && embedding.every(Number.isFinite)
    )) {
      throw new ProviderError('OpenAI');
    }
    return ordered.map(({ embedding }) => embedding);
  };
}

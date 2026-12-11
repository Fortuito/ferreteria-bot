import { createJsonClient, ProviderError } from '../../../infrastructure/http/json-client.js';

export function createQdrantFaqIndex({ baseUrl, apiKey, collection, scoreThreshold }, fetchImpl) {
  const request = createJsonClient({
    provider: 'Qdrant',
    baseUrl,
    headers: apiKey ? { 'api-key': apiKey } : {},
    fetchImpl
  });
  const path = `/collections/${encodeURIComponent(collection)}`;

  return {
    async search(vector) {
      const response = await request(`${path}/points/query`, {
        method: 'POST',
        body: { query: vector, limit: 3, score_threshold: scoreThreshold, with_payload: true }
      });
      const points = response?.result?.points;
      if (!Array.isArray(points) || !points.every(({ id, payload }) =>
        Number.isSafeInteger(id) && typeof payload?.question === 'string' && typeof payload?.answer === 'string'
      )) {
        throw new ProviderError('Qdrant');
      }
      return points.map(({ id, payload: { question, answer } }) => ({ id, question, answer }));
    },

    async upsert(faqs, vectors) {
      const dimensions = vectors[0].length;
      const availability = await request(`${path}/exists`);
      if (availability?.result?.exists === false) {
        await request(path, { method: 'PUT', body: { vectors: { size: dimensions, distance: 'Cosine' } } });
      }
      const info = await request(path);
      const config = info?.result?.config?.params?.vectors;
      if (config?.size !== dimensions || config.distance !== 'Cosine') {
        throw new Error('La colección usa otra configuración vectorial. Cambia QDRANT_COLLECTION y vuelve a indexar.');
      }
      await request(`${path}/points?wait=true`, {
        method: 'PUT',
        body: {
          points: faqs.map(({ id, question, answer }, position) => ({
            id, vector: vectors[position], payload: { question, answer }
          }))
        }
      });
    }
  };
}

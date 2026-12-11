import { createJsonClient } from '../http/json-client.js';

export function createOpenAiRequest({ apiKey }, fetchImpl) {
  return createJsonClient({
    provider: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    headers: { authorization: `Bearer ${apiKey}` },
    fetchImpl
  });
}

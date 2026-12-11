import { ProviderError } from '../http/json-client.js';

export function completedOutput(response) {
  if (response?.status !== 'completed' || !Array.isArray(response.output)) {
    throw new ProviderError('OpenAI');
  }
  return response.output;
}

export function parseModelJson(text) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new ProviderError('OpenAI', undefined, error);
  }
}

export function structuredOutput(response) {
  const content = completedOutput(response)
    .filter((item) => item.type === 'message')
    .flatMap((item) => item.content);
  if (content.some((item) => item.type === 'refusal')) return null;
  const value = parseModelJson(content.filter((item) => item.type === 'output_text').map(({ text }) => text).join(''));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ProviderError('OpenAI');
  return value;
}

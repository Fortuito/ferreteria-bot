export class ProviderError extends Error {
  constructor(provider, status, cause) {
    super(`Fallo al consultar ${provider}.`, { cause });
    this.name = 'ProviderError';
    this.provider = provider;
    this.status = status;
  }
}

export function createJsonClient({ provider, baseUrl, headers = {}, fetchImpl = fetch }) {
  const timeoutMs = 20_000;

  return async function request(path, { method = 'GET', body } = {}) {
    let response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        method,
        headers: { ...headers, accept: 'application/json', 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new ProviderError(provider, response.status);
      }
      return await response.json();
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      throw new ProviderError(provider, response?.status, error);
    }
  };
}

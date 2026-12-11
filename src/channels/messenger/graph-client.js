const transientGraphErrors = new Set([1, 2, 4, 17, 32, 613]);

export class MessengerSendError extends Error {
  constructor(code, retryable) {
    super('La API de Messenger no pudo entregar el mensaje.');
    this.code = code;
    this.retryable = retryable;
  }
}

export function createMessengerSender({ pageId, pageAccessToken, graphVersion }, fetchImpl = fetch) {
  const endpoint = `https://graph.facebook.com/${graphVersion}/${pageId}/messages`;
  return async function sendText(senderId, text) {
    let response;
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { authorization: `Bearer ${pageAccessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ messaging_type: 'RESPONSE', recipient: { id: senderId }, message: { text } }),
        redirect: 'error',
        signal: AbortSignal.timeout(12_000)
      });
    } catch {
      throw new MessengerSendError('graph_network', true);
    }
    const payload = await response.json().catch(() => null);
    if (response.ok && !payload?.error && typeof payload?.message_id === 'string') return;

    const code = payload?.error?.code;
    const retryable = response.ok || response.status === 429 || response.status >= 500
      || payload?.error?.is_transient === true || transientGraphErrors.has(code);
    const label = Number.isSafeInteger(code) ? `graph_code_${code}` : `graph_http_${response.status}`;
    throw new MessengerSendError(label, retryable);
  };
}

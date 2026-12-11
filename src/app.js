import express from 'express';
import {
  ConversationConflictError,
  ConversationNotFoundError
} from './modules/conversation/application/chat-errors.js';
import { ProviderError } from './infrastructure/http/json-client.js';

const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const parseJson = express.json({ limit: '16kb' });

function fail(res, status, code, message) {
  return res.status(status).json({ error: { code, message } });
}

function requireJson(req, res, next) {
  if (!req.is('application/json')) {
    return fail(res, 415, 'unsupported_media_type', 'Envía el cuerpo como application/json.');
  }
  next();
}

export function createApp({ processMessage, listProducts, logger = console }) {
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  if (listProducts) {
    app.get('/catalog/products', async (_req, res) => {
      res.json({ currency: 'PEN', products: await listProducts() });
    });
  }
  app.post('/chat/messages', requireJson, parseJson, async (req, res) => {
    const { conversationId, message, confirmationId } = req.body ?? {};
    if (typeof message !== 'string' || !message.trim() || message.length > 2000) {
      return fail(res, 400, 'invalid_message', 'Envía un mensaje de entre 1 y 2000 caracteres.');
    }
    if (conversationId !== undefined && (typeof conversationId !== 'string' || !uuidV4.test(conversationId))) {
      return fail(res, 400, 'invalid_conversation_id', 'El identificador de conversación debe ser un UUID válido.');
    }
    if (confirmationId !== undefined && (!conversationId || typeof confirmationId !== 'string' || !uuidV4.test(confirmationId))) {
      return fail(res, 400, 'invalid_confirmation_id', 'Envía un identificador de confirmación válido junto al de la conversación.');
    }
    const result = await processMessage({
      conversationId: conversationId?.toLowerCase(),
      message: message.trim(),
      ...(confirmationId && { confirmationId: confirmationId.toLowerCase() })
    });
    res.json(result);
  });
  app.use((_req, res) => fail(res, 404, 'route_not_found', 'Ruta no encontrada.'));
  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof ConversationNotFoundError) return fail(res, 404, 'conversation_not_found', error.message);
    if (error instanceof ConversationConflictError) return fail(res, 409, 'conversation_conflict', error.message);
    if (error.type === 'entity.too.large') return fail(res, 413, 'body_too_large', 'El cuerpo excede 16 KB.');
    if (error.type === 'entity.parse.failed') return fail(res, 400, 'invalid_json', 'El cuerpo debe ser JSON válido.');
    if (error.status === 415) return fail(res, 415, 'unsupported_encoding', 'Codificación del cuerpo no compatible.');
    if (error instanceof ProviderError) {
      logger.error('Dependencia externa no disponible.', { provider: error.provider, status: error.status });
      return fail(res, 503, 'knowledge_unavailable', 'El servicio de consultas no está disponible por el momento.');
    }
    logger.error('Error interno al procesar la petición.', { name: error.name, code: error.code });
    return fail(res, 500, 'internal_error', 'Ocurrió un error interno. Inténtalo de nuevo.');
  });
  return app;
}

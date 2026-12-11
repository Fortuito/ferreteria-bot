import { readFileSync } from 'node:fs';

function required(name, env) {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Falta configurar ${name}.`);
  return value;
}

function numberInRange(name, fallback, min, max, env, integer = true) {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    throw new Error(`${name} debe estar entre ${min} y ${max}.`);
  }
  return value;
}

export function mysqlConfig(env = process.env) {
  const host = env.MYSQL_HOST || '127.0.0.1';
  const isLoopback = ['localhost', '127.0.0.1', '::1'].includes(host);
  const caFile = env.MYSQL_SSL_CA_FILE?.trim();
  const ssl = !isLoopback || caFile
    ? {
        rejectUnauthorized: true,
        verifyIdentity: true,
        ...(caFile ? { ca: readFileSync(caFile) } : {})
      }
    : undefined;

  return {
    host,
    port: numberInRange('MYSQL_PORT', 3306, 1, 65535, env),
    database: env.MYSQL_DATABASE || 'ferreteria',
    user: env.MYSQL_USER || 'ferreteria',
    password: required('MYSQL_PASSWORD', env),
    ssl,
    // The local container uses caching_sha2_password without a trusted TLS certificate.
    allowPublicKeyRetrieval: isLoopback && !ssl
  };
}

export function openAiConfig(env = process.env) {
  return {
    apiKey: required('OPENAI_API_KEY', env),
    chatModel: env.OPENAI_CHAT_MODEL || 'gpt-6.1-terra',
    embeddingModel: env.OPENAI_EMBEDDING_MODEL || 'text-embedding-3-small'
  };
}

export function qdrantConfig(env = process.env) {
  const url = new URL(env.QDRANT_URL || 'http://127.0.0.1:6333');
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('QDRANT_URL debe ser una URL HTTP(S) sin credenciales ni parámetros.');
  }
  return {
    baseUrl: url.href.replace(/\/+$/, ''),
    apiKey: env.QDRANT_API_KEY?.trim(),
    collection: env.QDRANT_COLLECTION || 'ferreteria_faqs_te3s_v1',
    scoreThreshold: numberInRange('QDRANT_SCORE_THRESHOLD', 0.30, 0, 1, env, false)
  };
}

export function httpPort(env = process.env) {
  return numberInRange('PORT', 3000, 1, 65535, env);
}

export function messengerConfig(env = process.env) {
  const enabled = env.MESSENGER_ENABLED?.trim().toLowerCase() || 'false';
  if (enabled === 'false') return null;
  if (enabled !== 'true') throw new Error('MESSENGER_ENABLED debe ser true o false.');

  const pageId = required('META_PAGE_ID', env);
  if (!/^\d{1,32}$/.test(pageId)) throw new Error('META_PAGE_ID debe ser el ID numérico de la página.');
  const graphVersion = env.META_GRAPH_VERSION?.trim() || 'v26.0';
  if (!/^v\d+\.\d+$/.test(graphVersion)) throw new Error('META_GRAPH_VERSION debe tener el formato v26.0.');
  const port = numberInRange('MESSENGER_PORT', 3001, 1, 65535, env);
  if (port === httpPort(env)) throw new Error('MESSENGER_PORT debe ser distinto de PORT.');
  return {
    port,
    pageId,
    graphVersion,
    appSecret: required('META_APP_SECRET', env),
    verifyToken: required('META_VERIFY_TOKEN', env),
    pageAccessToken: required('META_PAGE_ACCESS_TOKEN', env)
  };
}

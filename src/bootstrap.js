import { createApp } from './app.js';
import { messengerConfig, mysqlConfig, openAiConfig, qdrantConfig } from './config.js';
import { createMySqlPool } from './infrastructure/mysql/pool.js';
import { createOpenAiRequest } from './infrastructure/openai/request.js';
import { createProcessMessage } from './modules/conversation/application/process-message.js';
import { createMySqlConversationStore } from './modules/conversation/adapters/mysql-conversation-store.js';
import { createAnswerFaq } from './modules/knowledge/application/answer-faq.js';
import { createOpenAiEmbeddings } from './modules/knowledge/adapters/openai-embeddings.js';
import { createOpenAiFaqModel } from './modules/knowledge/adapters/openai-faq-model.js';
import { createQdrantFaqIndex } from './modules/knowledge/adapters/qdrant-faq-index.js';
import { createMySqlProductCatalog } from './modules/catalog/adapters/mysql-product-catalog.js';
import { createOrderFlow } from './modules/orders/application/order-flow.js';
import { createOpenAiCommerceIntent } from './modules/orders/adapters/openai-commerce-intent.js';
import { createMySqlOrderStore } from './modules/orders/adapters/mysql-order-store.js';
import { createMessengerWebhook } from './channels/messenger/webhook-app.js';
import { createMySqlMessengerInbox, createMessengerPageLock } from './channels/messenger/mysql-inbox.js';
import { createMessengerSender } from './channels/messenger/graph-client.js';
import { createMessengerWorker } from './channels/messenger/worker.js';

export function bootstrap({ env = process.env, fetchImpl = fetch, logger = console } = {}) {
  const meta = messengerConfig(env);
  const openAi = openAiConfig(env);
  const request = createOpenAiRequest(openAi, fetchImpl);
  const embed = createOpenAiEmbeddings({ ...openAi, request });
  const model = createOpenAiFaqModel({ ...openAi, request });
  const index = createQdrantFaqIndex(qdrantConfig(env), fetchImpl);
  const answerFaq = createAnswerFaq({
    model,
    async findFaqs(query) {
      const [vector] = await embed([query]);
      return index.search(vector);
    }
  });
  const pool = createMySqlPool(mysqlConfig(env));
  const catalog = createMySqlProductCatalog(pool);
  const orders = createMySqlOrderStore(pool);
  const handleCommerce = createOrderFlow({
    catalog,
    orders,
    interpret: createOpenAiCommerceIntent({ ...openAi, request })
  });
  const conversations = createMySqlConversationStore(pool);
  const store = {
    load: conversations.load,
    append(turn, finalize) {
      return conversations.append(turn, finalize && ((connection) => finalize({
        catalog: createMySqlProductCatalog(connection),
        orders: createMySqlOrderStore(connection),
        ...(meta && { messengerInbox: createMySqlMessengerInbox(connection) })
      })));
    }
  };
  const processMessage = createProcessMessage({ store, answerFaq, handleCommerce });
  const app = createApp({ processMessage, listProducts: catalog.list, logger });
  const messenger = meta && {
    port: meta.port,
    app: createMessengerWebhook({ ...meta, inbox: createMySqlMessengerInbox(pool), logger }),
    worker: createMessengerWorker({
      pageId: meta.pageId,
      withPageLock: createMessengerPageLock(pool, meta.pageId),
      processMessage,
      sendText: createMessengerSender(meta, fetchImpl),
      logger
    })
  };
  return { app, pool, messenger };
}

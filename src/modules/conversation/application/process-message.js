import { randomUUID } from 'node:crypto';
import { ConversationNotFoundError } from './chat-errors.js';

const welcome = 'Hola, ¿en qué puedo ayudarte hoy?';
const noInformation = 'Por ahora no cuento con la información que solicitas. ¿Puedo ayudarte con otra consulta?';
const historyLimit = 8;
const greeting = /^[¡¿]*(hola|buenas|buenos días|buenas tardes|buenas noches)[\s.!¡?¿]*$/iu;

/**
 * store.load(id, limit) returns the revision and chronological turns, or null.
 * store.append(turn, finalize) checks the revision and commits the turn with any order change.
 * answerFaq answers from trusted sources and returns text and source references.
 */
export function createProcessMessage({ store, answerFaq, handleCommerce }) {
  return async function processMessage({ conversationId, message, confirmationId }, saveChannelResult) {
    const existing = conversationId ? await store.load(conversationId, historyLimit) : null;
    if (conversationId && !existing) throw new ConversationNotFoundError();

    const id = conversationId ?? randomUUID();
    const firstTurn = existing === null;
    const history = existing?.turns ?? [];
    const isGreeting = greeting.test(message) && !confirmationId;
    const plan = isGreeting ? null : await handleCommerce?.({ id, message, history, confirmationId });
    const faq = !isGreeting && (!plan || plan.faqQuery)
      ? await answerFaq({ history, message: plan?.faqQuery ?? message, noInformation })
      : { text: '', sources: [] };
    const intro = firstTurn ? welcome : isGreeting ? '¡Hola! ¿En qué más puedo ayudarte?' : '';

    function response(commerce) {
      const reply = [intro, commerce?.text, faq.text].filter(Boolean).join('\n\n');
      return { reply, sources: faq.sources, ...(commerce?.order && { order: commerce.order }) };
    }

    const proposed = response(plan);
    const finalize = plan?.commit || saveChannelResult ? async (ports) => {
      const saved = plan?.commit ? response(await plan.commit(ports)) : proposed;
      await saveChannelResult?.(ports, { conversationId: id, ...saved });
      return saved;
    } : undefined;
    const committed = await store.append({
      id,
      expectedRevision: existing?.revision ?? null,
      message,
      ...proposed
    }, finalize);

    return { conversationId: id, ...(committed ?? proposed) };
  };
}

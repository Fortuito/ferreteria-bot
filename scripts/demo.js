import assert from 'node:assert/strict';
import { httpPort } from '../src/config.js';

const baseUrl = process.env.DEMO_BASE_URL || `http://127.0.0.1:${httpPort()}`;
const turns = [
  { message: 'Hola', expected: /Hola, ¿en qué puedo ayudarte hoy\?/, sources: [] },
  { message: '¿Cuál es el horario de atención?', expected: /lunes a sábado/, sources: [9] },
  { message: '¿Y los domingos?', expected: /No atendemos domingos/, sources: [10] },
  { message: '¿Tienen delivery y aceptan Yape?', expected: /Yape/, sources: [7, 8] },
  { message: '¿Hay garantía especial para mi compra?', expected: /Por ahora no cuento con la información/, sources: [] }
];

let conversationId;
for (const turn of turns) {
  const response = await fetch(new URL('/chat/messages', baseUrl), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ conversationId, message: turn.message }),
    signal: AbortSignal.timeout(75_000)
  });
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  if (conversationId) assert.equal(result.conversationId, conversationId);
  conversationId = result.conversationId;
  console.log(`\nCliente: ${turn.message}\nBot: ${result.reply}`);
  assert.match(result.reply, turn.expected);
  const ids = result.sources.map(({ id }) => id);
  if (turn.sources.length === 0) assert.equal(ids.length, 0);
  for (const id of turn.sources) assert.ok(ids.includes(id), `Falta la FAQ ${id}.`);
}
console.log(`\nDemo correcta. ID de conversación: ${conversationId}`);

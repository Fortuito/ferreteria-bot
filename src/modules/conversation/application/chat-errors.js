export class ConversationNotFoundError extends Error {
  constructor() {
    super('La conversación no existe.');
  }
}

export class ConversationConflictError extends Error {
  constructor() {
    super('La conversación recibió otro mensaje. Vuelve a enviar este mensaje.');
  }
}

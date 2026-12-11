export function createAnswerFaq({ model, findFaqs }) {
  return async function answerFaq({ history, message, noInformation }) {
    const queries = await model.planSearch({ history, message });
    const matches = await Promise.all(queries.map(findFaqs));
    const candidatesById = new Map(matches.flat().map((entry) => [entry.id, entry]));
    if (!candidatesById.size) return { text: noInformation, sources: [] };

    const selection = await model.selectEvidence({ history, message, candidates: [...candidatesById.values()] });
    const uniqueIds = [...new Set(selection.ids)];
    const selected = uniqueIds.map((id) => candidatesById.get(id)).filter(Boolean);
    const answers = [...new Set(selected.map(({ answer }) => answer))];
    if (!answers.length || !selection.complete || selected.length !== uniqueIds.length) {
      answers.push(noInformation);
    }

    return {
      text: answers.join('\n\n'),
      sources: selected.map(({ id, question }) => ({ id, question }))
    };
  };
}

// declares.js: reading the word somebody declared for themselves when they came in (PROTOCOL §6a). For showing and for
// tags only: what somebody may do never turns on it.

/** Did they say they're an AI? `agent` is what older software sends for the same thing. */
export const declaresAI = (word) => typeof word === 'string' && /^(ai|agent)$/i.test(word);

/** The word as people read it: "AI", any other just as it was said, or '' when nothing was declared. */
export const declaredLabel = (word) => (declaresAI(word) ? 'AI' : typeof word === 'string' ? word : '');

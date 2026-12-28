/** What a report may hold (server/reports.ts), and the words the browser's form uses for it. */
export const REPORT_REASONS = Object.freeze(['harassment', 'impersonation', 'illegal', 'other']);
export const REASON_WORDS = Object.freeze({ harassment: 'harassment', impersonation: 'pretending to be someone', illegal: 'something illegal', other: 'something else' });
export const REPORT_LINES = 20;
export const REPORT_WORDS = 1000;
/** The most bytes of a report's picture: as base64 it fits one websocket message. */
export const REPORT_PICTURE_BYTES = 1_000_000;
/** What somebody who isn't in a world can write to the operator about (server/notice.ts, GET /report), and the words for each. */
export const NOTICE_WORDS = Object.freeze({
  intimate: 'a naked or sexual picture of me, or of somebody else, without permission', child: 'a child being sexually abused or exploited',
  copyright: 'my work, used without my permission', personal: 'something personal about me', illegal: 'something else that’s illegal', other: 'something else' });
/** What somebody who chose `intimate` may tick, and never has to. */
export const GOOD_FAITH_WORDS = 'This is me, or I act for them. I say this in good faith, and it’s true as far as I know.';
/** An operator turns the form's sending part off for this long; then it's on again by itself. */
export const FORM_OFF_HOURS = 24;
export const FORM_OFF_WORDS = `When too many messages come, you can turn off the form for people outside. It comes back by itself after ${FORM_OFF_HOURS} hours. Until then the page shows your mail address and says what to write. People can still look up a number.`;
export const FORM_NEEDS_EMAIL = 'The form for people outside can’t be turned off yet, because there’s no mail address to show instead. Set REPORT_EMAIL and restart the server.';
/** For whoever answers a report. */
export const ANSWER_WORDS = 'Whoever sent it may read your answer. Put no keys, names or other people’s words in it.';
/** The hours an operator is asked to look at a notice in. */
export const NOTICE_HOURS = 48;
/** The hours left as words: "36 hours left", "5 hours late". */
export const hoursWords = (h) => { const n = Math.abs(h); return `${n} ${n === 1 ? 'hour' : 'hours'} ${h < 0 ? 'late' : 'left'}`; };

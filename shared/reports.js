/** What a report may hold (server/reports.ts), and the words the browser's form uses for it. */
export const REPORT_REASONS = Object.freeze(['harassment', 'impersonation', 'illegal', 'other']);
export const REASON_WORDS = Object.freeze({ harassment: 'harassment', impersonation: 'pretending to be someone', illegal: 'something illegal', other: 'something else' });
export const REPORT_LINES = 20;
export const REPORT_WORDS = 1000;
/** The most bytes of a report's picture: as base64 it fits one websocket message. */
export const REPORT_PICTURE_BYTES = 1_000_000;

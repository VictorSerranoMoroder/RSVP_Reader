// Must match server/processing/tokenize.js
export const FLAG = Object.freeze({
  PHRASE_START: 1,
  PARA_END: 2,
  SENT_END: 4,
  CLAUSE: 8,
  HEADING: 16,
});

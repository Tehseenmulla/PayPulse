const { ApiError } = require('../../common/errors');

// Kaunsa status kahan jaa sakta hai. SUCCESS aur FAILED final hain (refund baad mein alag se aayega).
const TRANSITIONS = {
  CREATED: ['PROCESSING'],
  PROCESSING: ['SUCCESS', 'FAILED', 'RETRYING'],
  RETRYING: ['PROCESSING', 'FAILED'],
  SUCCESS: [],
  FAILED: [],
};

function canTransition(from, to) {
  return Array.isArray(TRANSITIONS[from]) && TRANSITIONS[from].includes(to);
}

// Galat transition par 409 error. Pehle check, phir hi status badalna.
function assertTransition(from, to) {
  if (!canTransition(from, to)) {
    throw new ApiError(409, `Invalid payment status transition: ${from} -> ${to}`);
  }
}

function isTerminal(status) {
  return Array.isArray(TRANSITIONS[status]) && TRANSITIONS[status].length === 0;
}

module.exports = { TRANSITIONS, canTransition, assertTransition, isTerminal };
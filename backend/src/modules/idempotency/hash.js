const crypto = require('crypto');

// Request ka fingerprint. Same key par alag payload aaye to hash alag hoga, aur hum conflict pakad lenge.
function hashRequest(payload) {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

module.exports = { hashRequest };
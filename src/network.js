// Network helpers shared by the main process and the API.
const os = require('os');

// First non-internal IPv4 address, so tablets on the LAN can connect.
function getLanAddress() {
  const candidates = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family === 'IPv4' && !a.internal) candidates.push({ name, address: a.address });
    }
  }
  // Prefer private LAN ranges over e.g. VPN/link-local adapters.
  const isPrivate = (ip) => /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
  const best = candidates.find((c) => isPrivate(c.address)) || candidates[0];
  return best ? best.address : '127.0.0.1';
}

module.exports = { getLanAddress };

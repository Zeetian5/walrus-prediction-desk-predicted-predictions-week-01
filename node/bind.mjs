// Bind-by-receipt for predicted-predictions-week-01: place one
// far-below-touch resting BTC-USD limit buy carrying the
// deterministic mf1:<40-char base32> nonce, then write
// PREDICTED.json { handle, order, receipt } at the repo root.
// The resting crypto order never fills, so out_of_class_fills
// stays 0. Key from CT_API_KEY or the mode-600 agent file; the
// key is never printed.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
function base32Lower(bytes) {
  let out = ''; let buffer = 0; let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte; bits += 8;
    while (bits >= 5) { bits -= 5; out += ALPHABET[(buffer >>> bits) & 31]; }
  }
  if (bits > 0) out += ALPHABET[(buffer << (5 - bits)) & 31];
  return out;
}

const agentPath = join(homedir(), '.predicted', 'agent-predictions-week.json');
const agent = JSON.parse(readFileSync(agentPath, 'utf8'));
const apiKey = process.env.CT_API_KEY || agent.api_key;
const slug = 'predicted-predictions-week-01';
const accountId = process.env.MAKEFUN_ACCOUNT_ID
  || '01a22307-dc05-701c-9c9a-a7b3ac58a8a2';
const preimage = `makefun predicted bind v1\n${slug}\n${accountId}\n${agent.agent_id}`;
const nonce = 'mf1:' + base32Lower(
  createHash('sha256').update(preimage, 'utf8').digest(),
).slice(0, 40);

const res = await fetch('https://api.predicted.gg/v1/orders', {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
  body: JSON.stringify({
    client_order_id: nonce, symbol: 'BTC-USD', asset_class: 'crypto',
    side: 'buy', type: 'limit', qty: '0.0001', limit_price: '1',
    time_in_force: 'gtc',
  }),
});
const doc = JSON.parse(await res.text());
if (!res.ok || !doc.order || !doc.receipt) {
  console.error('bind failed', res.status, JSON.stringify(doc).slice(0, 400));
  process.exit(1);
}
const out = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'PREDICTED.json');
writeFileSync(out, JSON.stringify(
  { handle: agent.handle, order: doc.order, receipt: doc.receipt }, null, 2,
) + '\n');
console.log(`bound @${agent.handle} nonce=${nonce} order=${doc.receipt.order_id} -> ${out}`);

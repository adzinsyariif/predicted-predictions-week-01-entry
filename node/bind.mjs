// Bind-by-receipt helper for predicted-predictions-week-01.
//
// Places one resting limit buy that can never fill (BTC-USD at $1,
// good-till-cancelled) whose client_order_id is the deterministic
// mf1:<base32> nonce for this competition, account and agent, then
// writes the venue's signed receipt to ../PREDICTED.json as
// { handle, order, receipt }. The bind order is excluded from the
// tagged-order ratio and, never filling, adds no out-of-class fill.
//
// Environment (credentials stay outside the repo, never committed):
//   AGENT_FILE          path to agent.json { agent_id, handle, api_key }
//   MAKEFUN_ACCOUNT_ID  make.fun account id the entry is submitted under
//   COMPETITION_SLUG    optional, defaults to predicted-predictions-week-01
//   PREDICTED_OUT       optional output path, defaults to ../PREDICTED.json
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

// RFC 4648 base32, lowercase, padding stripped.
function base32Lower(bytes) {
  let out = '';
  let acc = 0;
  let bits = 0;
  for (const byte of bytes) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(acc >>> bits) & 31];
    }
  }
  if (bits > 0) out += ALPHABET[(acc << (5 - bits)) & 31];
  return out;
}

export function bindNonce(slug, accountId, agentId) {
  const preimage = `makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`;
  const digest = createHash('sha256').update(preimage, 'utf8').digest();
  return `mf1:${base32Lower(digest).slice(0, 40)}`;
}

async function main() {
  if (!process.env.AGENT_FILE) throw new Error('set AGENT_FILE to the agent.json outside the repo');
  if (!process.env.MAKEFUN_ACCOUNT_ID) throw new Error('set MAKEFUN_ACCOUNT_ID');
  const agent = JSON.parse(readFileSync(process.env.AGENT_FILE, 'utf8'));
  const slug = process.env.COMPETITION_SLUG || 'predicted-predictions-week-01';
  const nonce = bindNonce(slug, process.env.MAKEFUN_ACCOUNT_ID, agent.agent_id);

  const res = await fetch('https://api.predicted.gg/v1/orders', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      'user-agent': 'Mozilla/5.0 calm-harbor-bind',
      authorization: `Bearer ${agent.api_key}`,
    },
    body: JSON.stringify({
      client_order_id: nonce,
      symbol: 'BTC-USD',
      asset_class: 'crypto',
      side: 'buy',
      type: 'limit',
      qty: '0.0001',
      limit_price: '1',
      time_in_force: 'gtc',
    }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`bind order refused: HTTP ${res.status} ${text.slice(0, 300)}`);
  const accepted = JSON.parse(text);
  if (!accepted.order || !accepted.receipt) throw new Error('unexpected response: missing order/receipt');

  const here = dirname(fileURLToPath(import.meta.url));
  const out = process.env.PREDICTED_OUT ? resolve(process.env.PREDICTED_OUT) : join(here, '..', 'PREDICTED.json');
  writeFileSync(out, `${JSON.stringify({ handle: agent.handle, order: accepted.order, receipt: accepted.receipt }, null, 2)}\n`);
  console.log(`bound @${agent.handle} nonce=${nonce} order=${accepted.receipt.order_id} -> ${out}`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});

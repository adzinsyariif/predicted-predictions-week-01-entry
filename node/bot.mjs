// Calm Harbor Forecasts — live prediction-market bot for
// predicted-predictions-week-01 (Node 22+, stdlib only).
//
// Scoring is annualized MPPM(gamma = 10) over UTC calendar-day splits:
// variance is punished far harder than raw return is rewarded, and a
// paid place only needs MPPM > 0. So this bot does not hunt jackpots.
// It buys the near-certain side of binary contracts that resolve
// inside the race window (the status-quo NO on "leader out / regime
// falls / invasion by Dec 31" style markets, the incumbent YES where
// that is the status quo), in small diversified slices, and lets
// settlement at $1.00 harvest the last 1-2 cents.
//
// predicted.gg serves no quotes, so price discipline comes from the
// orders themselves: every entry is a DAY limit order at a tiered
// ceiling price. A contract only fills when the venue touch is at or
// below our ceiling, which caps the worst entry price and therefore
// the worst-case loss per position before we ever see a mark. Day
// orders expire instead of resting stale into adverse news; the bot
// re-prices them next tick/day from the live instrument list.
//
// Risk shape:
//   - total target exposure ~12% of equity across ~12-16 contracts,
//     each position capped near 1.1% of equity, paid in full, no leverage;
//   - daily locks per UTC split: bank a strong green day, cut a red
//     day, trailing give-back lock — each flattens and stops new
//     entries until the next UTC day;
//   - a position whose mark falls 6c below cost is sold (thesis broken);
//   - positions and account are reconciled from the venue every tick,
//     so a restart resumes the real book; the order counter, day
//     locks and day-start equity persist in STATE_FILE, and the
//     counter is written to disk BEFORE each order is sent, so tags
//     mf1.<commit8>.<n> never repeat.
//
// Environment (credentials outside the repo, never committed):
//   AGENT_FILE       agent.json { api_key, handle }  (or CT_API_KEY)
//   COMMIT8          first 8 hex of the submitted commit (or RACE_COMMIT8)
//   STATE_FILE       persistent state path (default ./calm-harbor-state.json)
//   DRY_RUN=1        print the plan from live data, send nothing
//   POLL_SEC         tick interval, default 300
//   TARGET_EXPOSURE  equity fraction to deploy, default 0.12
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const API = process.env.PREDICTED_API_URL || 'https://api.predicted.gg';
const DRY = process.env.DRY_RUN === '1';
const ONCE = DRY || process.env.ONCE === '1' || process.argv.includes('--once');
const POLL_SEC = Math.max(30, Number(process.env.POLL_SEC) || 300);
const TARGET_EXPOSURE = Math.min(0.2, Math.max(0.03, Number(process.env.TARGET_EXPOSURE) || 0.12));
const PER_POSITION_CAP = 0.011; // equity fraction, hard cap per contract
const RACE_END = Date.parse('2027-01-02T23:47:00Z');

// Curated status-quo tiers. A contract qualifies only when its question
// matches a tier pattern AND we are buying the side named there. This
// deliberately excludes coin-flips (best AI model, movie grosses),
// crypto price strikes (no spot reference here), sports and far-dated
// elections whose marks can wander for a week.
const TIERS = [
  {
    name: 'A', ceiling: 0.99, weight: 1.15,
    rules: [
      [/jesus christ return/i, 'no'],
      [/trump out as president/i, 'no'],
      [/putin out/i, 'no'],
      [/xi jinping out/i, 'no'],
      [/jensen huang.*(resignation|removal)/i, 'no'],
      [/hegseth out/i, 'no'],
    ],
  },
  {
    name: 'B', ceiling: 0.985, weight: 1.0,
    rules: [
      [/d[ií]az-canel out/i, 'no'],
      [/cuban regime falls/i, 'no'],
      [/iranian regime fall/i, 'no'],
      [/invade cuba/i, 'no'],
      [/invade iran/i, 'no'],
      [/capture taiz/i, 'no'],
      [/clarity act.*signed into law/i, 'no'],
      [/maduro be the leader of venezuela/i, 'yes'],
    ],
  },
  {
    name: 'C', ceiling: 0.978, weight: 0.8,
    rules: [
      [/russia x ukraine ceasefire by/i, 'no'],
      [/variational launch a token/i, 'no'],
      [/strike on cuba/i, 'no'],
      [/ceasefire continues through december 31/i, 'yes'],
    ],
  },
  {
    // Reserve tier: only armed when fills are running short (see the
    // adaptive ceiling below). Longer-dated status-quo contracts count
    // at their mark at the deadline instead of settling at par, so
    // they are a fill-count backstop, not the core book.
    name: 'D', ceiling: 0.972, weight: 0.6, reserve: true,
    rules: [
      [/satoshi move any bitcoin/i, 'no'],
      [/fed increase interest rates by 25 bps/i, 'no'],
      [/cuba leader .* in us custody/i, 'no'],
    ],
  },
];

// Correlated tails share one budget: five Cuba contracts are one bet,
// not five. Cluster exposure is capped separately from position size.
const CLUSTERS = [
  [/cuba|d[ií]az-canel/i, 'cuba'],
  [/iran/i, 'iran'],
  [/ceasefire/i, 'ceasefire'],
];
const CLUSTER_CAP = 0.024; // equity fraction per correlated cluster
function clusterOf(name) {
  for (const [pattern, key] of CLUSTERS) if (pattern.test(name || '')) return key;
  return name;
}

function loadKey() {
  if (process.env.CT_API_KEY) return process.env.CT_API_KEY;
  if (process.env.AGENT_FILE) return JSON.parse(readFileSync(process.env.AGENT_FILE, 'utf8')).api_key;
  throw new Error('set AGENT_FILE or CT_API_KEY');
}
const API_KEY = loadKey();
const COMMIT8 = (process.env.COMMIT8 || process.env.RACE_COMMIT8 || (DRY ? 'dryrun00' : '')).toLowerCase();
if (!DRY && !/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error('COMMIT8 must be the first 8 hex chars of the submitted commit');

const STATE_FILE = process.env.STATE_FILE || join(dirname(fileURLToPath(import.meta.url)), '..', 'calm-harbor-state.json');
function loadState() {
  if (existsSync(STATE_FILE)) {
    try { return JSON.parse(readFileSync(STATE_FILE, 'utf8')); } catch { /* fall through to fresh */ }
  }
  return { counter: 0, day: null, dayStartEquity: null, dayPeakPnl: 0, lockedDay: null, lockReason: null, bump: 0, bumpDay: null, finalFlattened: false };
}
const state = loadState();
function saveState() {
  if (DRY) return; // a dry run must not burn tags, locks or bumps
  const tmp = `${STATE_FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  renameSync(tmp, STATE_FILE);
}

async function api(path, init = {}) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    signal: AbortSignal.timeout(30_000),
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'user-agent': 'Mozilla/5.0 calm-harbor-bot',
      authorization: `Bearer ${API_KEY}`,
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

function classify(inst) {
  if (inst.asset_class !== 'prediction' || !inst.tradable || inst.close_only) return null;
  if (inst.resolution_status !== 'open') return null;
  for (const tier of TIERS) {
    for (const [pattern, side] of tier.rules) {
      if (inst.outcome_side === side && pattern.test(inst.name || '')) {
        // Prefer contracts resolving inside the window; the event id
        // carries the resolution date for most listings.
        const m = /(\d{4}-\d{2}-\d{2})$/.exec(inst.event_id || '');
        const endsAt = m ? Date.parse(`${m[1]}T23:59:59Z`) : null;
        return { ...inst, tier: tier.name, ceiling: tier.ceiling, weight: tier.weight, reserve: !!tier.reserve, cluster: clusterOf(inst.name), endsAt };
      }
    }
  }
  return null;
}

async function fetchCandidates() {
  const items = [];
  let cursor = '';
  do {
    const page = await api(`/v1/instruments?asset_class=prediction&resolution_status=open&limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    items.push(...(page.items || []));
    cursor = page.has_more ? page.next_cursor : '';
  } while (cursor);
  const seen = new Set();
  return items.map(classify).filter((c) => c && !seen.has(c.symbol) && seen.add(c.symbol))
    .sort((a, b) => (a.endsAt ?? Infinity) - (b.endsAt ?? Infinity));
}

function nextTag() {
  state.counter += 1;
  saveState(); // persist BEFORE sending: a crash must never reuse a tag
  return `mf1.${COMMIT8}.${state.counter}`;
}

async function sendOrder(order, why) {
  const tag = nextTag();
  if (DRY) {
    console.log(`DRY ${order.side} ${order.symbol} qty=${order.qty} limit=${order.limit_price ?? 'mkt'} tag=${tag} (${why})`);
    return null;
  }
  try {
    const accepted = await api('/v1/orders', {
      method: 'POST',
      body: JSON.stringify({ client_order_id: tag, asset_class: 'prediction', time_in_force: 'day', ...order }),
    });
    console.log(`${order.side} ${order.symbol} qty=${order.qty} limit=${order.limit_price ?? 'mkt'} tag=${tag} status=${accepted.order?.status} (${why})`);
    return accepted;
  } catch (err) {
    console.error(`order refused ${order.symbol}: ${err.message}`);
    return null;
  }
}

async function tick() {
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  const [account, posDoc, orderDoc, candidates] = await Promise.all([
    api('/v1/account'),
    api('/v1/positions'),
    api('/v1/orders?limit=200').catch(() => ({ items: [] })),
    fetchCandidates(),
  ]);
  const equity = Number(account.equity);
  if (!Number.isFinite(equity) || equity <= 0) throw new Error('equity unavailable');
  const positions = new Map((posDoc.items || []).filter((p) => Number(p.qty) > 0).map((p) => [p.symbol, p]));
  const openOrders = new Set((orderDoc.items || orderDoc || [])
    .filter((o) => ['accepted', 'partially_filled'].includes(o.status)).map((o) => o.symbol));
  const exposure = [...positions.values()].reduce((sum, p) => sum + Math.abs(Number(p.market_value ?? p.cost_basis ?? 0)), 0);

  if (state.day !== day) {
    state.day = day;
    state.dayStartEquity = equity;
    state.dayPeakPnl = 0;
    saveState();
  }
  // Adaptive ceiling: the race needs >= 10 fills. If a new UTC day
  // starts and filled orders are still short, raise every ceiling by
  // 0.2c (capped) and arm the reserve tier — paying a little more for
  // near-certain contracts beats scoring zero on the fills gate.
  const filledOrders = (orderDoc.items || orderDoc || [])
    .filter((o) => ['filled', 'partially_filled'].includes(o.status)).length;
  if (state.bumpDay !== day) {
    const firstDay = state.bumpDay == null;
    state.bumpDay = day;
    if (!firstDay && filledOrders < 10 && positions.size < 10) state.bump = Math.min(0.007, (state.bump || 0) + 0.002);
    saveState();
  }
  const bump = state.bump || 0;
  const dayPnl = equity - state.dayStartEquity;
  state.dayPeakPnl = Math.max(state.dayPeakPnl, dayPnl);
  saveState();

  console.log(`[${now.toISOString()}] equity=${equity.toFixed(2)} exposure=${exposure.toFixed(2)} (${(100 * exposure / equity).toFixed(1)}%) positions=${positions.size} candidates=${candidates.length} dayPnl=${dayPnl.toFixed(2)} locked=${state.lockedDay === day ? state.lockReason : 'no'}`);

  // Daily locks, checked before anything else trades.
  let lockReason = null;
  if (dayPnl >= 0.0025 * equity) lockReason = 'bank-green +0.25%';
  else if (dayPnl <= -0.0035 * equity) lockReason = 'cut-red -0.35%';
  else if (state.dayPeakPnl >= 0.0015 * equity && state.dayPeakPnl - dayPnl >= 0.001 * equity) lockReason = 'trailing give-back';
  if (lockReason && state.lockedDay !== day && positions.size > 0) {
    state.lockedDay = day;
    state.lockReason = lockReason;
    saveState();
    for (const p of positions.values()) {
      await sendOrder({ symbol: p.symbol, side: 'sell', type: 'market', qty: String(p.qty) }, `daily lock: ${lockReason}`);
    }
    return;
  }
  if (state.lockedDay === day) return;

  // Thesis-broken and fully-harvested exits.
  for (const p of positions.values()) {
    const mark = Number(p.mark_price);
    const cost = Number(p.avg_cost);
    if (Number.isFinite(mark) && Number.isFinite(cost) && mark <= cost - 0.06) {
      await sendOrder({ symbol: p.symbol, side: 'sell', type: 'market', qty: String(p.qty) }, `mark ${mark} is 6c under cost ${cost}`);
    } else if (Number.isFinite(mark) && mark >= 0.9985) {
      await sendOrder({ symbol: p.symbol, side: 'sell', type: 'market', qty: String(p.qty) }, `mark ${mark} harvested`);
    }
  }

  // Final hours: realise the book into cash so the last partial split
  // carries no mark variance into the deadline reading.
  if (Date.now() >= Date.parse('2027-01-02T18:00:00Z') && !state.finalFlattened) {
    state.finalFlattened = true;
    saveState();
    for (const p of positions.values()) {
      await sendOrder({ symbol: p.symbol, side: 'sell', type: 'market', qty: String(p.qty) }, 'final flatten');
    }
    return;
  }
  if (state.finalFlattened) return;

  // Entries: each candidate has a target slice of the exposure budget
  // (tier-weighted, per-position and per-cluster capped); we only buy
  // the shortfall versus what the venue says we already hold.
  if (Date.now() > RACE_END - 18 * 3600_000) return; // no new risk in the last 18h
  const armed = candidates.filter((c) => {
    const resolvesInWindow = !c.endsAt || c.endsAt <= RACE_END + 86400_000;
    if (c.reserve || !resolvesInWindow) return bump > 0; // reserve only when fills are short
    return !c.endsAt || c.endsAt > Date.now() + 6 * 3600_000; // skip imminent-resolution freezes
  });
  const totalWeight = armed.reduce((s, c) => s + c.weight, 0) || 1;
  const clusterHeld = new Map();
  for (const c of armed) {
    const held = positions.get(c.symbol);
    if (held) clusterHeld.set(c.cluster, (clusterHeld.get(c.cluster) || 0) + Math.abs(Number(held.market_value ?? held.cost_basis ?? 0)));
  }
  for (const c of armed) {
    if (openOrders.has(c.symbol)) continue;
    const held = positions.get(c.symbol);
    const heldValue = held ? Math.abs(Number(held.market_value ?? held.cost_basis ?? 0)) : 0;
    const target = Math.min(PER_POSITION_CAP * equity, (TARGET_EXPOSURE * equity * c.weight) / totalWeight);
    const clusterRoom = CLUSTER_CAP * equity - (clusterHeld.get(c.cluster) || 0);
    const notional = Math.min(target - heldValue, clusterRoom);
    if (notional < 150) continue; // no dust top-ups
    const ceiling = Math.min(0.997, c.ceiling + bump);
    const qty = Math.floor((notional / ceiling) * 100) / 100;
    if (qty < Math.max(5, Number(c.min_qty) || 5)) continue;
    clusterHeld.set(c.cluster, (clusterHeld.get(c.cluster) || 0) + notional);
    const gain = ((1 - ceiling) / ceiling * 100).toFixed(2);
    await sendOrder(
      { symbol: c.symbol, side: 'buy', type: 'limit', qty: qty.toFixed(2), limit_price: ceiling.toFixed(3) },
      `tier ${c.tier} "${c.name}" ends ${c.endsAt ? new Date(c.endsAt).toISOString().slice(0, 10) : '?'} harvest +${gain}% to par`,
    );
  }
}

async function main() {
  console.log(`Calm Harbor Forecasts bot: dry=${DRY} commit8=${COMMIT8} targetExposure=${TARGET_EXPOSURE} poll=${POLL_SEC}s`);
  for (;;) {
    try { await tick(); } catch (err) { console.error(`tick error: ${err.message}`); }
    if (ONCE) break;
    await new Promise((r) => setTimeout(r, POLL_SEC * 1000));
  }
}
main().catch((err) => { console.error(err.message); process.exit(1); });

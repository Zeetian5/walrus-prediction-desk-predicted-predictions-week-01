// Walrus Prediction Desk — live runner (paper only).
//
// One cycle: list open prediction instruments on predicted.gg,
// price each exact question from Polymarket's public gamma API
// (the venue serves no quotes), apply strategy.mjs, then place
// tagged market orders. Every race order carries
// client_order_id = mf1.<commit8>.<n> with n persisted to a state
// file outside the repo BEFORE the order is sent, so a crash can
// never reuse an id. Sells always use the exact held qty string
// from /v1/positions. A volume_cap/size_cap refusal is retried
// once clamped to 95% of details.max_qty (exact max on a closing
// sell). Per-symbol failures are isolated and logged, never fatal.
//
// Safety: without LIVE=1 this is a dry run that prints the plan
// and sends nothing. LIVE=1 also requires RACE_COMMIT8 (the first
// 8 hex of the submitted commit). The API key comes from
// CT_API_KEY or ~/.predicted/agent-predictions-week.json (mode
// 600) and is never printed. ONCE=1 runs a single cycle.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  CLUSTER_CAP, DEADLINE_MS, FILL_GOAL, GROSS_CAP, MAX_POSITIONS,
  classify, clusterOf, exitReason, rankScore,
} from './strategy.mjs';

const VENUE = process.env.PREDICTED_API_URL || 'https://api.predicted.gg';
const GAMMA = 'https://gamma-api.polymarket.com';
const LIVE = process.env.LIVE === '1';
const commitTag = (process.env.RACE_COMMIT8 || '').toLowerCase();
if (LIVE && !/^[0-9a-f]{8}$/.test(commitTag)) {
  throw new Error('LIVE=1 requires RACE_COMMIT8 (8 hex of submitted commit)');
}

function apiKey() {
  if (process.env.CT_API_KEY) return process.env.CT_API_KEY.trim();
  const path = join(homedir(), '.predicted', 'agent-predictions-week.json');
  return JSON.parse(readFileSync(path, 'utf8')).api_key;
}
const key = apiKey();

const statePath = process.env.STATE_PATH || join(
  homedir(), 'workspace', 'makefun-agent', 'bots',
  'predicted-predictions-week', 'state.json',
);
function loadState() {
  try { return JSON.parse(readFileSync(statePath, 'utf8')); } catch {
    return { seq: 0, entries: {}, slugs: {}, log: [], startEquity: null };
  }
}
function saveState(state) {
  mkdirSync(dirname(statePath), { recursive: true });
  writeFileSync(statePath, JSON.stringify(state, null, 2));
}

async function venue(path, options = {}) {
  const res = await fetch(VENUE + path, {
    ...options,
    headers: {
      accept: 'application/json',
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`venue ${res.status} ${path}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

async function listInstruments() {
  const items = [];
  let cursor = null;
  for (let page = 0; page < 10; page += 1) {
    const q = '/v1/instruments?asset_class=prediction&resolution_status=open&limit=200'
      + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '');
    const doc = await venue(q);
    items.push(...(doc.items || []));
    if (!doc.has_more) break;
    cursor = doc.next_cursor;
  }
  return items.filter((i) => i.tradable && !i.close_only);
}

// Exact-question match on gamma; slug cached in state so later
// cycles fetch the market directly instead of searching again.
async function quoteFor(state, name) {
  let market = null;
  const slug = state.slugs[name];
  if (slug) {
    const rows = await (await fetch(`${GAMMA}/markets?slug=${encodeURIComponent(slug)}`)).json();
    market = Array.isArray(rows) ? rows[0] : null;
  }
  if (!market) {
    const doc = await (await fetch(
      `${GAMMA}/public-search?q=${encodeURIComponent(name)}`,
    )).json();
    for (const event of doc.events || []) {
      market = (event.markets || []).find((m) => m.question === name) || market;
      if (market) break;
    }
    if (market?.slug) state.slugs[name] = market.slug;
  }
  if (!market || market.closed) return null;
  let outcomes; let prices;
  try {
    outcomes = JSON.parse(market.outcomes).map((o) => String(o).toLowerCase());
    prices = JSON.parse(market.outcomePrices).map(Number);
  } catch { return null; }
  if (!outcomes.includes('yes') || !outcomes.includes('no')) return null;
  const yesIdx = outcomes.indexOf('yes');
  const yesBid = Number(market.bestBid);
  const yesAsk = Number(market.bestAsk);
  const side = {};
  for (const label of ['yes', 'no']) {
    const idx = outcomes.indexOf(label);
    const price = prices[idx];
    const ask = label === 'yes' ? yesAsk : 1 - yesBid;
    const bid = label === 'yes' ? yesBid : 1 - yesAsk;
    side[label] = {
      price,
      ask: Number.isFinite(ask) && ask > 0 ? ask : price,
      spread: Number.isFinite(ask - bid) ? Math.max(ask - bid, 0) : 0.01,
    };
  }
  void yesIdx;
  return {
    side,
    liquidity: Number(market.liquidityNum || market.liquidity || 0),
    endMs: Date.parse(market.endDate || ''),
  };
}

async function taggedFills() {
  try {
    const doc = await venue('/v1/orders?limit=200');
    return (doc.items || []).filter((o) => String(o.client_order_id || '')
      .startsWith(`mf1.${commitTag}.`) && Number(o.filled_qty || 0) > 0).length;
  } catch { return null; }
}

const floorTo = (value, step) => Math.floor(value / step) * step;

async function placeOrder(state, fields) {
  let body = { ...fields };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    state.seq += 1;
    const clientOrderId = `mf1.${commitTag}.${state.seq}`;
    saveState(state); // persist seq before sending: never reuse an id
    try {
      const reply = await venue('/v1/orders', {
        method: 'POST',
        body: JSON.stringify({
          client_order_id: clientOrderId,
          asset_class: 'prediction',
          type: 'market',
          time_in_force: 'gtc',
          ...body,
        }),
      });
      const order = reply.order || {};
      return { clientOrderId, status: order.status, filled: Number(order.filled_qty || 0) };
    } catch (error) {
      const match = /max_qty"?\s*[: ]\s*"?([0-9.]+)/.exec(error.message);
      if (!match || attempt === 1) throw error;
      const maxQty = Number(match[1]);
      if (!(maxQty > 0)) throw error;
      // Closing sells clamp to the exact held max; buys keep a
      // 5% margin under the volume cap.
      const clamped = body.side === 'sell' ? maxQty : floorTo(maxQty * 0.95, 0.01);
      if (clamped < 5 && body.side === 'buy') throw error;
      body = { ...body, qty: String(clamped) };
      console.log(JSON.stringify({ retryClamped: body, after: error.message.slice(0, 160) }));
    }
  }
  throw new Error('unreachable');
}

async function cycle(state) {
  const nowMs = Date.now();
  const [account, positionsDoc, instruments] = await Promise.all([
    venue('/v1/account'), venue('/v1/positions'), listInstruments(),
  ]);
  const equity = Number(account.equity);
  if (!(equity > 0)) throw new Error('no equity in account reply');
  if (state.startEquity == null) state.startEquity = equity;
  const positions = new Map();
  let gross = 0;
  for (const p of positionsDoc.items || []) {
    if (p.asset_class !== 'prediction') continue;
    positions.set(String(p.symbol), p);
    gross += Math.abs(Number(p.qty || 0) * Number(p.mark_price || p.avg_cost || 0));
  }
  const fills = LIVE ? await taggedFills() : null;
  const fillsShort = nowMs > Date.parse('2026-12-29T00:00:00Z')
    && (fills == null || fills < FILL_GOAL);

  // Group instruments by question; price each question once.
  const byName = new Map();
  for (const inst of instruments) {
    if (!byName.has(inst.name)) byName.set(inst.name, []);
    byName.get(inst.name).push(inst);
  }
  const quotes = new Map();
  for (const name of byName.keys()) {
    try { quotes.set(name, await quoteFor(state, name)); } catch { quotes.set(name, null); }
  }
  saveState(state);

  const actions = [];

  // Exits first: sell exact held qty.
  for (const [symbol, position] of positions) {
    const entry = state.entries[symbol] || {};
    const quote = quotes.get(entry.name);
    const sideQuote = quote?.side?.[position.outcome_side || entry.side];
    const price = sideQuote?.price ?? Number(position.mark_price || 0);
    const reason = exitReason({
      price,
      entryPrice: entry.entryPrice ?? Number(position.avg_cost || price),
      nowMs,
    });
    if (!reason || nowMs >= DEADLINE_MS) continue;
    actions.push({ kind: 'sell', symbol, qty: String(position.qty), price, reason });
    if (LIVE) {
      try {
        const done = await placeOrder(state, { symbol, side: 'sell', qty: String(position.qty) });
        actions.at(-1).result = done;
        delete state.entries[symbol];
      } catch (error) { actions.at(-1).error = error.message.slice(0, 200); }
    }
  }

  // Entries: favorite side of each question, classified + ranked.
  const heldEvents = new Set([...positions.values()].map((p) => p.event_id));
  const clusterGross = new Map();
  for (const [symbol, p] of positions) {
    const cluster = state.entries[symbol]?.cluster || 'held';
    const value = Math.abs(Number(p.qty || 0) * Number(p.mark_price || p.avg_cost || 0));
    clusterGross.set(cluster, (clusterGross.get(cluster) || 0) + value);
  }
  const candidates = [];
  for (const [name, insts] of byName) {
    const quote = quotes.get(name);
    if (!quote || !Number.isFinite(quote.endMs)) continue;
    const favorite = quote.side.yes.price >= quote.side.no.price ? 'yes' : 'no';
    const inst = insts.find((i) => i.outcome_side === favorite);
    if (!inst || positions.has(inst.symbol) || heldEvents.has(inst.event_id)) continue;
    const sq = quote.side[favorite];
    const verdict = classify(
      { ...sq, liquidity: quote.liquidity, endMs: quote.endMs },
      { fillsShort },
    );
    if (!verdict) continue;
    const candidate = {
      name, symbol: inst.symbol, side: favorite, eventId: inst.event_id,
      cluster: clusterOf(name), liquidity: quote.liquidity, endMs: quote.endMs,
      minQty: Number(inst.min_qty || 5), qtyStep: Number(inst.qty_increment || 0.01),
      ...sq, ...verdict,
    };
    candidate.score = rankScore(candidate);
    candidates.push(candidate);
  }
  const tierRank = { core: 0, satellite: 1, filler: 2 };
  candidates.sort((a, b) => tierRank[a.tier] - tierRank[b.tier] || b.score - a.score);

  let plannedGross = gross;
  let plannedCount = positions.size;
  for (const c of candidates) {
    if (nowMs >= DEADLINE_MS) break;
    if (plannedCount >= MAX_POSITIONS) break;
    const notional = Math.min(
      equity * c.sizeFrac,
      equity * GROSS_CAP - plannedGross,
      equity * CLUSTER_CAP - (clusterGross.get(c.cluster) || 0),
      equity * 0.20, // stay well under the venue 25% order cap
    );
    if (notional < equity * 0.003) continue;
    const qty = Number(floorTo(notional / Math.max(c.ask, 0.01), c.qtyStep).toFixed(8));
    if (qty < c.minQty) continue;
    actions.push({
      kind: 'buy', symbol: c.symbol, name: c.name, tier: c.tier,
      price: c.price, ask: c.ask, qty: String(qty),
      notional: Math.round(qty * c.ask), cluster: c.cluster,
      end: new Date(c.endMs).toISOString(),
    });
    plannedGross += qty * c.ask;
    plannedCount += 1;
    clusterGross.set(c.cluster, (clusterGross.get(c.cluster) || 0) + qty * c.ask);
    if (LIVE) {
      try {
        const done = await placeOrder(state, { symbol: c.symbol, side: 'buy', qty: String(qty) });
        actions.at(-1).result = done;
        if (done.filled > 0) {
          state.entries[c.symbol] = {
            name: c.name, side: c.side, cluster: c.cluster,
            entryPrice: c.price, endMs: c.endMs, tier: c.tier,
          };
        }
      } catch (error) { actions.at(-1).error = error.message.slice(0, 200); }
    }
  }

  const summary = {
    at: new Date(nowMs).toISOString(), live: LIVE, equity,
    grossFrac: Number((gross / equity).toFixed(4)),
    positions: positions.size, taggedFills: fills, fillsShort,
    candidates: candidates.length, actions,
  };
  state.log.push({ at: summary.at, equity, actions: actions.length });
  state.log = state.log.slice(-200);
  saveState(state);
  console.log(JSON.stringify(summary, null, 2));
  return summary;
}

const state = loadState();
await cycle(state);
if (process.env.ONCE !== '1') {
  const intervalSec = Number(process.env.POLL_INTERVAL_SEC || 1800);
  setInterval(() => { cycle(state).catch((e) => console.error(e.message)); }, intervalSec * 1000);
}

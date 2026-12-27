// Walrus Prediction Desk — pure strategy rules (no I/O).
//
// Scoring is MPPM(gamma=10) over UTC daily splits: variance is
// punished far harder than mean return is rewarded, and paid
// places need MPPM > 0. The book therefore harvests the
// favorite-longshot / near-resolution convergence of very likely
// binary contracts, diversified so no single surprise, event or
// geopolitical cluster can produce a ruinous daily split.
//
//   core       price 0.985..0.9985, resolves in-window, 3.5% each
//   satellite  price 0.93..0.985,   resolves in-window, 1.25% each
//   filler     price >= 0.99 long-dated, 0.6%, only to reach the
//              >=10 window-fills gate if the core book is thin
//
// Hard caps: 55% gross, 9% per correlation cluster, one side per
// event, at most 22 positions. Cash only, no leverage: a contract
// can lose at most what was paid for it.

export const DEADLINE_MS = Date.parse('2027-01-02T23:47:00Z');
export const IN_WINDOW_END_MS = Date.parse('2027-01-03T12:00:00Z');
export const GROSS_CAP = 0.55;
export const CLUSTER_CAP = 0.09;
export const MAX_POSITIONS = 22;
export const FILL_GOAL = 12;

const CLUSTERS = [
  ['cuba', /cuba|diaz-canel|maduro|venezuela/i],
  ['iran', /iran|hormuz|houthi|israel/i],
  ['russia', /russia|putin|ukraine/i],
  ['bitcoin', /bitcoin|satoshi/i],
  ['election', /election|nominee|president|french|bardella|philippe|melenchon|villepin|lisnard|breton/i],
  ['fed', /\bfed\b|interest rates/i],
  ['ai', /ai model|openai|google|jensen|nvidia/i],
  ['sport', /premier league|madrid|getafe|corners/i],
];

export function clusterOf(name) {
  for (const [cluster, pattern] of CLUSTERS) {
    if (pattern.test(name)) return cluster;
  }
  return 'other:' + name.toLowerCase().slice(0, 24);
}

// candidate: { price, ask, spread, liquidity, endMs }
// Returns { tier, sizeFrac } or null when the contract is not
// worth its variance under gamma = 10.
export function classify(candidate, { fillsShort = false } = {}) {
  const { price, ask, spread, liquidity, endMs } = candidate;
  if (!(price > 0 && price < 1) || !(ask > 0 && ask < 1)) return null;
  if (spread > 0.015 || ask > 0.998) return null; // spread eats the edge
  const inWindow = endMs <= IN_WINDOW_END_MS;
  if (inWindow && price >= 0.985 && price <= 0.9985 && liquidity >= 40000) {
    return { tier: 'core', sizeFrac: 0.035 };
  }
  if (inWindow && price >= 0.93 && price < 0.985 && liquidity >= 50000) {
    return { tier: 'satellite', sizeFrac: 0.0125 };
  }
  if (fillsShort && price >= 0.99 && price <= 0.9985 && liquidity >= 100000) {
    return { tier: 'filler', sizeFrac: 0.006 };
  }
  return null;
}

// Rank by convergence yield per unit of surprise risk: expected
// pull-to-par (1-price)/price discounted by failure odds, with a
// liquidity preference. Core always outranks satellite.
export function rankScore(candidate) {
  const pull = (1 - candidate.price) / candidate.price;
  const surprise = Math.max(1 - candidate.price, 0.001);
  const tierBoost = candidate.tier === 'core' ? 2 : candidate.tier === 'satellite' ? 1 : 0.5;
  return tierBoost * pull / Math.sqrt(surprise)
    * Math.min(1, Math.log10(Math.max(candidate.liquidity, 10)) / 6);
}

// Exit discipline for a held contract at current mark `price`
// bought at `entryPrice`. Returns a reason string or null (hold).
export function exitReason({ price, entryPrice, nowMs }) {
  if (price >= 0.998) return 'converged'; // no upside left
  if (price < 0.88 || price <= entryPrice - 0.05) return 'thesis-broken';
  if (nowMs >= DEADLINE_MS - 12 * 3600 * 1000 && price >= 0.99) {
    return 'lock-before-deadline';
  }
  return null;
}

// Pure strategy math for predicted-crypto-race-01. No I/O here.
// Sunda Strait Capital: EMA(8/21) trend + RSI(14) guard + realized-vol
// scaling, winner-tilted across BTC/ETH/SOL, sized for MPPM(gamma=10)
// over two 12-hour UTC splits: press a clear trend, lock profit in
// once a split is ahead, cut size fast on drawdown. Adapted from the
// EMA Momentum crypto-02 desk; larger caps + tournament profit lock.

export const PER_SYMBOL_CAP = 0.22;
export const GROSS_CAP = 0.55;
export const SHORT_SYMBOL_CAP = 0.1;
export const RACE_START_MS = Date.parse("2026-12-22T12:00:00Z");
export const RACE_END_MS = Date.parse("2026-12-23T12:00:00Z");
export const SPLIT_MS = Date.parse("2026-12-23T00:00:00Z");

export function emaSeries(values, period) {
  if (!Array.isArray(values) || values.length === 0 || period < 1) return [];
  const k = 2 / (period + 1);
  const out = [values[0]];
  for (let i = 1; i < values.length; i++) out.push(values[i] * k + out[i - 1] * (1 - k));
  return out;
}

export function lastEma(values, period) {
  const s = emaSeries(values, period);
  return s.length ? s[s.length - 1] : NaN;
}

export function rsi(values, period = 14) {
  if (!Array.isArray(values) || values.length <= period) return 50;
  let gain = 0, loss = 0;
  for (let i = values.length - period; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    if (d > 0) gain += d; else loss -= d;
  }
  if (loss === 0) return gain === 0 ? 50 : 100;
  const rs = (gain / period) / (loss / period);
  return 100 - 100 / (1 + rs);
}

export function realizedVol(values, lookback = 60) {
  if (!Array.isArray(values) || values.length < 3) return 0;
  const tail = values.slice(-(lookback + 1));
  const rets = [];
  for (let i = 1; i < tail.length; i++) {
    if (tail[i - 1] > 0 && tail[i] > 0) rets.push(Math.log(tail[i] / tail[i - 1]));
  }
  if (rets.length < 2) return 0;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const varr = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length;
  return Math.sqrt(varr);
}

// Momentum over the last `lookback` closes, in log terms.
export function momentum(values, lookback = 30) {
  if (!Array.isArray(values) || values.length <= lookback) return 0;
  const a = values[values.length - 1 - lookback];
  const b = values[values.length - 1];
  return a > 0 && b > 0 ? Math.log(b / a) : 0;
}

// Continuous signal in [-1, 1]. EMA gap normalised by price, blended
// with 30-bar momentum; RSI guard damps stretched entries; vol scaling
// shrinks noisy names. Gamma=10 punishes variance, so smoothness wins.
export function signalFor(closes) {
  if (!Array.isArray(closes) || closes.length < 22) return 0;
  const price = closes[closes.length - 1];
  if (!(price > 0)) return 0;
  const fast = lastEma(closes, 8);
  const slow = lastEma(closes, 21);
  const gap = (fast - slow) / price; // ~0.001 per 0.1% trend separation
  let s = 0.7 * Math.tanh(gap * 250) + 0.3 * Math.tanh(momentum(closes, 30) * 60);
  const r = rsi(closes, 14);
  if (s > 0 && r > 70) s *= Math.max(0.25, 1 - (r - 70) / 40);
  if (s < 0 && r < 30) s *= Math.max(0.25, 1 - (30 - r) / 40);
  const vol = realizedVol(closes, 60);
  const volScale = vol > 0 ? Math.min(1, 0.0025 / vol) : 1;
  return Math.max(-1, Math.min(1, s * volScale));
}

export function drawdownScale(peakEquity, equity) {
  if (!(peakEquity > 0) || !(equity >= 0)) return 1;
  const dd = Math.max(0, (peakEquity - equity) / peakEquity);
  if (dd >= 0.03) return 0;
  if (dd >= 0.015) return 0.5;
  if (dd >= 0.008) return 0.75;
  return 1;
}

// Tournament lock-in: once this split is clearly ahead, protect the
// MPPM instead of giving it back. Cash par (MPPM>0) gates paid places.
export function profitLockScale(splitReturn) {
  if (!Number.isFinite(splitReturn)) return 1;
  if (splitReturn >= 0.012) return 0.15;
  if (splitReturn >= 0.007) return 0.4;
  if (splitReturn >= 0.004) return 0.7;
  return 1;
}

export function riskScale(peakEquity, equity, splitReturn) {
  return Math.min(drawdownScale(peakEquity, equity), profitLockScale(splitReturn));
}

// Flatten into the split boundary (2026-12-23T00:00Z) and race end so
// each 12h split starts/ends in cash and no gap variance leaks in.
export function shouldFlatten(nowMs) {
  const minsToSplit = (SPLIT_MS - nowMs) / 60000;
  if (minsToSplit <= 15 && minsToSplit > 0) return true;
  const minsToEnd = (RACE_END_MS - nowMs) / 60000;
  return minsToEnd <= 15 && minsToEnd > -60;
}

export function rebalanceDeltaUsd(targetWeight, equity, currentQty, price, bandFrac = 0.004) {
  if (!(equity > 0) || !(price > 0)) return 0;
  const delta = targetWeight * equity - currentQty * price;
  return Math.abs(delta) < bandFrac * equity ? 0 : delta;
}

// targets: Map symbol -> weight (fraction of equity, signed if shorts).
// Winner tilt: the strongest signal gets up to 1.3x, the rest 0.85x,
// then per-symbol and gross caps bind. Concentration in the cleanest
// trend beat equal-weight churn on the crypto-02 board.
export function targetWeights(closesBySymbol, opts = {}) {
  const allowShorts = opts.allowShorts === true;
  const scale = typeof opts.scale === "number" ? opts.scale : 1;
  const signals = new Map();
  for (const [sym, closes] of Object.entries(closesBySymbol)) {
    signals.set(sym, signalFor(closes));
  }
  let bestSym = null, bestAbs = 0;
  for (const [sym, sig] of signals) {
    if (Math.abs(sig) > bestAbs) { bestAbs = Math.abs(sig); bestSym = sym; }
  }
  const out = new Map();
  for (const [sym, sig] of signals) {
    const tilt = sym === bestSym && bestAbs > 0.2 ? 1.3 : 0.85;
    const regime = regimeScale(closesBySymbol[sym] ?? []);
    let w;
    if (sig >= 0) w = Math.min(PER_SYMBOL_CAP, sig * PER_SYMBOL_CAP * tilt * regime);
    else w = allowShorts ? Math.max(-SHORT_SYMBOL_CAP, sig * SHORT_SYMBOL_CAP * tilt * regime) : 0;
    out.set(sym, w * scale);
  }
  let gross = 0;
  for (const w of out.values()) gross += Math.abs(w);
  if (gross > GROSS_CAP) {
    const f = GROSS_CAP / gross;
    for (const [k, w] of out) out.set(k, w * f);
  }
  return out;
}

export function mppmGamma10(dailyReturns, gamma = 10) {
  const rs = (dailyReturns ?? []).filter((r) => Number.isFinite(r));
  if (rs.length === 0) return 0;
  let sum = 0;
  for (const r of rs) {
    if (1 + r <= 0) return -100;
    sum += Math.pow(1 + r, 1 - gamma);
  }
  return (365 / (1 - gamma)) * Math.log(sum / rs.length) + 0; // +0 normalises -0
}

// --- Regime + trailing-stop overlays (Sunda Strait desk additions) ---
// Trend regime from EMA slope agreement across two horizons: both the
// fast (8/21) and slow (21/55) gaps pointing the same way is a clean
// regime; disagreement means chop, where gamma=10 wants smaller size.
export function regimeScore(closes) {
  if (!Array.isArray(closes) || closes.length < 56) return 0;
  const price = closes[closes.length - 1];
  if (!(price > 0)) return 0;
  const fastGap = (lastEma(closes, 8) - lastEma(closes, 21)) / price;
  const slowGap = (lastEma(closes, 21) - lastEma(closes, 55)) / price;
  const agree = Math.sign(fastGap) === Math.sign(slowGap) ? 1 : -1;
  const strength = Math.tanh(Math.abs(fastGap) * 300) * 0.6
    + Math.tanh(Math.abs(slowGap) * 300) * 0.4;
  return agree * Math.max(0, Math.min(1, strength));
}

export function regimeScale(closes) {
  const r = regimeScore(closes);
  if (r >= 0.6) return 1.15; // clean trend: press a little harder
  if (r >= 0.25) return 1;
  if (r >= 0) return 0.8;
  return 0.55; // horizons disagree: chop, defend the split
}

// Trailing stop on the split equity curve: once the split has banked
// a peak gain, give back at most a third of it before scaling to 0.2.
export function trailingStopScale(splitPeakReturn, splitReturn) {
  if (!Number.isFinite(splitPeakReturn) || !Number.isFinite(splitReturn)) return 1;
  if (splitPeakReturn < 0.004) return 1; // nothing banked yet
  const giveBack = splitPeakReturn - splitReturn;
  if (giveBack >= splitPeakReturn / 3) return 0.2;
  if (giveBack >= splitPeakReturn / 5) return 0.5;
  return 1;
}

// Dollar notional for a target weight, floored so dust orders that
// only burn the tagged-order budget never reach the venue.
export function positionNotionalUsd(weight, equity, minUsd = 250) {
  if (!(equity > 0) || !Number.isFinite(weight)) return 0;
  const usd = Math.abs(weight) * equity;
  return usd < minUsd ? 0 : Math.round(usd * 100) / 100;
}

// Hours left in the current 12h split; the bot uses this to decide
// whether a fresh position still has time to pay for its variance.
export function splitHoursLeft(nowMs) {
  const boundary = nowMs < SPLIT_MS ? SPLIT_MS : RACE_END_MS;
  return Math.max(0, (boundary - nowMs) / 3600000);
}

export function lateSplitScale(nowMs) {
  const h = splitHoursLeft(nowMs);
  if (h <= 0.25) return 0; // flatten window handles the exit itself
  if (h <= 1) return 0.5;
  if (h <= 2) return 0.8;
  return 1;
}

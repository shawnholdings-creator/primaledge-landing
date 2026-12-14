// api/_exitModel.js — APPROXIMATE replay of the Weekly Income Dashboard exit
// rules (api/trades/_exitRules.js v1) using DAILY stock bars.
//
// Why approximate: we have the stock's daily open/high/low/close, but no
// historical option quotes. Option prices are therefore ESTIMATED with
// Black-Scholes, using the implied volatility that reproduces each signal's
// actual quoted credit at entry (held constant for the life of the trade).
//
// Rules replayed in the same precedence as the live engine:
//   STOP_LOSS        option >= 2x entry credit   (checked first each day — conservative)
//   PROFIT_TARGET    option <= 50% entry credit
//   PRE_ITM          last session before expiration, stock within 1% of strike
//   FORCED_TIME_EXIT expiration-day open (DTE <= 1 is a mandatory close)
//
// Intraday assumptions (daily bars can't show the order of moves):
//   - Entry day: only the closing price is used (the day's high/low may predate the signal)
//   - Gap through the stop/target at the open → exit at the estimated open price
//   - Stop touched intraday             → exit at exactly 2x credit (no slippage)
//   - Target touched intraday           → exit at exactly 50% of credit
//   - Stop and target both possible same day → assume the STOP happened first

const R = 0.04;          // risk-free rate
const YEAR_MS = 365 * 864e5;

function normCdf(x) {
  // Abramowitz–Stegun 7.1.26
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x / 2);
  return x >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}

export function bsPrice(side, S, K, T, sigma) {
  const intrinsic = side === "PUT" ? Math.max(0, K - S) : Math.max(0, S - K);
  if (T <= 0 || sigma <= 0) return intrinsic;
  const sq = sigma * Math.sqrt(T);
  const d1 = (Math.log(S / K) + (R + sigma * sigma / 2) * T) / sq;
  const d2 = d1 - sq;
  const df = Math.exp(-R * T);
  const v = side === "PUT" ? K * df * normCdf(-d2) - S * normCdf(-d1) : S * normCdf(d1) - K * df * normCdf(d2);
  return Math.max(v, intrinsic);
}

export function impliedVol(side, S, K, T, price) {
  let lo = 0.01, hi = 5;
  if (bsPrice(side, S, K, T, hi) < price) return hi;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (bsPrice(side, S, K, T, mid) > price) hi = mid; else lo = mid;
  }
  return (lo + hi) / 2;
}

/** ms timestamp for HH:MM ET on an ET calendar date (YYYY-MM-DD), DST-aware. */
function etTime(dateStr, hh, mm) {
  const [y, m, d] = dateStr.split("-").map(Number);
  // try both offsets, keep the one that formats back to the same ET wall time
  for (const off of [4, 5]) {
    const t = Date.UTC(y, m - 1, d, hh + off, mm);
    const p = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", hour12: false }).format(new Date(t));
    if (Number(p) % 24 === hh) return t;
  }
  return Date.UTC(y, m - 1, d, hh + 5, mm);
}

/**
 * @param trade { side, strike, expiration, credit (per share), stock_price, signaled_at }
 * @param bars  { [YYYY-MM-DD]: {o,h,l,c} } daily bars for the ticker (ET dates)
 * @returns { exit_reason, exit_date, exit_price (per share), pnl_per_contract, iv } or null if data missing
 */
export function simulateExit(trade, bars) {
  const side = String(trade.side || "put").toUpperCase();
  const K = Number(trade.strike);
  const C = Number(trade.credit);
  const S0 = Number(trade.stock_price);
  const signalMs = new Date(trade.signaled_at).getTime();
  const expMs = etTime(trade.expiration, 16, 0);
  if (!(C > 0 && S0 > 0 && K > 0) || !(expMs > signalMs)) return null;

  const T0 = (expMs - signalMs) / YEAR_MS;
  const iv = impliedVol(side, S0, K, T0, C);
  const val = (S, atMs) => bsPrice(side, S, K, Math.max(0, (expMs - atMs) / YEAR_MS), iv);
  const stop = 2 * C, target = 0.5 * C;
  const out = (reason, date, price) => ({
    exit_reason: reason, exit_date: date, exit_price: Math.round(price * 100) / 100,
    pnl_per_contract: Math.round((C - price) * 100 * 100) / 100, iv: Math.round(iv * 1000) / 1000,
  });

  const signalDate = new Date(signalMs).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const days = Object.keys(bars).filter((d) => d >= signalDate && d <= trade.expiration).sort();
  const lastSession = days.filter((d) => d < trade.expiration).slice(-1)[0];

  for (const d of days) {
    const b = bars[d];
    if (!b || ![b.o, b.h, b.l, b.c].every(Number.isFinite)) continue;
    const isEntry = d === signalDate;
    const openMs = etTime(d, 9, 30), midMs = etTime(d, 12, 45), closeMs = etTime(d, 16, 0);
    const worst = side === "PUT" ? b.l : b.h;   // stock move that hurts the short option most
    const best = side === "PUT" ? b.h : b.l;

    // Expiration day: mandatory close at the open (DTE <= 1 since prior close)
    if (d === trade.expiration) {
      const vOpen = val(b.o, openMs + 30 * 60e3);
      return out(vOpen >= stop ? "STOP_LOSS" : "FORCED_TIME_EXIT", d, vOpen);
    }

    // Entry day: the day's high/low may have happened BEFORE the signal was sent,
    // so only the closing price (always after the signal) is checked.
    if (isEntry) {
      const vClose = val(b.c, closeMs);
      if (vClose >= stop) return out("STOP_LOSS", d, vClose);
      if (vClose <= target) return out("PROFIT_TARGET", d, vClose);
      continue;
    }
    // Gap through the stop at the open → exit at the (worse) open price
    const vOpen = val(b.o, openMs);
    if (vOpen >= stop) return out("STOP_LOSS", d, vOpen);
    // Gap through the target at the open → exit at the (better) open price
    if (vOpen <= target) return out("PROFIT_TARGET", d, vOpen);
    // Stop touched intraday (checked before the target — conservative)
    if (val(worst, midMs) >= stop) return out("STOP_LOSS", d, stop);
    // Profit target touched intraday
    if (val(best, midMs) <= target) return out("PROFIT_TARGET", d, target);
    // Pre-ITM: last session before expiration, stock within 1% of strike
    if (d === lastSession) {
      const band = side === "PUT" ? K * 1.01 : K * 0.99;
      const touched = side === "PUT" ? b.l <= band : b.h >= band;
      if (touched) return out("PRE_ITM", d, val(band, midMs));
    }
  }
  return null; // expiration not reached in data yet (open trade) or data gap
}

export const EXIT_MODEL_VERSION = "daily-bars-v1";

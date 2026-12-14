// Vercel Serverless API Route: /api/track-record
// Every real Weekly Income Dashboard signal, scored with an APPROXIMATE replay of
// the dashboard's own exit rules (see api/_exitModel.js) on daily stock prices.
//
// Source: trade history gist (history.json) written by the income-scanner repo.
// Rules (keep in sync with UI copy):
//  - production cohort only (signals actually sent; research rows excluded)
//  - tradable only: sent on an NYSE trading day between 9:30 and 16:00 ET
//  - one row per contract (first time it was signalled)
//  - size by conviction: score >= 75 (A/B) -> 2 contracts, else (C/D) -> 1
//  - exits: STOP_LOSS (option >= 2x credit), PROFIT_TARGET (<= 50% credit),
//    PRE_ITM (last session, within 1% of strike), FORCED_TIME_EXIT (expiration-day open)
//    estimated from daily open/high/low/close — an approximation, labeled as such
//  - held_pnl (official expiration close, no exits) kept for reference/verification
//
//  GET /api/track-record                -> last 14 days
//  GET /api/track-record?view=history   -> since launch (signal log)

import { simulateExit, EXIT_MODEL_VERSION } from "./_exitModel.js";
import { fetchDailyBars } from "./_bars.js";

const GIST_OWNER = "shawnholdings-creator";
const GIST_ID = process.env.TRADE_HISTORY_GIST_ID || "22228548bccb814b3e2b74d7efb154d0";
const RAW_URL = `https://gist.githubusercontent.com/${GIST_OWNER}/${GIST_ID}/raw/history.json`;
const WINDOW_DAYS = 14;
export const HIGH_CONVICTION_SCORE = 75;

const round2 = (n) => Math.round(n * 100) / 100;

/* ── Tradability rule ──────────────────────────────────────────── */
const NYSE_HOLIDAYS = new Set([
  "2025-01-01", "2025-01-20", "2025-02-17", "2025-04-18", "2025-05-26", "2025-06-19", "2025-07-04", "2025-09-01", "2025-11-27", "2025-12-25",
  "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25", "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25",
  "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18", "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24",
]);
const ET_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hour12: false, weekday: "short",
});
export function isTradableSignal(iso) {
  const p = Object.fromEntries(ET_FMT.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  const date = `${p.year}-${p.month}-${p.day}`;
  const mins = (Number(p.hour) % 24) * 60 + Number(p.minute);
  if (p.weekday === "Sat" || p.weekday === "Sun") return false;
  if (NYSE_HOLIDAYS.has(date)) return false;
  return mins >= 570 && mins <= 960; // 9:30–16:00 ET
}

export function convictionFor(score) {
  const s = Number(score) || 0;
  const grade = s >= 85 ? "A" : s >= 75 ? "B" : s >= 65 ? "C" : "D";
  return { grade, contracts: s >= HIGH_CONVICTION_SCORE ? 2 : 1 };
}

/** Held to expiration from the official close — verifiable, no exit assumption. */
export function heldToExpirationPnl(r, contracts) {
  if (r.closing_price == null) return null;
  const close = Number(r.closing_price);
  const strike = Number(r.strike);
  const side = String(r.side || "put").toLowerCase();
  const through = Math.max(0, side === "put" ? strike - close : close - strike);
  return round2((Number(r.credit) * 100 - through * 100) * contracts);
}

/** Unique tradable production signals, oldest first. */
function uniqueSignals(history) {
  const rows = (Array.isArray(history) ? history : [])
    .filter((r) => r && r.cohort === "production" && r.timestamp_utc && isTradableSignal(r.timestamp_utc))
    .sort((a, b) => a.timestamp_utc.localeCompare(b.timestamp_utc));
  const seen = new Set();
  const out = [];
  for (const r of rows) {
    const key = r.contract_symbol || `${r.ticker}|${r.side}|${r.strike}|${r.expiration}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ key, r });
  }
  return out;
}

function toTrade({ key, r }, bars) {
  const credit = Number(r.credit) || 0;
  const { grade, contracts } = convictionFor(r.total_score);
  const expired = r.outcome === "WIN" || r.outcome === "LOSS";
  const tickerBars = bars?.[r.ticker];
  const sim = tickerBars
    ? simulateExit({ side: r.side, strike: r.strike, expiration: r.expiration, credit, stock_price: r.stock_price, signaled_at: r.timestamp_utc }, tickerBars)
    : null;

  let status = "OPEN";
  if (sim) status = sim.pnl_per_contract > 0 ? "WIN" : sim.pnl_per_contract < 0 ? "LOSS" : "FLAT";
  else if (expired) status = "NO_DATA"; // expired but daily prices unavailable — cannot model

  return {
    id: key,
    signaled_at: r.timestamp_utc,
    ticker: r.ticker,
    side: String(r.side || "put").toUpperCase(),
    strike: Number(r.strike),
    expiration: r.expiration,
    stock_price_at_signal: r.stock_price != null ? Number(r.stock_price) : null,
    score: r.total_score ?? null,
    grade,
    contracts,
    credit_per_contract: round2(credit * 100),
    credit_total: round2(credit * 100 * contracts),
    status,
    // Approximate exit-rule replay (primary result)
    exit_reason: sim ? sim.exit_reason : null,
    exit_date: sim ? sim.exit_date : null,
    exit_price: sim ? sim.exit_price : null,
    model_pnl: sim ? round2(sim.pnl_per_contract * contracts) : null,
    // Reference only
    held_pnl: expired ? heldToExpirationPnl(r, contracts) : null,
    closing_price: expired && r.closing_price != null ? Number(r.closing_price) : null,
  };
}

function counts(trades) {
  const closed = trades.filter((t) => t.status === "WIN" || t.status === "LOSS" || t.status === "FLAT");
  const by = (reason) => closed.filter((t) => t.exit_reason === reason).length;
  return {
    signals: trades.length,
    closed: closed.length,
    open: trades.filter((t) => t.status === "OPEN").length,
    no_data: trades.filter((t) => t.status === "NO_DATA").length,
    wins: closed.filter((t) => t.status === "WIN").length,
    losses: closed.filter((t) => t.status === "LOSS").length,
    profit_targets: by("PROFIT_TARGET"),
    stop_losses: by("STOP_LOSS"),
    pre_itm: by("PRE_ITM"),
    time_exits: by("FORCED_TIME_EXIT"),
    contracts: trades.reduce((s, t) => s + t.contracts, 0),
    model_total: round2(closed.reduce((s, t) => s + (t.model_pnl || 0), 0)),
  };
}

const MODEL_INFO = {
  version: EXIT_MODEL_VERSION,
  approximate: true,
  description:
    "Exit rules replayed on daily stock prices; option prices estimated with Black-Scholes at the implied volatility of each signal's quoted credit.",
};

export function buildTrackRecord(history, bars, now = new Date()) {
  const cutoff = new Date(now.getTime() - WINDOW_DAYS * 864e5);
  const trades = uniqueSignals(history)
    .filter(({ r }) => new Date(r.timestamp_utc) >= cutoff)
    .map((s) => toTrade(s, bars))
    .sort((a, b) => b.signaled_at.localeCompare(a.signaled_at));
  return {
    window_days: WINDOW_DAYS,
    window_start: cutoff.toISOString(),
    generated_at: now.toISOString(),
    model: MODEL_INFO,
    summary: counts(trades),
    trades,
  };
}

export function buildHistory(history, bars, now = new Date()) {
  const trades = uniqueSignals(history).map((s) => toTrade(s, bars));
  if (trades.length === 0) return { since: null, generated_at: now.toISOString(), model: MODEL_INFO, summary: null, recent_closed: [], open: [] };
  const closed = trades.filter((t) => t.status === "WIN" || t.status === "LOSS" || t.status === "FLAT");
  return {
    since: trades[0].signaled_at,
    generated_at: now.toISOString(),
    model: MODEL_INFO,
    sizing: { high_conviction_min_score: HIGH_CONVICTION_SCORE, high_contracts: 2, low_contracts: 1 },
    summary: counts(trades),
    recent_closed: closed.slice(-10).reverse(),
    open: trades.filter((t) => t.status === "OPEN").reverse(),
  };
}

export default async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }
  try {
    const resp = await fetch(RAW_URL, { headers: { "User-Agent": "primaledge-track-record" } });
    if (!resp.ok) throw new Error(`gist HTTP ${resp.status}`);
    const history = await resp.json();
    const view = (req.query && req.query.view) || "";

    const signals = uniqueSignals(history);
    const scope = view === "history"
      ? signals
      : signals.filter(({ r }) => new Date(r.timestamp_utc) >= new Date(Date.now() - WINDOW_DAYS * 864e5));
    const from = scope.length ? new Date(scope[0].r.timestamp_utc).getTime() : Date.now();
    const bars = await fetchDailyBars(scope.map(({ r }) => r.ticker), from);

    res.setHeader("Cache-Control", "s-maxage=1800, stale-while-revalidate=3600");
    return res.status(200).json(view === "history" ? buildHistory(history, bars) : buildTrackRecord(history, bars));
  } catch (err) {
    console.error("track-record error:", err.message);
    return res.status(502).json({ error: "Trade history unavailable" });
  }
}

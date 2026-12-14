// Vercel Serverless API Route: /api/track-record
// "What if you took every signal from the last 2 weeks?"
// Source: Weekly Income Dashboard trade history gist (history.json), written by
// the income-scanner repo on every scan and resolved after expiration.
//
// Rules (keep in sync with UI copy):
//  - production cohort only (signals actually sent to members; research rows excluded)
//  - signal time within the last WINDOW_DAYS days
//  - one row per contract (first time it was signalled)
//  - position size by conviction (matches dashboard grades A 85+ / B 75-84 / C 65-74):
//      score >= 75 (A or B)  -> 2 contracts
//      score <  75 (C or D)  -> 1 contract
//  - held to expiration
//  - outcome / P&L per contract come from the scanner's resolver (losses capped at
//    2x credit, modelling an exit before assignment); totals = per-contract x contracts

const GIST_OWNER = "shawnholdings-creator";
const GIST_ID = process.env.TRADE_HISTORY_GIST_ID || "22228548bccb814b3e2b74d7efb154d0";
const RAW_URL = `https://gist.githubusercontent.com/${GIST_OWNER}/${GIST_ID}/raw/history.json`;
const WINDOW_DAYS = 14;
export const HIGH_CONVICTION_SCORE = 75;

const round2 = (n) => Math.round(n * 100) / 100;

/* ── Tradability rule ────────────────────────────────────────────
   A signal only counts if a member could actually have entered it at the
   quoted price: sent on an NYSE trading day between 9:30 and 16:00 ET.
   (Excludes e.g. manual weekend runs and post-close summary scans.)
   Applied to wins and losses alike. */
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

/** P&L if the position was truly held to expiration, from the official close.
 *  Fully verifiable: credit minus the amount the stock finished past the strike. */
export function heldToExpirationPnl(r, contracts) {
  if (r.closing_price == null) return null;
  const close = Number(r.closing_price);
  const strike = Number(r.strike);
  const side = String(r.side || "put").toLowerCase();
  const through = Math.max(0, side === "put" ? strike - close : close - strike);
  return round2((Number(r.credit) * 100 - through * 100) * contracts);
}

export function buildTrackRecord(history, now = new Date()) {
  const cutoff = new Date(now.getTime() - WINDOW_DAYS * 864e5);
  const rows = (Array.isArray(history) ? history : [])
    .filter((r) => r && r.cohort === "production" && r.timestamp_utc && isTradableSignal(r.timestamp_utc))
    .filter((r) => new Date(r.timestamp_utc) >= cutoff)
    .sort((a, b) => a.timestamp_utc.localeCompare(b.timestamp_utc));

  const seen = new Set();
  const trades = [];
  for (const r of rows) {
    const key = r.contract_symbol || `${r.ticker}|${r.side}|${r.strike}|${r.expiration}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const credit = Number(r.credit) || 0;
    const resolved = r.outcome === "WIN" || r.outcome === "LOSS";
    const { grade, contracts } = convictionFor(r.total_score);
    const pnlPer = resolved ? Number(r.pnl_per_contract) || 0 : null;
    trades.push({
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
      status: resolved ? r.outcome : "OPEN",
      pnl_per_contract: resolved ? round2(pnlPer) : null,
      pnl: resolved ? round2(pnlPer * contracts) : null,
      // Verifiable: official expiration close vs strike, no exit assumption
      held_pnl: resolved ? heldToExpirationPnl(r, contracts) : null,
      // Scanner resolver figure: assumes losers were exited at 2x credit (unverified)
      stop_pnl: resolved ? round2(pnlPer * contracts) : null,
      closing_price: resolved && r.closing_price != null ? Number(r.closing_price) : null,
      days_held: resolved ? r.days_held ?? null : null,
    });
  }

  trades.sort((a, b) => b.signaled_at.localeCompare(a.signaled_at));

  const closed = trades.filter((t) => t.status !== "OPEN");
  const wins = closed.filter((t) => t.status === "WIN").length;
  const summary = {
    signals: trades.length,
    closed: closed.length,
    open: trades.length - closed.length,
    wins,
    losses: closed.length - wins,
    win_rate: closed.length ? round2((wins / closed.length) * 100) : null,
    closed_pnl: round2(closed.reduce((s, t) => s + t.pnl, 0)),
    credit_collected: round2(trades.reduce((s, t) => s + t.credit_total, 0)),
    contracts: trades.reduce((s, t) => s + t.contracts, 0),
    high_conviction_signals: trades.filter((t) => t.contracts === 2).length,
  };

  return {
    window_days: WINDOW_DAYS,
    window_start: cutoff.toISOString(),
    generated_at: now.toISOString(),
    summary,
    trades,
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
    res.setHeader("Cache-Control", "s-maxage=300, stale-while-revalidate=600");
    const view = (req.query && req.query.view) || "";
    return res.status(200).json(view === "history" ? buildHistory(history) : buildTrackRecord(history));
  } catch (err) {
    console.error("track-record error:", err.message);
    return res.status(502).json({ error: "Trade history unavailable" });
  }
}

/* ── Full sized history (used while the modeled-trade DB is empty) ──
   Same rules as buildTrackRecord (production only, one row per contract,
   A/B = 2 contracts, C/D = 1), across the whole history, grouped into
   two-week periods (Mon-Fri, by signal date). */
const DAY_MS = 864e5;
function mondayUTC(d) {
  const m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  m.setUTCDate(m.getUTCDate() - ((m.getUTCDay() + 6) % 7));
  return m;
}
const ymd = (d) => d.toISOString().slice(0, 10);

export function buildHistory(history, now = new Date()) {
  const rows = (Array.isArray(history) ? history : [])
    .filter((r) => r && r.cohort === "production" && r.timestamp_utc && isTradableSignal(r.timestamp_utc))
    .sort((a, b) => a.timestamp_utc.localeCompare(b.timestamp_utc));

  const seen = new Set();
  const trades = [];
  for (const r of rows) {
    const key = r.contract_symbol || `${r.ticker}|${r.side}|${r.strike}|${r.expiration}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const { grade, contracts } = convictionFor(r.total_score);
    const resolved = r.outcome === "WIN" || r.outcome === "LOSS";
    const credit = Number(r.credit) || 0;
    const pnlPer = resolved ? Number(r.pnl_per_contract) || 0 : null;
    trades.push({
      id: key,
      signaled_at: r.timestamp_utc,
      ticker: r.ticker,
      side: String(r.side || "put").toUpperCase(),
      strike: Number(r.strike),
      expiration: r.expiration,
      score: r.total_score ?? null,
      grade,
      contracts,
      credit_per_contract: round2(credit * 100),
      credit_total: round2(credit * 100 * contracts),
      status: resolved ? r.outcome : "OPEN",
      pnl: resolved ? round2(pnlPer * contracts) : null,
      // Verifiable: official expiration close vs strike, no exit assumption
      held_pnl: resolved ? heldToExpirationPnl(r, contracts) : null,
      // Scanner resolver figure: assumes losers were exited at 2x credit (unverified)
      stop_pnl: resolved ? round2(pnlPer * contracts) : null,
      days_held: resolved ? r.days_held ?? null : null,
      stock_price_at_signal: r.stock_price != null ? Number(r.stock_price) : null,
      closing_price: resolved && r.closing_price != null ? Number(r.closing_price) : null,
    });
  }
  if (trades.length === 0) {
    return { since: null, summary: null, periods: [], recent_closed: [], open: [] };
  }

  const closed = trades.filter((t) => t.status !== "OPEN");
  const wins = closed.filter((t) => t.status === "WIN").length;
  const total = closed.reduce((s, t) => s + t.pnl, 0);
  const firstDay = new Date(trades[0].signaled_at);
  const weeks = Math.max(1, (now - firstDay) / (7 * DAY_MS));

  // Two-week periods anchored on the Monday of the first signal
  const anchor = mondayUTC(firstDay);
  const buckets = new Map();
  for (const t of closed) {
    const idx = Math.floor((new Date(t.signaled_at) - anchor) / (14 * DAY_MS));
    if (!buckets.has(idx)) buckets.set(idx, []);
    buckets.get(idx).push(t);
  }
  const periods = [...buckets.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([idx, list]) => {
      const start = new Date(anchor.getTime() + idx * 14 * DAY_MS);
      const end = new Date(start.getTime() + 11 * DAY_MS); // Friday of week 2
      const w = list.filter((t) => t.status === "WIN").length;
      const net = list.reduce((s, t) => s + t.pnl, 0);
      return {
        period_start: ymd(start),
        period_end: ymd(end),
        trade_count: list.length,
        contracts: list.reduce((s, t) => s + t.contracts, 0),
        wins: w,
        losses: list.length - w,
        win_rate: round2((w / list.length) * 100),
        net_pnl: round2(net),
        avg_credit: round2(list.reduce((s, t) => s + t.credit_total, 0) / list.length),
        avg_hold_days: round2(list.reduce((s, t) => s + (t.days_held || 0), 0) / list.length),
        trades: list,
      };
    });

  return {
    since: trades[0].signaled_at,
    generated_at: now.toISOString(),
    sizing: { high_conviction_min_score: HIGH_CONVICTION_SCORE, high_contracts: 2, low_contracts: 1 },
    summary: {
      closed: closed.length,
      wins,
      losses: closed.length - wins,
      win_rate: round2((wins / closed.length) * 100),
      total_pnl: round2(total),
      weeks: round2(weeks),
      avg_per_week: round2(total / weeks),
      avg_per_month: round2((total / weeks) * (52 / 12)),
      winning_periods: periods.filter((p) => p.net_pnl > 0).length,
      losing_periods: periods.filter((p) => p.net_pnl < 0).length,
    },
    periods,
    recent_closed: closed.slice(-10).reverse(),
    open: trades.filter((t) => t.status === "OPEN").reverse(),
  };
}

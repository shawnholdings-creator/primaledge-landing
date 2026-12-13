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

export function convictionFor(score) {
  const s = Number(score) || 0;
  const grade = s >= 85 ? "A" : s >= 75 ? "B" : s >= 65 ? "C" : "D";
  return { grade, contracts: s >= HIGH_CONVICTION_SCORE ? 2 : 1 };
}

export function buildTrackRecord(history, now = new Date()) {
  const cutoff = new Date(now.getTime() - WINDOW_DAYS * 864e5);
  const rows = (Array.isArray(history) ? history : [])
    .filter((r) => r && r.cohort === "production" && r.timestamp_utc)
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
    return res.status(200).json(buildTrackRecord(history));
  } catch (err) {
    console.error("track-record error:", err.message);
    return res.status(502).json({ error: "Trade history unavailable" });
  }
}

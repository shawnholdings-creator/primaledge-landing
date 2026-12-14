/* ============================================================
   historicalTrades.ts — real trade history at conviction sizing
   Source: /api/track-record?view=history (trade history gist)
   Sizing: A/B (score 75+) = 2 contracts, C = 1 contract.
   Used by the modeled-trade sections ONLY while the live modeled-trade
   database has no data. Consumers must label it "Historical".
   ============================================================ */

export interface HistTrade {
  id: string;
  signaled_at: string;
  ticker: string;
  side: "PUT" | "CALL";
  strike: number;
  expiration: string;
  score: number | null;
  grade: string;
  contracts: number;
  credit_per_contract: number;
  credit_total: number;
  status: "WIN" | "LOSS" | "OPEN";
  pnl: number | null;
  /** Held to expiration from the official close — verifiable, no exit assumption */
  held_pnl: number | null;
  days_held: number | null;
  stock_price_at_signal: number | null;
  closing_price: number | null;
}

export interface HistPeriod {
  period_start: string;
  period_end: string;
  trade_count: number;
  contracts: number;
  wins: number;
  losses: number;
  win_rate: number;
  net_pnl: number;
  avg_credit: number;
  avg_hold_days: number;
  trades: HistTrade[];
}

export interface HistoryResponse {
  since: string | null;
  generated_at: string;
  summary: {
    closed: number;
    wins: number;
    losses: number;
    win_rate: number;
    total_pnl: number;
    weeks: number;
    avg_per_week: number;
    avg_per_month: number;
    winning_periods: number;
    losing_periods: number;
  } | null;
  periods: HistPeriod[];
  recent_closed: HistTrade[];
  open: HistTrade[];
}

let cache: Promise<HistoryResponse | null> | null = null;

/** Fetch once per page load and share between sections. */
export function fetchHistory(): Promise<HistoryResponse | null> {
  if (!cache) {
    cache = fetch("/api/track-record?view=history")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: HistoryResponse | null) => (d && d.summary && d.summary.closed > 0 ? d : null))
      .catch(() => null);
  }
  return cache;
}

export const usd0 = (n: number, signed = true) => {
  const s = `$${Math.abs(Math.round(n)).toLocaleString("en-US")}`;
  if (!signed) return n < 0 ? `-${s}` : s;
  return n > 0 ? `+${s}` : n < 0 ? `-${s}` : s;
};

export const fmtSince = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/New_York" }) : "—";

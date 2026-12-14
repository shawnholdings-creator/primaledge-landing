/* ============================================================
   historicalTrades.ts — real signal history, scored with an APPROXIMATE
   replay of the dashboard exit rules on daily stock prices.
   Source: /api/track-record?view=history
   Sizing: A/B (score 75+) = 2 contracts, C = 1 contract.
   Used by the Signal History log ONLY while the live modeled-trade
   database has no data. Consumers must label results as estimates.
   ============================================================ */

export type ExitReason = "PROFIT_TARGET" | "STOP_LOSS" | "PRE_ITM" | "FORCED_TIME_EXIT";

export interface HistTrade {
  id: string;
  signaled_at: string;
  ticker: string;
  side: "PUT" | "CALL";
  strike: number;
  expiration: string;
  stock_price_at_signal: number | null;
  score: number | null;
  grade: string;
  contracts: number;
  credit_per_contract: number;
  credit_total: number;
  status: "WIN" | "LOSS" | "FLAT" | "OPEN" | "NO_DATA";
  exit_reason: ExitReason | null;
  exit_date: string | null;
  exit_price: number | null;
  /** Estimated P&L from the exit-rule replay (sized) */
  model_pnl: number | null;
  /** Reference: held to expiration from the official close */
  held_pnl: number | null;
  closing_price: number | null;
}

export interface HistSummary {
  signals: number;
  closed: number;
  open: number;
  no_data: number;
  wins: number;
  losses: number;
  profit_targets: number;
  stop_losses: number;
  pre_itm: number;
  time_exits: number;
  contracts: number;
  model_total: number;
}

export interface HistoryResponse {
  since: string | null;
  generated_at: string;
  model?: { version: string; approximate: boolean; description: string };
  summary: HistSummary | null;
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

export const EXIT_LABEL: Record<ExitReason, string> = {
  PROFIT_TARGET: "Profit target",
  STOP_LOSS: "Stop loss",
  PRE_ITM: "Near-strike exit",
  FORCED_TIME_EXIT: "Time exit",
};

export const fmtSince = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/New_York" }) : "—";

export const daysBetween = (fromIso: string, toYmd: string) => {
  const from = new Date(new Date(fromIso).toLocaleDateString("en-CA", { timeZone: "America/New_York" }) + "T12:00:00Z");
  const to = new Date(`${toYmd}T12:00:00Z`);
  return Math.max(0, Math.round((to.getTime() - from.getTime()) / 864e5));
};

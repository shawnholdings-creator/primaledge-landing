/* ============================================================
   sampleModeledTrades.ts — ILLUSTRATIVE SAMPLE DATA
   Shown only while the live modeled-trade database has no data
   (or is unavailable). Every consumer must label it as SAMPLE.
   Dates are generated relative to "now" so the sample stays current.
   Figures are illustrative, deliberately include losses, and are
   not actual results.
   ============================================================ */

const DAY = 86_400_000;

function isoDaysAgo(days: number, now: number): string {
  return new Date(now - days * DAY).toISOString();
}
function dateDaysFromNow(days: number, now: number): string {
  return new Date(now + days * DAY).toISOString().slice(0, 10);
}

/* ── Shapes mirror /api/trades (BacktestSignalLog) ─────────── */
export interface SampleModeledTrade {
  id: string;
  ticker: string;
  side: "PUT" | "CALL";
  strike: number;
  expiration: string;
  entry_credit: number;
  entry_stock_price: number;
  entry_dte: number;
  alerted_at: string;
  status: string;
  closed_at: string | null;
  exit_debit: number | null;
  exit_reason: string | null;
  days_held: number | null;
  gross_pnl: number | null;
  fees: number | null;
  net_pnl: number | null;
  outcome: "WIN" | "LOSS" | "FLAT" | null;
  tier: string;
  is_spread: boolean;
}

type ClosedSeed = [ticker: string, side: "PUT" | "CALL", strike: number, price: number, credit: number, exit: number, enteredDaysAgo: number, held: number, reason: string];
type OpenSeed = [ticker: string, side: "PUT" | "CALL", strike: number, price: number, credit: number, enteredDaysAgo: number, dte: number];

const CLOSED_SEEDS: ClosedSeed[] = [
  ["SPY", "PUT", 655, 678.4, 3.1, 1.24, 13, 5, "Profit target"],
  ["MSFT", "PUT", 485, 503.2, 4.2, 1.68, 12, 4, "Profit target"],
  ["NVDA", "CALL", 205, 188.6, 3.6, 7.2, 11, 3, "Stop loss"],
  ["AAPL", "PUT", 262.5, 274.9, 2.85, 1.14, 10, 6, "Profit target"],
  ["AMZN", "PUT", 230, 241.7, 3.4, 0.05, 9, 7, "Expired worthless"],
  ["GOOGL", "PUT", 300, 314.3, 3.9, 1.56, 7, 4, "Profit target"],
  ["QQQ", "PUT", 605, 624.8, 4.6, 9.2, 6, 2, "Stop loss"],
  ["LLY", "PUT", 1010, 1052.5, 8.4, 3.36, 4, 3, "Profit target"],
];

const OPEN_SEEDS: OpenSeed[] = [
  ["META", "PUT", 640, 667.3, 6.1, 2, 9],
  ["AVGO", "PUT", 330, 346.8, 4.3, 1, 6],
  ["SPY", "PUT", 660, 681.2, 3.25, 0, 7],
];

const FEES = 1.3;

export function buildSampleTradesResponse(now = Date.now()) {
  const closed_14d: SampleModeledTrade[] = CLOSED_SEEDS.map(([ticker, side, strike, price, credit, exit, ago, held, reason], i) => {
    const gross = Math.round((credit - exit) * 100 * 100) / 100;
    const net = Math.round((gross - FEES) * 100) / 100;
    return {
      id: `sample-closed-${i}`,
      ticker, side, strike,
      expiration: new Date(now - (ago - held - 3) * DAY).toISOString().slice(0, 10),
      entry_credit: credit,
      entry_stock_price: price,
      entry_dte: held + 3,
      alerted_at: isoDaysAgo(ago, now),
      status: "CLOSED",
      closed_at: isoDaysAgo(ago - held, now),
      exit_debit: exit,
      exit_reason: reason,
      days_held: held,
      gross_pnl: gross,
      fees: FEES,
      net_pnl: net,
      outcome: (net > 0 ? "WIN" : net < 0 ? "LOSS" : "FLAT") as SampleModeledTrade["outcome"],
      tier: "standard",
      is_spread: false,
    };
  }).sort((a, b) => (b.closed_at ?? "").localeCompare(a.closed_at ?? ""));

  const open: SampleModeledTrade[] = OPEN_SEEDS.map(([ticker, side, strike, price, credit, ago, dte], i) => ({
    id: `sample-open-${i}`,
    ticker, side, strike,
    expiration: dateDaysFromNow(dte - ago, now),
    entry_credit: credit,
    entry_stock_price: price,
    entry_dte: dte,
    alerted_at: isoDaysAgo(ago, now),
    status: "OPEN",
    closed_at: null, exit_debit: null, exit_reason: null, days_held: null,
    gross_pnl: null, fees: FEES, net_pnl: null, outcome: null,
    tier: "standard", is_spread: false,
  }));

  const wins = closed_14d.filter((t) => t.outcome === "WIN").length;
  const losses = closed_14d.filter((t) => t.outcome === "LOSS").length;
  const net_pnl = Math.round(closed_14d.reduce((s, t) => s + (t.net_pnl ?? 0), 0) * 100) / 100;

  return {
    open,
    closed_14d,
    mtd: { net_pnl, wins, losses, flats: closed_14d.length - wins - losses, count: closed_14d.length, win_rate: (wins / closed_14d.length) * 100 },
    data_health: { last_evaluated: null as string | null, issues: [] as string[] },
  };
}

/* ── Shape mirrors /api/trades/backtest (BacktestResultsTable) ── */
type PeriodSeed = [trades: number, wins: number, netPnl: number, avgCredit: number, avgHold: number];
const PERIOD_SEEDS: PeriodSeed[] = [
  [9, 7, 1186.4, 3.92, 4.1],
  [11, 8, 1342.7, 4.15, 4.6],
  [8, 5, 418.9, 3.71, 3.8],
  [10, 8, 1527.2, 4.33, 4.3],
];

export function buildSampleBacktestResponse(now = Date.now()) {
  // Anchor periods on the most recent completed Friday (UTC)
  const d = new Date(now);
  const back = (d.getUTCDay() + 2) % 7 || 7; // days since last Friday (never today)
  const lastFriday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - back));

  const closed = buildSampleTradesResponse(now).closed_14d;
  const periods = PERIOD_SEEDS.map(([trade_count, wins, net_pnl, avg_credit, avg_hold_days], i) => {
    const end = new Date(lastFriday.getTime() - i * 14 * DAY);
    const start = new Date(end.getTime() - 11 * DAY); // Monday two weeks earlier
    return {
      id: `sample-period-${i}`,
      period_start: start.toISOString().slice(0, 10),
      period_end: end.toISOString().slice(0, 10),
      trade_count, wins, losses: trade_count - wins,
      win_rate: (wins / trade_count) * 100,
      net_pnl, avg_credit, avg_hold_days,
      validation_state: "sample",
      published_at: null,
      strategy_version: "sample",
      isSample: true,
      trades: i === 0
        ? closed.map((t) => ({
            ticker: t.ticker, side: t.side, strike: t.strike, expiration: t.expiration,
            entry_credit: t.entry_credit, net_pnl: t.net_pnl ?? 0, outcome: t.outcome,
            days_held: t.days_held ?? 0, closed_at: t.closed_at ?? "", exit_reason: t.exit_reason,
          }))
        : [],
    };
  });

  return {
    periods,
    total: periods.length,
    access: "public" as const,
    status: "populated" as const,
    screening_completed: true,
    last_evaluated_at: null,
    last_successful_refresh_at: null,
    next_scheduled_review_at: null,
    published_setup_count: periods.length,
    strategy_version: "sample",
    isSample: true,
  };
}

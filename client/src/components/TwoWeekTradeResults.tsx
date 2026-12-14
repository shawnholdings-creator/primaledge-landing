/* ============================================================
   TwoWeekTradeResults.tsx — "If you took every signal for 2 weeks"
   Data: /api/track-record (trade history gist, production signals only)
   Live estimates for open trades: /api/prices
   Sizing: A/B conviction (score 75+) = 2 contracts, C/D = 1 contract
   ============================================================ */

import { useEffect, useMemo, useState } from "react";
import { fetchHistory, usd0, fmtSince, type HistoryResponse } from "../data/historicalTrades";

type Trade = {
  id: string;
  signaled_at: string;
  ticker: string;
  side: "PUT" | "CALL";
  strike: number;
  expiration: string;
  stock_price_at_signal: number | null;
  score: number | null;
  grade: "A" | "B" | "C" | "D";
  contracts: number;
  credit_per_contract: number;
  credit_total: number;
  status: "WIN" | "LOSS" | "OPEN";
  pnl_per_contract: number | null;
  pnl: number | null;
  closing_price: number | null;
  days_held: number | null;
};

type TrackRecord = {
  window_days: number;
  window_start: string;
  generated_at: string;
  summary: {
    signals: number;
    closed: number;
    open: number;
    wins: number;
    losses: number;
    win_rate: number | null;
    closed_pnl: number;
    credit_collected: number;
    contracts: number;
  };
  trades: Trade[];
};

const usd = (n: number, signed = false) => {
  const s = Math.abs(n).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
  if (!signed) return n < 0 ? `-${s}` : s;
  return n > 0 ? `+${s}` : n < 0 ? `-${s}` : s;
};
const fmtDate = (iso: string) =>
  new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso).toLocaleDateString("en-US", {
    month: "short", day: "numeric", timeZone: "America/New_York",
  });
const fmtTime = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" }) + " ET";
const px = (n: number | null) => (n == null ? "—" : `$${n.toFixed(2)}`);

/** "Stock $630.09 → $687.34 at exp" — lets visitors verify on any chart */
function StockPath({ t }: { t: Trade }) {
  if (t.stock_price_at_signal == null) return null;
  return (
    <span className="text-xs text-gray-500 whitespace-nowrap">
      Stock {px(t.stock_price_at_signal)}
      {t.closing_price != null ? <> → {px(t.closing_price)} at exp</> : " at entry"}
    </span>
  );
}

/** Mirrors the resolver: keep the credit if the level holds, else credit minus
 *  the amount through the level, with losses capped at 2x the credit. */
function estimateIfEndedToday(t: Trade, price: number) {
  const credit = t.credit_per_contract;
  const through = t.side === "PUT" ? Math.max(0, t.strike - price) : Math.max(0, price - t.strike);
  const per = through <= 0 ? credit : Math.max(credit - through * 100, -2 * credit);
  return { perContract: per, total: per * t.contracts, holding: through <= 0 };
}

const gradeStyle: Record<string, string> = {
  A: "bg-green-500/20 text-green-300",
  B: "bg-emerald-500/15 text-emerald-300",
  C: "bg-amber-500/15 text-amber-300",
  D: "bg-red-500/15 text-red-300",
};

function StatusPill({ t, live }: { t: Trade; live?: { holding: boolean } }) {
  if (t.status === "WIN") return <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-green-500/15 text-green-400">WIN</span>;
  if (t.status === "LOSS") return <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-red-500/15 text-red-400">LOSS</span>;
  if (!live) return <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-white/10 text-white/60">OPEN</span>;
  return live.holding
    ? <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-green-500/10 text-green-300 whitespace-nowrap">ON TRACK</span>
    : <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-amber-500/15 text-amber-300 whitespace-nowrap">AT RISK</span>;
}

export default function TwoWeekTradeResults() {
  const [data, setData] = useState<TrackRecord | null>(null);
  const [error, setError] = useState(false);
  const [prices, setPrices] = useState<Record<string, number>>({});
  const [history, setHistory] = useState<HistoryResponse | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchHistory().then((h) => { if (!cancelled) setHistory(h); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/track-record")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: TrackRecord) => { if (!cancelled) setData(d); })
      .catch(() => { if (!cancelled) setError(true); });
    return () => { cancelled = true; };
  }, []);

  // Live prices for open trades (refresh every 60s)
  const openTickers = useMemo(
    () => Array.from(new Set((data?.trades ?? []).filter((t) => t.status === "OPEN").map((t) => t.ticker))),
    [data],
  );
  useEffect(() => {
    if (openTickers.length === 0) return;
    let cancelled = false;
    const load = () =>
      fetch(`/api/prices?tickers=${openTickers.join(",")}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (cancelled || !j?.prices) return;
          const next: Record<string, number> = {};
          for (const [k, v] of Object.entries<any>(j.prices)) {
            const p = typeof v === "number" ? v : Number(v?.price ?? v?.c ?? v?.regularMarketPrice);
            if (Number.isFinite(p) && p > 0) next[k.toUpperCase()] = p;
          }
          setPrices(next);
        })
        .catch(() => {});
    load();
    const id = setInterval(load, 60_000);
    return () => { cancelled = true; clearInterval(id); };
  }, [openTickers]);

  const openEstimate = useMemo(() => {
    if (!data) return null;
    let total = 0, priced = 0;
    for (const t of data.trades) {
      if (t.status !== "OPEN") continue;
      const p = prices[t.ticker];
      if (!p) continue;
      total += estimateIfEndedToday(t, p).total;
      priced++;
    }
    return priced > 0 ? { total, priced } : null;
  }, [data, prices]);

  const shell = (children: React.ReactNode) => (
    <div
      data-testid="two-week-trade-results"
      className="@container w-full rounded-xl border border-white/10 bg-[#111] overflow-hidden text-left"
    >
      <div className="px-4 sm:px-6 pt-5 pb-4 border-b border-white/5">
        <p className="text-xs font-mono uppercase tracking-widest text-green-400/80">Real Signals · Track Record</p>
        <h3 className="text-white font-bold text-lg sm:text-xl mt-1">If you had taken every trade we sent</h3>
        <p className="text-gray-400 text-xs sm:text-sm mt-1">
          Every Weekly Income Dashboard signal, taken as sent and held to expiration.
          High-conviction setups (A/B, score 75+) use 2 contracts; others (C) use 1.
        </p>
      </div>
      {history?.summary && (
        <div data-testid="since-launch-summary" className="border-b border-white/5 bg-green-500/[0.03]">
          <p className="px-4 sm:px-6 pt-4 text-xs font-mono uppercase tracking-widest text-green-400/80 m-0">
            Since launch · {fmtSince(history.since)}
          </p>
          <div className="grid grid-cols-2 @2xl:grid-cols-4 gap-px">
            {[
              { label: "Avg / Week", value: usd0(history.summary.avg_per_week), up: history.summary.avg_per_week >= 0 },
              { label: "Avg / Month", value: usd0(history.summary.avg_per_month), up: history.summary.avg_per_month >= 0 },
              { label: "Total", value: usd0(history.summary.total_pnl), up: history.summary.total_pnl >= 0, sub: `${history.summary.closed} closed trades` },
              { label: "Win Rate", value: `${Math.round(history.summary.win_rate)}%`, up: null, sub: `${history.summary.wins}W / ${history.summary.losses}L` },
            ].map((s) => (
              <div key={s.label} className="px-4 sm:px-6 py-3">
                <p className="text-xs uppercase tracking-wider text-gray-500 font-mono m-0">{s.label}</p>
                <p className={`text-2xl sm:text-3xl font-black m-0 mt-1 tabular-nums ${s.up === null ? "text-white" : s.up ? "text-green-400" : "text-red-400"}`}>{s.value}</p>
                {"sub" in s && s.sub ? <p className="text-xs text-gray-500 m-0 mt-0.5">{s.sub}</p> : null}
              </div>
            ))}
          </div>
        </div>
      )}
      {children}
    </div>
  );

  if (error) {
    return shell(<p className="px-4 sm:px-6 py-6 text-sm text-gray-400">Trade results are temporarily unavailable. Please check back shortly.</p>);
  }
  if (!data) {
    return shell(
      <div className="px-4 sm:px-6 py-6 space-y-2" role="status" aria-label="Loading trade results">
        {[0, 1, 2].map((i) => <div key={i} className="h-10 rounded bg-white/5 animate-pulse" />)}
      </div>,
    );
  }

  const { summary, trades } = data;
  if (trades.length === 0) {
    return shell(<p className="px-4 sm:px-6 py-6 text-sm text-gray-400">No signals were sent in the last 14 days.</p>);
  }

  const pnlColor = (n: number) => (n > 0 ? "text-green-400" : n < 0 ? "text-red-400" : "text-white");

  return shell(
    <>
      {/* Recent window */}
      <p className="px-4 sm:px-6 pt-4 pb-1 text-xs font-mono uppercase tracking-widest text-gray-400 m-0">
        Recent trades · last 14 days
      </p>
      <div className="grid grid-cols-2 @2xl:grid-cols-4 gap-px bg-white/5">
        <div className="bg-[#111] px-4 py-4">
          <p className="text-xs uppercase tracking-wider text-gray-500 font-mono">Closed P&amp;L</p>
          <p className={`text-xl sm:text-2xl font-black mt-1 tabular-nums ${pnlColor(summary.closed_pnl)}`}>{usd(summary.closed_pnl, true)}</p>
          <p className="text-xs text-gray-500 mt-0.5">{summary.closed} closed trade{summary.closed === 1 ? "" : "s"}</p>
        </div>
        <div className="bg-[#111] px-4 py-4">
          <p className="text-xs uppercase tracking-wider text-gray-500 font-mono">Win / Loss</p>
          <p className="text-xl sm:text-2xl font-black mt-1 text-white tabular-nums">{summary.wins} / {summary.losses}</p>
          <p className="text-xs text-gray-500 mt-0.5">{summary.win_rate == null ? "—" : `${Math.round(summary.win_rate)}% win rate`}</p>
        </div>
        <div className="bg-[#111] px-4 py-4">
          <p className="text-xs uppercase tracking-wider text-gray-500 font-mono">Open Now</p>
          <p className={`text-xl sm:text-2xl font-black mt-1 tabular-nums ${openEstimate ? pnlColor(openEstimate.total) : "text-white"}`}>
            {openEstimate ? usd(openEstimate.total, true) : summary.open}
          </p>
          <p className="text-xs text-gray-500 mt-0.5">
            {openEstimate ? `${summary.open} open · est. if ended today` : `${summary.open} open trade${summary.open === 1 ? "" : "s"}`}
          </p>
        </div>
        <div className="bg-[#111] px-4 py-4">
          <p className="text-xs uppercase tracking-wider text-gray-500 font-mono">Credit Taken In</p>
          <p className="text-xl sm:text-2xl font-black mt-1 text-white tabular-nums">{usd(summary.credit_collected)}</p>
          <p className="text-xs text-gray-500 mt-0.5">{summary.signals} signals · {summary.contracts} contracts</p>
        </div>
      </div>

      {/* Table (when the container is wide enough) */}
      <div className="hidden @2xl:block">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-white/[0.03] text-gray-400 text-xs uppercase tracking-wider">
              {["Dates", "Ticker", "Setup", "Grade", "Qty", "Credit", "Result", "P&L"].map((h, i) => (
                <th key={h} className={`px-3 py-2 font-semibold whitespace-nowrap ${i >= 4 ? "text-right" : "text-left"}`}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {trades.map((t, i) => {
              const live = t.status === "OPEN" && prices[t.ticker] ? estimateIfEndedToday(t, prices[t.ticker]) : undefined;
              const pnl = t.pnl ?? live?.total ?? null;
              return (
                <tr key={t.id} className={i % 2 === 0 ? "bg-white/[0.02]" : ""}>
                  <td className="px-3 py-2.5 text-gray-400 whitespace-nowrap">
                    {fmtDate(t.signaled_at)} → {fmtDate(t.expiration)}
                    <div className="text-xs text-gray-500">sent {fmtTime(t.signaled_at)}</div>
                  </td>
                  <td className="px-3 py-2.5 font-bold text-white">{t.ticker}</td>
                  <td className="px-3 py-2.5 text-gray-300 whitespace-nowrap">
                    ${t.strike} {t.side === "PUT" ? "Put" : "Call"}
                    <div><StockPath t={t} /></div>
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap"><span className={`px-1.5 py-0.5 rounded text-xs font-bold ${gradeStyle[t.grade]}`}>{t.grade}{t.score != null ? ` · ${t.score}` : ""}</span></td>
                  <td className="px-3 py-2.5 text-right text-gray-300 tabular-nums">{t.contracts}</td>
                  <td className="px-3 py-2.5 text-right text-green-400/90 tabular-nums">{usd(t.credit_total)}</td>
                  <td className="px-3 py-2.5 text-right whitespace-nowrap"><StatusPill t={t} live={live} /></td>
                  <td className={`px-3 py-2.5 text-right font-semibold tabular-nums whitespace-nowrap ${pnl == null ? "text-gray-500" : pnlColor(pnl)}`}>
                    {pnl == null ? "—" : `${usd(pnl, true)}${t.status === "OPEN" ? "*" : ""}`}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Mobile cards */}
      <ul className="@2xl:hidden divide-y divide-white/5">
        {trades.map((t) => {
          const live = t.status === "OPEN" && prices[t.ticker] ? estimateIfEndedToday(t, prices[t.ticker]) : undefined;
          const pnl = t.pnl ?? live?.total ?? null;
          return (
            <li key={t.id} className="px-4 py-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-bold text-white">{t.ticker}</span>
                  <span className="text-gray-300 text-sm whitespace-nowrap">${t.strike} {t.side === "PUT" ? "Put" : "Call"}</span>
                  <span className={`px-1.5 py-0.5 rounded text-xs font-bold ${gradeStyle[t.grade]}`}>{t.grade}</span>
                </div>
                <span className={`font-semibold tabular-nums whitespace-nowrap ${pnl == null ? "text-gray-500" : pnlColor(pnl)}`}>
                  {pnl == null ? "—" : `${usd(pnl, true)}${t.status === "OPEN" ? "*" : ""}`}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 mt-1.5">
                <span className="text-xs text-gray-500">
                  {fmtDate(t.signaled_at)} {fmtTime(t.signaled_at)} → {fmtDate(t.expiration)} · {t.contracts}x · {usd(t.credit_total)} credit
                </span>
                <StatusPill t={t} live={live} />
              </div>
              <div className="mt-1"><StockPath t={t} /></div>
            </li>
          );
        })}
      </ul>

      <p className="px-4 sm:px-6 py-3 text-xs text-gray-500 border-t border-white/5 leading-relaxed">
        *Open trades show an estimate if the trade ended at today's price; final results are set at expiration.
        Only signals sent during market hours (9:30 AM–4:00 PM ET on trading days) are counted. Stock prices
        shown are the price when the signal was sent and the official close on expiration day.
        Hypothetical results based on signals as sent, filled at the signal's quoted credit, before commissions.
        Losses assume an exit at no more than 2× the credit taken in. Updated {fmtDate(data.generated_at)}.
        Past results do not guarantee future performance. Educational only — not financial advice.
      </p>
    </>,
  );
}

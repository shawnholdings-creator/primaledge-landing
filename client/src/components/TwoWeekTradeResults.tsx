/* ============================================================
   TwoWeekTradeResults.tsx — every real signal from the last 2 weeks
   Data: /api/track-record (trade history gist, production signals sent
   during market hours only). Live prices for open trades: /api/prices.
   Sizing: A/B conviction (score 75+) = 2 contracts, C/D = 1 contract.

   P&L shown is HELD TO EXPIRATION from the official expiration close —
   fully verifiable on any chart. No averages or dollar totals are shown
   until the scoring model is fixed (see track record audit 2026-12-13).
   ============================================================ */

import { useEffect, useMemo, useState } from "react";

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
  held_pnl: number | null;
  closing_price: number | null;
  days_held: number | null;
};

type TrackRecord = {
  window_days: number;
  window_start: string;
  generated_at: string;
  summary: { signals: number; closed: number; open: number; wins: number; losses: number };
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

/** Same rule as closed trades: credit minus the amount the stock is past the strike (no cap). */
function estimateIfEndedToday(t: Trade, price: number) {
  const through = t.side === "PUT" ? Math.max(0, t.strike - price) : Math.max(0, price - t.strike);
  const per = t.credit_per_contract - through * 100;
  return { total: per * t.contracts, holding: through <= 0 };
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

  const shell = (children: React.ReactNode) => (
    <div
      data-testid="two-week-trade-results"
      className="@container w-full rounded-xl border border-white/10 bg-[#111] overflow-hidden text-left"
    >
      <div className="px-4 sm:px-6 pt-5 pb-4 border-b border-white/5">
        <p className="text-xs font-mono uppercase tracking-widest text-green-400/80">Real Signals · Last 2 Weeks</p>
        <h3 className="text-white font-bold text-lg sm:text-xl mt-1">Every trade we sent, and how it finished</h3>
        <p className="text-gray-400 text-xs sm:text-sm mt-1">
          Each Weekly Income Dashboard signal from the last 14 days, with the stock price when it was sent and the
          official close on expiration day, so you can check every row yourself. High-conviction setups (A/B, score
          75+) are shown at 2 contracts; others (C) at 1.
        </p>
      </div>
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
  const rowPnl = (t: Trade) => {
    if (t.status !== "OPEN") return t.held_pnl;
    const p = prices[t.ticker];
    return p ? estimateIfEndedToday(t, p).total : null;
  };

  return shell(
    <>
      {/* Counts only — no dollar totals or averages */}
      <div className="grid grid-cols-3 gap-px bg-white/5">
        {[
          { label: "Signals", value: String(summary.signals), sub: "last 14 days" },
          { label: "Finished Past Strike", value: `${summary.wins} / ${summary.losses}`, sub: "kept / lost at expiration" },
          { label: "Still Open", value: String(summary.open), sub: summary.open === 1 ? "trade" : "trades" },
        ].map((s) => (
          <div key={s.label} className="bg-[#111] px-4 py-4">
            <p className="text-xs uppercase tracking-wider text-gray-500 font-mono">{s.label}</p>
            <p className="text-xl sm:text-2xl font-black mt-1 text-white tabular-nums">{s.value}</p>
            <p className="text-xs text-gray-500 mt-0.5">{s.sub}</p>
          </div>
        ))}
      </div>

      {/* Table (when the container is wide enough) */}
      <div className="hidden @2xl:block">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-white/[0.03] text-gray-400 text-xs uppercase tracking-wider">
              {["Dates", "Ticker", "Setup", "Grade", "Qty", "Credit", "Result", "Held to Exp."].map((h, i) => (
                <th key={h} className={`px-3 py-2 font-semibold whitespace-nowrap ${i >= 4 ? "text-right" : "text-left"}`}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {trades.map((t, i) => {
              const live = t.status === "OPEN" && prices[t.ticker] ? estimateIfEndedToday(t, prices[t.ticker]) : undefined;
              const pnl = rowPnl(t);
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
          const pnl = rowPnl(t);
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
        "Held to Exp." is the credit taken in minus how far the stock finished past the strike at the official
        expiration close, multiplied by contracts; no early exit is assumed. *Open trades show what the trade would be
        if it ended at today's price. Only signals sent during market hours (9:30 AM–4:00 PM ET on trading days) are
        listed. Credits are the signal's quoted price; actual fills may differ. Before commissions. Updated{" "}
        {fmtDate(data.generated_at)}. Past results do not guarantee future performance. Educational only — not
        financial advice.
      </p>
    </>,
  );
}

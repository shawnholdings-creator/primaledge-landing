/* ============================================================
   TwoWeekTradeResults.tsx — every real signal from the last 2 weeks
   Data: /api/track-record (trade history gist, production signals sent
   during market hours only). Live prices for open trades: /api/prices.
   Sizing: A/B conviction (score 75+) = 2 contracts, C/D = 1 contract.

   Results are ESTIMATES: the dashboard's exit rules (Trade Management:
   profit target, stop loss, near-strike exit, time exit) replayed on daily
   stock prices — see api/_exitModel.js. Labeled as an approximation.
   ============================================================ */

import { useEffect, useMemo, useState } from "react";
import { EXIT_LABEL, type ExitReason } from "../data/historicalTrades";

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
  status: "WIN" | "LOSS" | "FLAT" | "OPEN" | "NO_DATA";
  exit_reason: ExitReason | null;
  exit_date: string | null;
  exit_price: number | null;
  model_pnl: number | null;
  closing_price: number | null;
};

type TrackRecord = {
  window_days: number;
  generated_at: string;
  summary: { signals: number; closed: number; open: number; profit_targets: number; stop_losses: number; pre_itm: number; time_exits: number; contracts: number; model_total: number };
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

/** Entry stock price + exit (date, estimated option price) — checkable on any chart */
function TradePath({ t }: { t: Trade }) {
  return (
    <span className="text-xs text-gray-500">
      {t.stock_price_at_signal != null && <>Stock {px(t.stock_price_at_signal)} at entry</>}
      {t.exit_reason && t.exit_date && (
        <> · {EXIT_LABEL[t.exit_reason].toLowerCase()} {fmtDate(t.exit_date)} at ≈{px(t.exit_price)}</>
      )}
    </span>
  );
}

const gradeStyle: Record<string, string> = {
  A: "bg-green-500/20 text-green-300",
  B: "bg-emerald-500/15 text-emerald-300",
  C: "bg-amber-500/15 text-amber-300",
  D: "bg-red-500/15 text-red-300",
};

function ExitPill({ t, livePrice }: { t: Trade; livePrice?: number }) {
  const base = "px-2 py-0.5 rounded-full text-xs font-bold whitespace-nowrap";
  if (t.exit_reason === "PROFIT_TARGET") return <span className={`${base} bg-green-500/15 text-green-400`}>TARGET HIT</span>;
  if (t.exit_reason === "STOP_LOSS") return <span className={`${base} bg-red-500/15 text-red-400`}>STOPPED OUT</span>;
  if (t.exit_reason === "PRE_ITM") return <span className={`${base} bg-amber-500/15 text-amber-300`}>NEAR-STRIKE EXIT</span>;
  if (t.exit_reason === "FORCED_TIME_EXIT") return <span className={`${base} bg-white/10 text-white/70`}>TIME EXIT</span>;
  if (t.status === "NO_DATA") return <span className={`${base} bg-white/10 text-white/50`}>NO PRICE DATA</span>;
  if (livePrice == null) return <span className={`${base} bg-white/10 text-white/60`}>OPEN</span>;
  const holding = t.side === "PUT" ? livePrice > t.strike : livePrice < t.strike;
  return holding
    ? <span className={`${base} bg-green-500/10 text-green-300`}>OPEN · ON TRACK</span>
    : <span className={`${base} bg-amber-500/15 text-amber-300`}>OPEN · AT RISK</span>;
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

  // Live prices for still-open trades (refresh every 60s)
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
        <div className="flex items-center gap-2 flex-wrap">
          <p className="text-xs font-mono uppercase tracking-widest text-green-400/80 m-0">Real Signals · Last 2 Weeks</p>
          <span
            data-testid="estimate-badge"
            className="text-xs font-mono font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-[#f0b429]/15 text-[#f0b429] border border-[#f0b429]/30"
          >
            Estimated exits
          </span>
        </div>
        <h3 className="text-white font-bold text-lg sm:text-xl mt-1">Every trade we sent, managed by our exit rules</h3>
        <p className="text-gray-400 text-xs sm:text-sm mt-1">
          Each signal from the last 14 days, closed the way our Trade Management rules say: take profit at 50% of the
          credit, stop out when the option doubles, exit near the strike before expiration, or close on expiration day.
          A/B setups (score 75+) at 2 contracts; C setups at 1.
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
  const other = summary.pre_itm + summary.time_exits;

  return shell(
    <>
      <div className="grid grid-cols-2 @2xl:grid-cols-4 gap-px bg-white/5">
        <div data-testid="estimated-total" className="bg-[#111] px-4 py-4">
          <p className="text-xs uppercase tracking-wider text-gray-500 font-mono">Est. Total P&amp;L</p>
          <p className={`text-xl sm:text-2xl font-black mt-1 tabular-nums ${pnlColor(summary.model_total)}`}>≈ {usd(summary.model_total, true)}</p>
          <p className="text-xs text-gray-500 mt-0.5">{summary.closed} closed · {summary.contracts} contracts</p>
        </div>
        {[
          { label: "Signals", value: String(summary.signals), sub: `${summary.open} still open` },
          { label: "Profit Targets", value: String(summary.profit_targets), sub: "closed at 50% of credit" },
          { label: "Stop Losses", value: String(summary.stop_losses), sub: other ? `+ ${other} other exits` : "closed at 2× credit" },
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
              {["Signal", "Ticker", "Setup", "Grade", "Qty", "Credit", "Exit", "Est. P&L"].map((h, i) => (
                <th key={h} className={`px-3 py-2 font-semibold whitespace-nowrap ${i >= 4 ? "text-right" : "text-left"}`}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {trades.map((t, i) => (
              <tr key={t.id} className={i % 2 === 0 ? "bg-white/[0.02]" : ""}>
                <td className="px-3 py-2.5 text-gray-400 whitespace-nowrap">
                  {fmtDate(t.signaled_at)}
                  <div className="text-xs text-gray-500">{fmtTime(t.signaled_at)} · exp {fmtDate(t.expiration)}</div>
                </td>
                <td className="px-3 py-2.5 font-bold text-white">{t.ticker}</td>
                <td className="px-3 py-2.5 text-gray-300">
                  <span className="whitespace-nowrap">${t.strike} {t.side === "PUT" ? "Put" : "Call"}</span>
                  <div><TradePath t={t} /></div>
                </td>
                <td className="px-3 py-2.5 whitespace-nowrap"><span className={`px-1.5 py-0.5 rounded text-xs font-bold ${gradeStyle[t.grade]}`}>{t.grade}{t.score != null ? ` · ${t.score}` : ""}</span></td>
                <td className="px-3 py-2.5 text-right text-gray-300 tabular-nums">{t.contracts}</td>
                <td className="px-3 py-2.5 text-right text-green-400/90 tabular-nums">{usd(t.credit_total)}</td>
                <td className="px-3 py-2.5 text-right"><ExitPill t={t} livePrice={prices[t.ticker]} /></td>
                <td className={`px-3 py-2.5 text-right font-semibold tabular-nums whitespace-nowrap ${t.model_pnl == null ? "text-gray-500" : pnlColor(t.model_pnl)}`}>
                  {t.model_pnl == null ? "—" : `≈ ${usd(t.model_pnl, true)}`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Mobile cards */}
      <ul className="@2xl:hidden divide-y divide-white/5">
        {trades.map((t) => (
          <li key={t.id} className="px-4 py-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-bold text-white">{t.ticker}</span>
                <span className="text-gray-300 text-sm whitespace-nowrap">${t.strike} {t.side === "PUT" ? "Put" : "Call"}</span>
                <span className={`px-1.5 py-0.5 rounded text-xs font-bold ${gradeStyle[t.grade]}`}>{t.grade}</span>
              </div>
              <span className={`font-semibold tabular-nums whitespace-nowrap ${t.model_pnl == null ? "text-gray-500" : pnlColor(t.model_pnl)}`}>
                {t.model_pnl == null ? "—" : `≈ ${usd(t.model_pnl, true)}`}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 mt-1.5">
              <span className="text-xs text-gray-500">
                {fmtDate(t.signaled_at)} {fmtTime(t.signaled_at)} · exp {fmtDate(t.expiration)} · {t.contracts}x · {usd(t.credit_total)} credit
              </span>
              <ExitPill t={t} livePrice={prices[t.ticker]} />
            </div>
            <div className="mt-1"><TradePath t={t} /></div>
          </li>
        ))}
      </ul>

      <p className="px-4 sm:px-6 py-3 text-xs text-gray-500 border-t border-white/5 leading-relaxed">
        <span className="text-[#f0b429] font-semibold">Estimated results — an approximation.</span>{" "}
        Exits replay our Trade Management rules on each stock's daily open, high, low and close. Historical option
        prices aren't available, so the option's value is estimated from the stock price using the volatility implied
        by the signal's quoted credit. If a stop and a target could both have hit on the same day, the stop is assumed.
        Real fills, slippage and volatility changes can differ. Only signals sent during market hours (9:30 AM–4:00 PM
        ET on trading days) are listed. Before commissions. Updated {fmtDate(data.generated_at)}. Past results do not
        guarantee future performance. Educational only — not financial advice.
      </p>
    </>,
  );
}

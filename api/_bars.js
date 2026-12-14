// api/_bars.js — daily stock bars (Yahoo chart v8), keyed by ET date.
// Used only by the approximate exit model in /api/track-record.

const etDate = (ms) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" });

async function fetchOne(ticker, fromMs) {
  const p1 = Math.floor((fromMs - 3 * 864e5) / 1000);
  const p2 = Math.floor(Date.now() / 1000) + 864e2;
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?period1=${p1}&period2=${p2}&interval=1d`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" }, signal: ctrl.signal });
    if (!r.ok) return null;
    const j = await r.json();
    const res = j?.chart?.result?.[0];
    const q = res?.indicators?.quote?.[0];
    if (!res?.timestamp || !q) return null;
    const out = {};
    res.timestamp.forEach((t, i) => {
      const bar = { o: q.open[i], h: q.high[i], l: q.low[i], c: q.close[i] };
      if ([bar.o, bar.h, bar.l, bar.c].every((v) => Number.isFinite(v))) out[etDate(t * 1000)] = bar;
    });
    return out;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** @returns {Promise<Record<string, Record<string,{o,h,l,c}>>>} missing tickers are omitted */
export async function fetchDailyBars(tickers, fromMs) {
  const unique = [...new Set(tickers.filter(Boolean))];
  const results = await Promise.all(unique.map((t) => fetchOne(t, fromMs)));
  const map = {};
  unique.forEach((t, i) => { if (results[i]) map[t] = results[i]; });
  return map;
}

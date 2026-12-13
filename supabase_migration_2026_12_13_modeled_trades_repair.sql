-- ============================================================
-- Migration 2026-12-13 — Repair live modeled_trades to match v4.2
-- Approved by owner 2026-12-13.
--
-- Root cause: live public.modeled_trades predates supabase_modeled_trades.sql
-- (CREATE TABLE IF NOT EXISTS never added new columns). /api/trades/ingest
-- fails with: "Could not find the 'alerted_at' column of 'modeled_trades'".
--
-- SAFE / IDEMPOTENT: only ADDs missing objects. Never drops or rewrites data.
-- Run the whole file in Supabase → SQL Editor. Re-running is harmless.
-- ============================================================

-- ── STEP 0 (diagnostic, read-only) ──────────────────────────
-- Optional: run this alone first to see the current live columns.
-- SELECT column_name, data_type, is_nullable, column_default
-- FROM information_schema.columns
-- WHERE table_schema = 'public' AND table_name = 'modeled_trades'
-- ORDER BY ordinal_position;

BEGIN;

-- ── STEP 1: add every v4.2 column that is missing ───────────
-- Added as NULLable (existing rows may lack values); STEP 2 tightens
-- NOT NULL only where it is safe.
ALTER TABLE public.modeled_trades
  ADD COLUMN IF NOT EXISTS alert_id TEXT,
  ADD COLUMN IF NOT EXISTS scan_run_id TEXT,
  ADD COLUMN IF NOT EXISTS alerted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS ticker TEXT,
  ADD COLUMN IF NOT EXISTS side TEXT,
  ADD COLUMN IF NOT EXISTS strike NUMERIC(12,2),
  ADD COLUMN IF NOT EXISTS expiration DATE,
  ADD COLUMN IF NOT EXISTS contract_symbol TEXT,
  ADD COLUMN IF NOT EXISTS quantity INTEGER DEFAULT 1,
  ADD COLUMN IF NOT EXISTS multiplier INTEGER DEFAULT 100,
  ADD COLUMN IF NOT EXISTS entry_stock_price NUMERIC(12,2),
  ADD COLUMN IF NOT EXISTS entry_bid NUMERIC(10,4),
  ADD COLUMN IF NOT EXISTS entry_ask NUMERIC(10,4),
  ADD COLUMN IF NOT EXISTS entry_credit NUMERIC(10,4),
  ADD COLUMN IF NOT EXISTS entry_dte INTEGER,
  ADD COLUMN IF NOT EXISTS entry_dte_caller INTEGER,
  ADD COLUMN IF NOT EXISTS entry_score INTEGER,
  ADD COLUMN IF NOT EXISTS entry_grade TEXT,
  ADD COLUMN IF NOT EXISTS entry_quote_source TEXT,
  ADD COLUMN IF NOT EXISTS entry_quote_time TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS entry_quote_retrieved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS entry_quote_timing TEXT DEFAULT 'delayed_unverified',
  ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'OPEN',
  ADD COLUMN IF NOT EXISTS publish_state TEXT DEFAULT 'SHADOW',
  ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reviewed_by TEXT,
  ADD COLUMN IF NOT EXISTS last_evaluated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS exit_stock_price NUMERIC(12,2),
  ADD COLUMN IF NOT EXISTS exit_option_bid NUMERIC(10,4),
  ADD COLUMN IF NOT EXISTS exit_option_ask NUMERIC(10,4),
  ADD COLUMN IF NOT EXISTS exit_debit NUMERIC(10,4),
  ADD COLUMN IF NOT EXISTS exit_reason TEXT,
  ADD COLUMN IF NOT EXISTS exit_quote_source TEXT,
  ADD COLUMN IF NOT EXISTS exit_quote_time TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS exit_quote_retrieved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS days_held INTEGER,
  ADD COLUMN IF NOT EXISTS gross_pnl NUMERIC(12,2),
  ADD COLUMN IF NOT EXISTS fees NUMERIC(8,2) DEFAULT 1.30,
  ADD COLUMN IF NOT EXISTS slippage NUMERIC(8,2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS net_pnl NUMERIC(12,2),
  ADD COLUMN IF NOT EXISTS outcome TEXT,
  ADD COLUMN IF NOT EXISTS rule_version TEXT DEFAULT 'v1',
  ADD COLUMN IF NOT EXISTS calc_version TEXT DEFAULT 'v1',
  ADD COLUMN IF NOT EXISTS tier TEXT DEFAULT 'standard',
  ADD COLUMN IF NOT EXISTS is_spread BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS buy_leg_strike NUMERIC(12,2),
  ADD COLUMN IF NOT EXISTS net_credit NUMERIC(10,4),
  ADD COLUMN IF NOT EXISTS spread_width NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT now();

-- Upsert in ingest/reconcile uses ON CONFLICT (alert_id) → needs a unique index.
CREATE UNIQUE INDEX IF NOT EXISTS modeled_trades_alert_id_uidx
  ON public.modeled_trades(alert_id);

-- ── STEP 2: tighten NOT NULL only where no existing row violates it ──
DO $$
DECLARE
  col TEXT;
  n_null BIGINT;
BEGIN
  FOREACH col IN ARRAY ARRAY[
    'alert_id','scan_run_id','alerted_at','ticker','side','strike','expiration',
    'contract_symbol','quantity','multiplier','entry_stock_price','entry_bid',
    'entry_ask','entry_credit','entry_dte','status','publish_state','tier'
  ] LOOP
    EXECUTE format('SELECT count(*) FROM public.modeled_trades WHERE %I IS NULL', col)
      INTO n_null;
    IF n_null = 0 THEN
      EXECUTE format('ALTER TABLE public.modeled_trades ALTER COLUMN %I SET NOT NULL', col);
    ELSE
      RAISE NOTICE 'Left % nullable: % existing row(s) have NULL', col, n_null;
    END IF;
  END LOOP;
END $$;

-- Value checks (NOT VALID = enforced for new rows, existing rows untouched)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'modeled_trades_side_chk') THEN
    ALTER TABLE public.modeled_trades ADD CONSTRAINT modeled_trades_side_chk
      CHECK (side IN ('PUT','CALL')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'modeled_trades_status_chk') THEN
    ALTER TABLE public.modeled_trades ADD CONSTRAINT modeled_trades_status_chk
      CHECK (status IN ('OPEN','CLOSED','EXPIRED','DATA_REVIEW')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'modeled_trades_publish_chk') THEN
    ALTER TABLE public.modeled_trades ADD CONSTRAINT modeled_trades_publish_chk
      CHECK (publish_state IN ('SHADOW','LIVE')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'modeled_trades_outcome_chk') THEN
    ALTER TABLE public.modeled_trades ADD CONSTRAINT modeled_trades_outcome_chk
      CHECK (outcome IS NULL OR outcome IN ('WIN','LOSS','FLAT')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'modeled_trades_tier_chk') THEN
    ALTER TABLE public.modeled_trades ADD CONSTRAINT modeled_trades_tier_chk
      CHECK (tier IN ('standard','micro')) NOT VALID;
  END IF;
END $$;

-- ── STEP 3: supporting tables (create only if missing) ──────
CREATE TABLE IF NOT EXISTS public.trade_events (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  trade_id UUID NOT NULL REFERENCES public.modeled_trades(id),
  event_type TEXT NOT NULL CHECK (length(event_type) > 0),
  event_data JSONB DEFAULT '{}',
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.recovery_cursors (
  source_name TEXT PRIMARY KEY,
  last_revision_id TEXT NOT NULL,
  last_revision_time TIMESTAMPTZ NOT NULL,
  is_bootstrap BOOLEAN NOT NULL DEFAULT false,
  bootstrapped_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- ── STEP 4: indexes ─────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_trades_status ON public.modeled_trades(status);
CREATE INDEX IF NOT EXISTS idx_trades_publish ON public.modeled_trades(publish_state);
CREATE INDEX IF NOT EXISTS idx_trades_closed_at ON public.modeled_trades(closed_at);
CREATE INDEX IF NOT EXISTS idx_trades_expiration ON public.modeled_trades(expiration);
CREATE INDEX IF NOT EXISTS idx_trades_eval_order
  ON public.modeled_trades(last_evaluated_at NULLS FIRST, alerted_at);
CREATE INDEX IF NOT EXISTS idx_events_trade_id ON public.trade_events(trade_id);

-- ── STEP 5: RLS — service_role only (policies created only if missing) ──
ALTER TABLE public.modeled_trades ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trade_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.recovery_cursors ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='modeled_trades' AND policyname='service_full_trades') THEN
    CREATE POLICY "service_full_trades" ON public.modeled_trades FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='trade_events' AND policyname='service_full_events') THEN
    CREATE POLICY "service_full_events" ON public.trade_events FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='recovery_cursors' AND policyname='service_full_cursors') THEN
    CREATE POLICY "service_full_cursors" ON public.recovery_cursors FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
END $$;

REVOKE ALL ON public.modeled_trades FROM anon, authenticated, PUBLIC;
REVOKE ALL ON public.trade_events FROM anon, authenticated, PUBLIC;
REVOKE ALL ON public.recovery_cursors FROM anon, authenticated, PUBLIC;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.modeled_trades TO service_role;
GRANT SELECT, INSERT ON public.trade_events TO service_role;
GRANT USAGE ON SCHEMA public TO service_role;

COMMIT;

-- ── STEP 6: refresh the PostgREST schema cache ──────────────
NOTIFY pgrst, 'reload schema';

-- ── STEP 7 (separate run) ───────────────────────────────────
-- If the RPC functions (close_trade, advance_recovery_cursor, bootstrap_cursor,
-- read_cursor, review_trades, publish_trades) do not exist yet, also run
-- sections 6+ of supabase_modeled_trades.sql (from the line
-- "-- 6. close_trade" to the end). They are all CREATE OR REPLACE + GRANTs.
-- Check with:
-- SELECT proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace
--   AND proname IN ('close_trade','advance_recovery_cursor','bootstrap_cursor',
--                   'read_cursor','review_trades','publish_trades');

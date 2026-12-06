-- Gram Setu payment reports in Cloudflare D1 (database "gs_reports", binding REPORTS on Worker gramg-photo).
-- Run once:  Cloudflare dashboard → D1 → gs_reports → Console → paste all of this → Execute.
-- Safe to run again (IF NOT EXISTS). Nothing here touches Supabase.
-- Every table is WITHOUT ROWID with only its primary key, so one row = one write (D1 free: 100,000 writes/day).

-- Dynamic Muster Track (pending every 2 h, done every night). One row per MR record.
CREATE TABLE IF NOT EXISTS mr_track (
  prefix TEXT NOT NULL,          -- GP, e.g. WB-08-005-014
  kind TEXT NOT NULL,            -- pending | done
  k TEXT NOT NULL,               -- row key made by the Pi
  h TEXT,                        -- row hash made by the Pi (to send only changed rows)
  work_code TEXT, mr_no TEXT, staff TEXT, rec TEXT,
  closure TEXT, fill TEXT, wl_date TEXT, wl_no TEXT, fto_no TEXT, fto_date TEXT, sign1 TEXT, sign2 TEXT,
  stage TEXT,                    -- fill | wl | sign1 | sign2 | other | done
  stage_days INTEGER,
  at TEXT,
  PRIMARY KEY (prefix, kind, k)
) WITHOUT ROWID;

-- R8.1.1 FTO sent to Bank, GP level. One row per FTO.
CREATE TABLE IF NOT EXISTS fto_list (
  prefix TEXT NOT NULL, kind TEXT NOT NULL, k TEXT NOT NULL, h TEXT,
  fto_date TEXT, head TEXT,
  txn INTEGER, amt REAL, txn_ok INTEGER, amt_ok REAL, txn_rej INTEGER, amt_rej REAL, amt_net REAL, invalid INTEGER,
  at TEXT,
  PRIMARY KEY (prefix, kind, k)
) WITHOUT ROWID;

-- R8.1.1 FTO Status, block summary per GP. One row per block per day per GP (today's row is overwritten each run).
CREATE TABLE IF NOT EXISTS fto_block (
  blk TEXT NOT NULL, day TEXT NOT NULL, gp_name TEXT NOT NULL,
  total INTEGER, s1_done INTEGER, s1_pend INTEGER, s2_done INTEGER, s2_pend INTEGER,
  sent_fto INTEGER, sent_txn INTEGER, done_fto INTEGER, done_txn INTEGER,
  part_fto INTEGER, part_txn_ok INTEGER, part_txn_pend INTEGER, pend_fto INTEGER, pend_txn INTEGER,
  r_ok INTEGER, r_invalid INTEGER, r_rej INTEGER, r_total INTEGER,
  at TEXT,
  PRIMARY KEY (blk, day, gp_name)
) WITHOUT ROWID;

-- R14.3 Delay Monitoring, block summary per GP. Same daily snapshot rule.
CREATE TABLE IF NOT EXISTS delay_block (
  blk TEXT NOT NULL, day TEXT NOT NULL, gp_name TEXT NOT NULL,
  att_t1 INTEGER, mb_t4 INTEGER, wl_t5 INTEGER, sig1_t6 INTEGER, sig2_t7 INTEGER,
  at TEXT,
  PRIMARY KEY (blk, day, gp_name)
) WITHOUT ROWID;

-- Today's NMMS attendance (public NMMS Daily Attendance), block summary per GP. Same daily snapshot rule.
-- (The Worker also creates this table by itself the first time, so running this again is optional.)
CREATE TABLE IF NOT EXISTS nmms_block (
  blk TEXT NOT NULL, day TEXT NOT NULL, gp_name TEXT NOT NULL,
  works INTEGER, msrs INTEGER, pd REAL,
  detail TEXT,                   -- latest day only: JSON [[work_code, mr_no, pd], ...] of that GP
  at TEXT,
  PRIMARY KEY (blk, day, gp_name)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS nmms_meta (blk TEXT PRIMARY KEY, name TEXT) WITHOUT ROWID;   -- block name for the card
CREATE TABLE IF NOT EXISTS nmms_gps (blk TEXT NOT NULL, gp_name TEXT NOT NULL, PRIMARY KEY (blk, gp_name)) WITHOUT ROWID;   -- every GP of the block (0 when not on NMMS)

-- FTO waiting for 1st / 2nd sign (GP rows replaced each run) and worker-wise payment per FTO (2026-12-06).
-- Paid money is kept one row per WL; only rejected / pending workers are kept one by one. The Worker also makes these itself.
CREATE TABLE IF NOT EXISTS fto_sign (prefix TEXT NOT NULL, stage TEXT NOT NULL, fto TEXT NOT NULL, head TEXT NOT NULL DEFAULT '',
  sign_date TEXT, txn INTEGER, amt REAL, at TEXT, PRIMARY KEY (prefix, stage, fto, head)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS fto_wl (prefix TEXT NOT NULL, fto TEXT NOT NULL, wl TEXT NOT NULL, n INTEGER, n_ok INTEGER, amt_ok REAL,
  n_rej INTEGER, amt_rej REAL, n_pend INTEGER, amt_pend REAL, last TEXT, at TEXT, PRIMARY KEY (prefix, fto, wl)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS fto_rej (prefix TEXT NOT NULL, fto TEXT NOT NULL, k TEXT NOT NULL, jc TEXT, name TEXT, wl TEXT, amt REAL,
  txn_date TEXT, status TEXT, reason TEXT, at TEXT, PRIMARY KEY (prefix, fto, k)) WITHOUT ROWID;

-- Last update time of each report per GP / block
CREATE TABLE IF NOT EXISTS sync_state (key TEXT PRIMARY KEY, at TEXT, total INTEGER) WITHOUT ROWID;

-- Rows written per UTC day (the Worker stops writes before the free limit)
CREATE TABLE IF NOT EXISTS usage_day (day TEXT PRIMARY KEY, w INTEGER) WITHOUT ROWID;

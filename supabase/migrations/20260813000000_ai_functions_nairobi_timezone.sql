-- Interpret dates in the AI analytics functions in East Africa Time
-- =====================================================================
-- PROBLEM: these functions turn a calendar date (p_start_date, p_end_date)
-- into a timestamp with `date::timestamptz`, and group audits by
-- created_at::date. Both use the DATABASE SESSION time zone, which on
-- Supabase is UTC. Kenya is UTC+3, so an audit made at 01:30 on 2 November
-- in Nairobi (22:30 UTC on 1 November) was counted on the wrong day, and
-- "days since last visit" was off for audits made between midnight and
-- 03:00. The app already avoids this in the browser (localIsoDate); this
-- applies the same rule inside the database.
-- FIX: pin each function's time zone with a function-level SET. This does
-- not change any function body, signature or result shape, and it is safe
-- to re-run.
-- NOT COVERED: get_ai_audit_submission_metrics is not defined in this
-- repository, so its signature and body cannot be checked and it is left
-- alone. Its date boundaries remain in UTC (see docs/AI_ARCHITECTURE.md).
-- =====================================================================

alter function get_ai_overview_metrics(date, date) set timezone = 'Africa/Nairobi';
alter function get_ai_outlet_metrics(date, date) set timezone = 'Africa/Nairobi';
alter function get_ai_outlet_repeat_issues(date, date, integer) set timezone = 'Africa/Nairobi';
alter function get_ai_cross_dimension(date, date, text) set timezone = 'Africa/Nairobi';
alter function get_ai_auditor_metrics(date, date) set timezone = 'Africa/Nairobi';
alter function get_ai_distributor_metrics(date, date) set timezone = 'Africa/Nairobi';

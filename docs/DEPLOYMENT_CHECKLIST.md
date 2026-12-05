# Deployment checklist

Do the steps **in this order**: database → Edge Function → frontend. The new app code writes columns and calls functions that do not exist until the migrations are applied, so deploying the frontend first would break audit saving.
Tick each box only after its check passes. If a check fails, stop and do not continue.

Branch: `feature/ai-hardening-outlets-gps`. `main` deploys to Vercel automatically, so **do not merge until step 4**.

---

## 0. Before you start
- [ ] **Back up the database.** Supabase dashboard → Database → Backups (or `pg_dump`). Note the time.
- [ ] You can sign in to the Supabase dashboard and have the Supabase CLI logged in (`supabase login`, `supabase link --project-ref <ref>`).
- [ ] Create two throwaway test accounts in the app (one **auditor**, one **supervisor**). Do not use real users for the smoke tests.
- [ ] Check what is already in the database (SQL editor):
  ```sql
  select proname from pg_proc where proname in
    ('get_ai_auditor_metrics','get_ai_distributor_metrics','get_ai_outlet_metrics','get_ai_audit_submission_metrics');
  select column_name from information_schema.columns where table_name = 'profiles' and column_name = 'role';
  ```
  All four functions and `profiles.role` must exist. Migration 20260813 changes the first two, so it fails without them.

## 1. Database migrations
Run each file from `supabase/migrations` in this order, in the SQL editor or with `supabase db push`. **Do not run `20260805` or `20260807` again**; they are older versions of a function that later migrations replace.

| Order | File | Check afterwards |
|---|---|---|
| 1 | `20260810000000_normalized_outlets_and_location_verification.sql` | queries A and B below |
| 2 | `20260811000000_ai_analytics_v2.sql` | `select get_ai_overview_metrics(null, null);` returns JSON with `overall` and `area_performance` |
| 3 | `20260812000000_ai_rate_limiting.sql` | `select count(*) from ai_usage_log;` returns 0 |
| 4 | `20260813000000_ai_functions_nairobi_timezone.sql` | query C below |
| 5 | `20260814000000_ai_feedback.sql` | `select ai_feedback_summary();` returns `"total": 0` |

A. What the backfill did to your existing audits:
```sql
select (select count(*) from outlets)                        as outlets,
       (select count(*) from outlets where needs_review)     as outlets_needing_review,
       (select count(*) from audit_submissions where outlet_id is not null) as linked_audits,
       (select count(*) from audit_submissions where outlet_id is null)     as unlinked_audits,
       (select count(*) from outlet_backfill_review)         as in_review_queue;
```
B. Nothing was lost (the two numbers must match what you had before):
```sql
select count(*) from audit_submissions;
```
C. Time zones are pinned (6 rows, each containing `TimeZone=Africa/Nairobi`):
```sql
select proname, proconfig from pg_proc where proname in
 ('get_ai_overview_metrics','get_ai_outlet_metrics','get_ai_outlet_repeat_issues','get_ai_cross_dimension','get_ai_auditor_metrics','get_ai_distributor_metrics');
```
- [ ] Review the queue. Audits there were **not** linked because the name was generic (shop, duka, kiosk) or the same name appeared at places far apart:
  ```sql
  select reason, shop_name, area, count(*) from outlet_backfill_review where resolved_at is null group by 1,2,3 order by 4 desc;
  ```
  They stay usable; they just do not count towards outlet-level analysis until someone decides.
- [ ] Decide the location settings (defaults: 100 m radius, 150 m accuracy limit). These are engineering judgement, not an approved company rule:
  ```sql
  select * from app_settings where key = 'location_verification';
  ```

## 2. Edge Function
- [ ] Set secrets (never commit them; `GEMINI_API_KEY` may already exist):
  ```bash
  supabase secrets set GEMINI_API_KEY=<your key>
  # optional: GEMINI_MODEL=<model id>  AI_MIN_AUDITS=5  AI_RATE_LIMIT_QUERY=20/600
  ```
- [ ] Deploy from the repository root so `supabase/config.toml` and `supabase/functions/_shared` are included:
  ```bash
  supabase functions deploy ai-dashboard-query
  ```
- [ ] The deploy must finish **without** "module not found" for `_shared/...`. This bundling has **not been verified**; if it fails, stop and send me the message.
- [ ] Dashboard → Edge Functions → `ai-dashboard-query`: "Verify JWT" is **on**.
- [ ] Smoke tests. Replace the placeholders; get user tokens by signing the test accounts in (never paste real passwords into chat):
  ```bash
  URL=https://<project-ref>.supabase.co/functions/v1/ai-dashboard-query
  curl -s -X POST $URL -H "Content-Type: application/json" -d '{"mode":"query","question":"hi"}'                                   # no token
  curl -s -X POST $URL -H "Authorization: Bearer <ANON KEY>" -H "Content-Type: application/json" -d '{"mode":"query","question":"hi"}'   # anon key
  curl -s -X POST $URL -H "Authorization: Bearer <AUDITOR TOKEN>" -H "Content-Type: application/json" -d '{"mode":"query","question":"hi"}'
  ```
  | Request | Expected |
  |---|---|
  | no token | 401 |
  | public anon key | 401 |
  | auditor, `query` or `weekly_brief` | 403 |
  | auditor, `full_report` | 200 (own audits only) |
  | supervisor, `query` with a real question | 200 with `answer` and `evidence` |
  | extra field such as `"role":"admin"` | 400 |
  | `startDate` of `2026-13-01` | 400 |
  | body over 64 KB | 413 |
  | 21 supervisor questions within 10 minutes | the 21st returns 429 with a `Retry-After` header |
- [ ] Supabase dashboard → Edge Functions → Logs show JSON lines with `"event":"ai_request"` and no keys or tokens.
- [ ] `select user_id, mode, created_at from ai_usage_log order by created_at desc limit 5;` shows your test requests.

## 3. Merge and frontend
- [ ] Open the pull request: https://github.com/shifuuntold/excel-audit-system/pull/new/feature/ai-hardening-outlets-gps and read the diff.
- [ ] Add the CI file: GitHub → Add file → `.github/workflows/ci.yml`, paste the contents of `ci.yml` (my token cannot push workflow files). The checks must pass on the pull request.
- [ ] Merge to `main`. Vercel deploys automatically.

## 4. Check the live app (use the test accounts)
- [ ] Auditor: record an audit for an **existing** outlet (pick it from the list); check its detail page shows a **Location check** line.
- [ ] Auditor: record an audit for a **new** outlet; check the new outlet appears in the picker for the next audit.
- [ ] Auditor: record an audit with the connection turned off; reconnect and confirm it syncs once (no duplicate).
- [ ] Auditor: the AI assistant button is hidden, but the Reports page can still generate an AI report for their own audits.
- [ ] Supervisor: ask the AI a question; the answer shows an **Evidence** line.
- [ ] Supervisor: generate a **Management Brief**; it shows the period and generation time.
- [ ] Supervisor: generate a report; if you add an audit in another tab first, the page should refuse and ask you to reload.
- [ ] Supervisor: thumbs-down an answer, choose a reason, then check:
  ```sql
  select feedback, reason, query_type, verification_status from ai_feedback order by created_at desc limit 5;
  ```
- [ ] History and Reports date filters: an audit made at 01:30 in Nairobi appears on its own date.

## 5. Afterwards
- [ ] Run the evaluation (`evals/README.md`) and record real results in `docs/AI_EVALUATION.md`. Until then nothing about accuracy may be claimed.
- [ ] **Revoke the GitHub token** you shared.
- [ ] Make the database reproducible. Export the base schema and policies so I can audit them and so the repository can rebuild the database:
  ```bash
  supabase db dump --schema public -f base_schema.sql
  ```
  ```sql
  select tablename, policyname, cmd, roles, qual, with_check from pg_policies where schemaname = 'public' order by tablename, policyname;
  ```
  Send me both outputs; do not commit `base_schema.sql` until it has been reviewed.
- [ ] Locally run `npm audit fix` and test: dompurify, nanoid, react-router, source-map-js and vite have fixes available. `xlsx` has none (the app only writes Excel files).

## Rollback
- **Frontend:** Vercel → Deployments → previous deployment → "Instant Rollback".
- **Edge Function:** `git checkout 410da65 -- supabase/functions` then `supabase functions deploy ai-dashboard-query`. This restores the **old function, which has no sign-in check**, so use it only briefly, and restore the new one afterwards.
- **Database:** the migrations only add tables and columns and replace AI functions; the old app keeps working with them in place, so they do not need to be reversed. If you must restore, use the backup from step 0 (this loses data written since).

## Known limitations to accept before real users rely on it
Supervisors see all audits (no team scoping) · AI evaluation not yet run · base schema and its policies are not versioned and were not audited · reports use the newest 1000 audits · location radius and rate limits are judgement values · injection screening is pattern based.

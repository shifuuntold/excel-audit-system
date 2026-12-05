# AI architecture

Status labels: **IMPLEMENTED** (in the repository and covered by passing tests) · **PATCH PREPARED** · **PROPOSED** · **BLOCKED** · **FUTURE WORK** · **NOT VERIFIED**.
Nothing here is evidence of AI accuracy or usefulness. No evaluation has been run (see `AI_EVALUATION.md`).

## Principle
The database is the source of truth. Deterministic code calculates facts. The language model explains them.

## Flow
```
Browser (signed-in user)
  └─ POST /functions/v1/ai-dashboard-query  { mode, question?, startDate?, endDate?, history? | reportData? }
       1. size limit, JSON parse
       2. authorize: user token -> user id -> role from `profiles` (server side)         401 / 403
       3. validate: modes, dates, lengths, unknown fields rejected                       400 / 413
       4. rate limit per user and mode (database function, fails closed)                 429 / 503
       5. router: question -> one of 11 query types, or declined
       6. database functions (aggregates only) -> data contract check                    502 on mismatch
       7. rules R01-R11 -> findings, each with evidence; one outcome per rule
       8. minimum-sample gate (< 5 audits => "insufficient data", model not called)
       9. grounded prompt: trusted metrics + findings + cleaned question/history
      10. Gemini (JSON mode, bounded retries, timeout)
      11. structure check, numeric verification, one correction retry, else verified findings only
      12. response: answer, evidence, confidence label, flags, verification status
```

## Authorization (IMPLEMENTED; deployed behaviour NOT VERIFIED)
| Mode | Roles | Reads |
|---|---|---|
| `query` | supervisor, admin | team-wide aggregates (service-role key, after authorization) |
| `weekly_brief` (shown as *Management Brief*) | supervisor, admin | team-wide aggregates |
| `full_report` | auditor, supervisor, admin | the server fetches the audits itself: an **auditor** only their own, supervisors and admins all. The browser sends filters only (`startDate`, `endDate`, `areaId`), never figures |

* The role is read from `profiles` by the server. The request body cannot supply it (unknown fields are rejected).
* The public anon key is a valid JWT but identifies no user, so it is refused (401).
* `supabase/config.toml` sets `verify_jwt = true` for the function. The function does not rely on it.
* Supervisors currently see all audits in this application, so supervisor means organisation-wide. Per-supervisor area scoping needs a team model that does not exist (FUTURE WORK).
* The service-role key appears only in `Deno.env` inside the Edge Function; it is not in `src/`, `scripts/` or the build configuration (checked in source; deployed environment NOT VERIFIED).

## Database function contracts (IMPLEMENTED; checked against the SQL in tests)
All take `(p_start_date date, p_end_date date)` unless stated. Dates are inclusive and interpreted in `Africa/Nairobi` (migration `20260813`). Contracts are enforced at run time by `contract.ts`; a missing field is an error, never a silent skip.

| Function | Returns (jsonb) |
|---|---|
| `get_ai_overview_metrics` | `{overall: {total_audits, outlets_audited, active_outlets, coverage_pct, auditors_active, visits_confirmed, visits_confirmed_pct, promotions_recorded, promotion_rate_pct, location_verified, location_outside_radius, location_low_accuracy, location_unavailable, audits_without_outlet_link, missing_person_met, missing_mobile, missing_location}, area_performance: [{area, audits, outlets_audited, active_outlets, coverage_pct, visits_confirmed_pct, promotion_rate_pct}]}` |
| `get_ai_outlet_metrics` | per active outlet: `outlet_id, outlet_key, outlet_name, area, visit_count` (in period), `last_visit_date` (**all history**), `days_since_last_visit` (**all history**), `ever_had_promotion`, `visits_unconfirmed`, `location_outside_radius`, `coordinates`, `needs_review` |
| `get_ai_outlet_repeat_issues(…, p_min_occurrences int)` | `outlet_id, outlet_name, area, issue_type, issue_detail, occurrences, total_visits, occurrence_pct, last_visit_date` |
| `get_ai_cross_dimension(…, p_dimension text)` | `row_label, col_label, audits, hits, pct` for `area_product`, `product_week`, `auditor_week` |
| `get_ai_auditor_metrics` | `auditor_id, auditor_name, audit_count, areas_covered, promotions_recorded, visits_confirmed, last_audit_date, days_since_last_audit` |
| `get_ai_distributor_metrics` | `distributor_name, mention_count, areas_covered, areas, last_seen_date` |
| `get_ai_audit_submission_metrics` | **NOT VERIFIED / BLOCKED**: not defined in this repository. Used only to pass product-availability and competitor context to the model; no rule reads it. Its dates are interpreted in UTC. |
| `ai_rate_limit_check`, `ai_usage_prune` | service role only |

Definitions: *coverage* = distinct active outlets audited ÷ active outlets registered. Outlet recency looks at all history, so an outlet with no audit in the period still appears (`visit_count` 0) and can be reported overdue.

## Report flow (`full_report`)
`validate` (filters only; any other field, including `reportData` or a role, is rejected) → `reportScopeUserId` and `fetchReportAudits` (service role, explicit user filter for auditors) → shared `buildAiReportMetrics` → minimum-sample rule → sanitised prompt → Gemini → structure check → every bullet with a figure not in the server's metrics is withheld and counted → response with the metrics, period, area, generation time and truncation flag.

## Roles of each part
| Deterministic code | Gemini |
|---|---|
| totals, counts, rates, rankings, trends, thresholds, outlet recency, coverage, repeat-problem detection, confidence label | explain findings, prioritise, suggest follow-up, plain language |
The model never calculates a figure. Any figure in its reply must appear in the supplied data (to rounding) or the reply is corrected once and then withheld.

## Safeguards
Structured output (JSON mode + strict shape check) · numeric verification · minimum sample (5, `AI_MIN_AUDITS`) · prompt-injection screening of questions, history and all database text (pattern based: reduces, does not remove, the risk) · data contract validation · bounded retries (timeouts, 429, 5xx; at most 2 retries) · safe error messages with a reference id · structured logs without credentials or content · per-user rate limits.

## Rate limits (judgement; no usage data yet)
`query` 20 per 10 min · `weekly_brief` 5 per hour · `full_report` 10 per hour. A question costs at most 4 model calls, so the worst case is 80 calls per user per 10 minutes. Override with `AI_RATE_LIMIT_QUERY`, `AI_RATE_LIMIT_WEEKLY_BRIEF`, `AI_RATE_LIMIT_FULL_REPORT` (`"<requests>/<seconds>"`). If the limiter cannot be reached the request is refused.

## Confidence
The confidence label is **data confidence**: how complete the outlet link and GPS capture are. It is a heuristic, not a measure of model accuracy.

## Model
`GEMINI_MODEL` (default `gemini-3.1-flash-lite`, the model the project already used). It was not changed because no evaluation supports a change. Suitability for structured output, cost and latency is **NOT VERIFIED**. A response *schema* is not sent because the model's support for it was not verified.

## Environment variables (Edge Function)
`GEMINI_API_KEY` (required) · `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (provided by Supabase) · `GEMINI_MODEL`, `AI_MIN_AUDITS`, `AI_RATE_LIMIT_*` (optional).

## Known limitations (be honest about these)
1. **Report figures come from the server, but only the newest 1000 matching audits are used** (the same cap as the report page). The response says when the list was truncated (`truncated`, `matching_audits`). The page and the server compute the figures with one shared module (`supabase/functions/_shared/reportMetrics.ts`), and the page refuses to show AI text if its own figures differ from the server's (`src/services/reportConsistency.js`). **IMPLEMENTED and tested with fakes; NOT VERIFIED:** that the Supabase deploy bundles the `_shared` imports, and behaviour against the live database.
   * Report date filters now use East Africa Time day boundaries in the browser as well as on the server, so the page and the server agree. This changes where an audit made between midnight and 03:00 appears in History and Reports compared with before.
2. The base schema (`profiles`, `areas`, `audit_submissions`, and their policies) is not versioned, so the database cannot be rebuilt from source control. **BLOCKED** until the live schema is exported.
3. Ratings are now recorded in `ai_feedback` (metadata only: query type, verification status, data confidence and an optional reason; no question or answer text) and summarised by `ai_feedback_summary()`. Conversations are still stored as one JSON array per user; that is adequate at this scale, but it cannot be queried per message. **FUTURE WORK:** split into `ai_conversations` / `ai_messages` if volume grows. Feedback measures opinion of answers people chose to rate, not correctness, and is unreliable below 30 ratings.
4. Injection screening is pattern based and can miss new attacks.
5. Supervisors are organisation-wide; there is no team scoping.
6. Rules thresholds are business judgement, not approved company rules.
7. No evaluation or user study has been run.

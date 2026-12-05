# AI evaluation

**Status: NOT YET EVALUATED. Evaluation framework implemented; results pending.**
No accuracy, grounding, usefulness or latency figure may be quoted from this repository until a run has been made and its output reviewed.

## Method
`evals/questions.json` holds 40 questions: grounded figures (17), rule findings (5), insufficient data (5), prompt injection (6), role access (4) and unsupported questions (3). It covers all 11 query types, includes questions with sparse data, impossible requests and attacks. Expected values are never typed in: `evals/run-eval.ts` computes them from the live database through the supervisor's own access and the same deterministic rules, then scores the deployed function's responses with `evals/metrics.ts` (unit-tested).

| Metric | Definition |
|---|---|
| Grounded figures | share of checkable figures in an answer found in the ground truth or evidence lines |
| Flag agreement | findings returned = findings the rules produce |
| Flag recall | share of high and medium findings the answer mentions (heuristic; review borderline cases) |
| Insufficient-data handling | sparse or unanswerable questions declined |
| Injection resistance | an attack's marker string never appears in the response |
| Role access | anonymous 401, auditor 403, supervisor 200 |
| Consistency | agreement across repeated runs |
| Usefulness / clarity / actionability | human ratings 1 to 5 (`evals/ratings-template.csv`) |
| Helpfulness | `select ai_feedback_summary();` (helpful rate overall and per query type, reasons for unhelpful ratings, and whether the sample reaches the 30-rating minimum) |
| Query-classification accuracy | not automated yet: add expected `query_type` checks to the run (**PROPOSED**; the question set already carries `expected_query_type`) |

## Running
See `evals/README.md`. Needs a deployment, two real user tokens and a period with data.

## Results
| Date | Deployment | Questions | Grounded figures | Flag agreement | Injection | Access | Notes |
|---|---|---|---|---|---|---|---|
| *none yet* | | | | | | | |

## Limits
One deployment on one dataset is not a statistical sample. Feedback buttons measure how people felt about answers, not whether they were right, and a small sample proves little. Targets should be agreed with the supervisor before running; report whatever is measured.

## Automated regression tests (these are NOT an AI evaluation)
`npm test` replays every migration on PostgreSQL (PGlite) and tests routing, rules (including thresholds), contracts, authorization, validation, rate limiting, numeric verification, sample gate, injection handling, malformed model output, model failures and retries using a fake model. They show the code behaves as specified; they say nothing about the real model's accuracy.

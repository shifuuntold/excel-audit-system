-- AI feedback: one row per rated answer, so feedback can be analysed
-- =====================================================================
-- Until now a thumbs-up/down lived only inside the conversation's JSON array
-- (ai_conversations.messages), where it cannot be counted, filtered by
-- question type, or kept when a conversation is cleared. The JSON column
-- still drives the screen; this table is the analysable record.
--
-- PRIVACY: it stores NO question text and NO answer text. Only who rated,
-- which kind of answer, how it was verified, and an optional reason.
-- The optional free-text comment is capped at 500 characters and the app
-- does not currently collect it.
--
-- HONESTY: only answers a user chose to rate are counted, so this measures
-- user opinion of rated answers, not correctness, and a small sample says
-- little. ai_feedback_summary() reports whether the sample is large enough
-- (30 is a judgement threshold, not a statistical result).
-- =====================================================================

create table if not exists ai_feedback (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references profiles(id) on delete cascade,
    -- stable per-message key created by the app (the screen's own message ids
    -- restart when a conversation is cleared, so they cannot be used here)
    message_key text not null check (length(message_key) between 8 and 64),
    mode text not null default 'query' check (mode in ('query', 'weekly_brief')),
    query_type text,
    feedback text not null check (feedback in ('helpful', 'unhelpful')),
    reason text check (reason in ('wrong_numbers', 'missing_information', 'unclear', 'not_actionable', 'other')),
    comment text check (length(comment) <= 500),
    verification_status text,
    data_confidence text check (data_confidence in ('High', 'Medium', 'Low')),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (user_id, message_key),
    -- a reason only makes sense for an unhelpful rating
    check (reason is null or feedback = 'unhelpful')
);

-- Serves the summary: filter by time, group by query type.
create index if not exists ai_feedback_type_time_idx on ai_feedback (query_type, created_at desc);

create or replace function ai_feedback_touch() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists ai_feedback_touch_trg on ai_feedback;
create trigger ai_feedback_touch_trg
    before update on ai_feedback
    for each row execute function ai_feedback_touch();

alter table ai_feedback enable row level security;

-- Users read their own rows; supervisors and admins read everyone's (to analyse quality).
drop policy if exists "Read own or, as supervisor/admin, all AI feedback" on ai_feedback;
create policy "Read own or, as supervisor/admin, all AI feedback"
    on ai_feedback for select
    using (
        user_id = auth.uid()
        or exists (select 1 from profiles p where p.id = auth.uid() and p.role in ('supervisor', 'admin'))
    );

drop policy if exists "Users rate as themselves" on ai_feedback;
create policy "Users rate as themselves"
    on ai_feedback for insert
    with check (user_id = auth.uid());

drop policy if exists "Users change their own rating" on ai_feedback;
create policy "Users change their own rating"
    on ai_feedback for update
    using (user_id = auth.uid())
    with check (user_id = auth.uid());

drop policy if exists "Users withdraw their own rating" on ai_feedback;
create policy "Users withdraw their own rating"
    on ai_feedback for delete
    using (user_id = auth.uid());

-- Summary for the period. Runs with the caller's rights, so row-level
-- security decides what is counted: supervisors and admins see everyone's
-- feedback, anyone else sees only their own.
create or replace function ai_feedback_summary(
    p_start_date date default null,
    p_end_date date default null
) returns jsonb
language sql
stable
set timezone = 'Africa/Nairobi'
as $$
  with f as (
    select * from ai_feedback
    where (p_start_date is null or created_at >= p_start_date::timestamptz)
      and (p_end_date is null or created_at < (p_end_date + 1)::timestamptz)
  ),
  totals as (
    select count(*) as n,
           count(*) filter (where feedback = 'helpful') as helpful,
           count(*) filter (where feedback = 'unhelpful') as unhelpful
    from f
  ),
  by_type as (
    select coalesce(query_type, 'unknown') as query_type,
           count(*) as n,
           count(*) filter (where feedback = 'helpful') as helpful,
           count(*) filter (where feedback = 'unhelpful') as unhelpful
    from f group by 1
  ),
  reasons as (
    select reason, count(*) as n from f where feedback = 'unhelpful' and reason is not null group by reason
  )
  select jsonb_build_object(
    'total', (select n from totals),
    'helpful', (select helpful from totals),
    'unhelpful', (select unhelpful from totals),
    'helpful_rate_pct', (select case when n > 0 then round(100.0 * helpful / n, 1) end from totals),
    'min_sample', 30,
    'sample_sufficient', (select n >= 30 from totals),
    'by_query_type', coalesce((
      select jsonb_agg(jsonb_build_object(
        'query_type', query_type, 'total', n, 'helpful', helpful, 'unhelpful', unhelpful,
        'helpful_rate_pct', round(100.0 * helpful / n, 1), 'sample_sufficient', n >= 30
      ) order by n desc, query_type) from by_type
    ), '[]'::jsonb),
    'unhelpful_reasons', coalesce((
      select jsonb_agg(jsonb_build_object('reason', reason, 'count', n) order by n desc, reason) from reasons
    ), '[]'::jsonb),
    'note', 'Counts only answers users chose to rate. It measures opinion, not correctness, and is unreliable below the minimum sample.'
  )
$$;

grant execute on function ai_feedback_summary(date, date) to authenticated, service_role;

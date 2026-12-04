-- Per-user rate limiting for the AI endpoint
-- =====================================================================
-- Each accepted AI request writes one row; a request is refused when the
-- user already has `p_limit` accepted requests of the same mode inside the
-- window. Refused requests are NOT logged, so hammering the endpoint cannot
-- extend a user's own lockout. The Edge Function calls this with the
-- service-role key AFTER it has authenticated the caller; it is not
-- callable by signed-in users, so one user cannot spend another's quota.
-- The limits themselves live in the Edge Function (rateLimit.ts) and are
-- documented in docs/AI_ARCHITECTURE.md.
-- =====================================================================

create table if not exists ai_usage_log (
    id bigint generated always as identity primary key,
    user_id uuid not null references profiles(id) on delete cascade,
    mode text not null check (mode in ('query', 'weekly_brief', 'full_report')),
    created_at timestamptz not null default now()
);

-- Serves the only query this table gets: recent rows for one user + mode.
create index if not exists ai_usage_log_user_mode_time_idx
    on ai_usage_log (user_id, mode, created_at desc);

-- RLS on with no policies: only the service role (which bypasses RLS) can read or write.
alter table ai_usage_log enable row level security;

create or replace function ai_rate_limit_check(
    p_user uuid,
    p_mode text,
    p_limit integer,
    p_window_seconds integer
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
  v_oldest timestamptz;
begin
  if p_limit < 1 or p_window_seconds < 1 then
    raise exception 'limit and window must be positive';
  end if;

  -- one request at a time per user and mode, so two simultaneous requests
  -- cannot both slip under the limit
  perform pg_advisory_xact_lock(hashtextextended(p_user::text || ':' || p_mode, 0));

  select count(*), min(created_at) into v_count, v_oldest
  from ai_usage_log
  where user_id = p_user and mode = p_mode
    and created_at > now() - make_interval(secs => p_window_seconds);

  if v_count >= p_limit then
    return jsonb_build_object(
      'allowed', false, 'limit', p_limit, 'used', v_count,
      'retry_after_seconds',
      greatest(1, ceil(extract(epoch from (v_oldest + make_interval(secs => p_window_seconds) - now())))::integer)
    );
  end if;

  insert into ai_usage_log (user_id, mode) values (p_user, p_mode);
  return jsonb_build_object('allowed', true, 'limit', p_limit, 'used', v_count + 1, 'retry_after_seconds', 0);
end
$$;

revoke execute on function ai_rate_limit_check(uuid, text, integer, integer) from public, authenticated;
grant execute on function ai_rate_limit_check(uuid, text, integer, integer) to service_role;

-- Housekeeping: keep the log small. Run occasionally (or schedule with pg_cron).
create or replace function ai_usage_prune(p_retain_days integer default 30)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare v_deleted integer;
begin
  delete from ai_usage_log where created_at < now() - make_interval(days => p_retain_days);
  get diagnostics v_deleted = row_count;
  return v_deleted;
end
$$;

revoke execute on function ai_usage_prune(integer) from public, authenticated;
grant execute on function ai_usage_prune(integer) to service_role;

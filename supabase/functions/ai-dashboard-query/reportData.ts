// Server-side data access for the AI report.
// =====================================================================
// The browser sends filters only. Here the server decides WHICH audits the
// caller may see, fetches them, and (with the shared report-metrics module)
// computes the figures the AI writes from. This runs with the service-role
// key, which bypasses row-level security, so the scoping below IS the
// access control for reports and is tested.
// =====================================================================

import type { Role } from "./auth.ts";
import { REPORT_AUDIT_LIMIT, endOfDayEat, startOfDayEat } from "../_shared/reportMetrics.ts";
import type { AuditRow } from "../_shared/reportMetrics.ts";

export interface ReportFilters {
  role: Role;
  userId: string;
  startDate: string | null;
  endDate: string | null;
  areaId?: string;
}

export interface ReportSource {
  audits: AuditRow[];
  /** Number of audits matching the filters (may exceed audits.length). */
  matching: number;
  areas: Array<{ id: unknown; name: string }>;
  areaMap: Record<string, string>;
}

/** Auditors see only their own audits; supervisors and admins see all (same rule as the app). */
export function reportScopeUserId(role: Role, userId: string): string | null {
  return role === "auditor" ? userId : null;
}

// deno-lint-ignore no-explicit-any
export async function fetchReportAudits(supabase: any, f: ReportFilters, onWarn?: (m: string, d?: unknown) => void): Promise<ReportSource> {
  let query = supabase
    .from("audit_submissions")
    .select("id, outlet, products, market, created_at", { count: "exact" })
    .order("created_at", { ascending: false })
    .limit(REPORT_AUDIT_LIMIT);

  const scoped = reportScopeUserId(f.role, f.userId);
  if (scoped) query = query.eq("user_id", scoped);
  if (f.startDate) query = query.gte("created_at", startOfDayEat(f.startDate));
  if (f.endDate) query = query.lte("created_at", endOfDayEat(f.endDate));
  if (f.areaId) query = query.eq("outlet->>area_id", f.areaId);

  const { data, error, count } = await query;
  if (error) throw new Error(`Database function audit_submissions failed: ${error.message ?? String(error)}`);
  const audits: AuditRow[] = data ?? [];

  // Area names are only used for the report heading; a failure here is not fatal.
  let areas: ReportSource["areas"] = [];
  const areasRes = await supabase.from("areas").select("id, name");
  if (areasRes.error) onWarn?.("areas unavailable for the report heading", String(areasRes.error.message ?? areasRes.error));
  else areas = areasRes.data ?? [];

  return {
    audits,
    matching: typeof count === "number" ? count : audits.length,
    areas,
    areaMap: Object.fromEntries(areas.map((a) => [String(a.id), a.name])),
  };
}

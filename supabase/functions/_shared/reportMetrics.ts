// Report metrics: ONE implementation for the browser and the AI Edge Function.
// =====================================================================
// The AI report used to narrate figures the browser sent in the request, so
// the server could not vouch for them. Now the server fetches the audits
// itself (scoped to the caller's role) and computes these metrics with the
// same functions the on-screen report uses, so the two cannot disagree
// because of two copies of the formula.
//
// No browser APIs, no UI libraries, no Deno APIs: pure functions only.
// =====================================================================

import { ALL_PRODUCT_GROUPS, auditHasProductGroup } from "./productSummary.js";
import { flattenCompetitors } from "./competitors.js";
import { flattenDistributors } from "./distributors.js";

// deno-lint-ignore no-explicit-any
export type Json = Record<string, any>;
export interface AuditRow { outlet?: Json | null; products?: Json | null; market?: Json | null }

/** Report windows are calendar days in East Africa Time (Kenya has no daylight saving). */
export const EAT_OFFSET = "+03:00";
export const startOfDayEat = (date: string) => `${date}T00:00:00${EAT_OFFSET}`;
export const endOfDayEat = (date: string) => `${date}T23:59:59.999${EAT_OFFSET}`;

/** The report is built from the newest N audits matching the filters. */
export const REPORT_AUDIT_LIMIT = 1000;
export const REPORT_FEEDBACK_LIMIT = 30;

// 6-tier penetration scale
export function penetrationLabel(pct: number): string {
  if (pct === 0) return "No penetration";
  if (pct < 10) return "Very poor penetration";
  if (pct < 25) return "Poor penetration";
  if (pct < 50) return "Moderate penetration";
  if (pct < 75) return "Good penetration";
  return "Strong penetration";
}

const normalizeName = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();
const toTitleCase = (name: string) => name.replace(/\b\w/g, (c) => c.toUpperCase());

/** Counts names case-insensitively; returns [[Display Name, count], ...] most frequent first. */
export function tally(values: string[]): Array<[string, number]> {
  const counts: Record<string, number> = {};
  const displayNames: Record<string, string> = {};
  for (const raw of values) {
    const key = normalizeName(raw);
    if (!key) continue;
    counts[key] = (counts[key] || 0) + 1;
    if (!displayNames[key]) displayNames[key] = toTitleCase(key);
  }
  return Object.entries(counts).map(([key, count]) => [displayNames[key], count] as [string, number]).sort((a, b) => b[1] - a[1]);
}

export function resolveAreaName(outlet: Json | null | undefined, areaMap?: Record<string, string> | null): string {
  if (!outlet) return "-";
  // Prefer the name snapshot stored on the audit (survives area renames), then the areas table.
  return outlet.area_name || areaMap?.[outlet.area_id] || outlet.area_id || "-";
}

export function deriveAreaLabel(opts: { areaId?: string | null; areas?: Array<{ id: unknown; name: string }>; audits: AuditRow[]; areaMap?: Record<string, string> | null }): string {
  const { areaId, areas = [], audits, areaMap } = opts;
  if (areaId) {
    const match = areas.find((a) => String(a.id) === String(areaId));
    return match?.name || "Selected Area";
  }
  const distinct = [...new Set(audits.map((a) => resolveAreaName(a.outlet, areaMap)))];
  if (distinct.length === 0) return "All Areas";
  if (distinct.length <= 3) return distinct.join(" & ");
  return `${distinct.length} Areas`;
}

export function computeProductPenetration(audits: AuditRow[]) {
  const total = audits.length;
  return ALL_PRODUCT_GROUPS.map((group: { key: string; label: string }) => {
    const count = audits.filter((a) => auditHasProductGroup(a.products, group.key)).length;
    const pct = total ? Math.round((count / total) * 1000) / 10 : 0;
    return { key: group.key, label: group.label, count, missing: total - count, pct, tier: penetrationLabel(pct) };
  }).sort((a, b) => b.pct - a.pct);
}

/** [[categoryKey, [[brand, count], ...]], ...] sorted by category key. */
export function competitorTallyByCategory(audits: AuditRow[]): Array<[string, Array<[string, number]>]> {
  const byCategory: Record<string, string[]> = {};
  for (const { category, name } of audits.flatMap((a) => flattenCompetitors(a.market))) {
    const key = category || "general";
    (byCategory[key] ||= []).push(name);
  }
  return Object.entries(byCategory).map(([key, names]) => [key, tally(names)] as [string, Array<[string, number]>]).sort((a, b) => a[0].localeCompare(b[0]));
}

export function topCompetitorCategories(tallyByCategory: Array<[string, Array<[string, number]>]>, n = 3): string[] {
  return [...tallyByCategory]
    .filter(([key]) => key !== "other")
    .sort((a, b) => b[1].reduce((s, [, c]) => s + c, 0) - a[1].reduce((s, [, c]) => s + c, 0))
    .slice(0, n)
    .map(([key]) => key);
}

export const countDistributors = (audits: AuditRow[]) => tally(audits.flatMap((a) => flattenDistributors(a.market))).length;

/** The exact input the AI report writer receives. Computed on the server, never taken from the client. */
export function buildAiReportMetrics(audits: AuditRow[], areaLabel: string) {
  return {
    areaLabel,
    totalOutlets: audits.length,
    productPenetration: computeProductPenetration(audits).map((p) => ({ label: p.label, count: p.count, pct: p.pct, tier: p.tier })),
    topCompetitorCategories: topCompetitorCategories(competitorTallyByCategory(audits)),
    distributorCount: countDistributors(audits),
    promotionYes: audits.filter((a) => a.market?.promotion === "Yes").length,
    promotionNo: audits.filter((a) => a.market?.promotion === "No").length,
    visitedNo: audits.filter((a) => a.market?.visited === "No").length,
    rawFeedback: audits.map((a) => a.market?.feedback).filter(Boolean).slice(0, REPORT_FEEDBACK_LIMIT) as string[],
  };
}

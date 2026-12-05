/**
 * The AI report text is written from figures the SERVER computes. The page
 * shows figures the BROWSER computed from the audits it loaded. If the two
 * differ (new audits arrived, or the page is stale) the AI text would sit
 * next to numbers it does not describe, so the report is refused instead.
 *
 * @param {object} local  buildReportData() output for the loaded audits
 * @param {object} server the `metrics` object returned by the Edge Function
 * @returns {string[]} human-readable differences; empty when they agree
 */
export function compareReportMetrics(local, server) {
    if (!server || typeof server !== "object") return ["the server returned no figures to compare"];
    const diffs = [];
    const check = (label, a, b) => { if (a !== b) diffs.push(`${label}: page ${a}, server ${b}`); };

    check("audits", local.totalOutlets, server.totalOutlets);
    check("promotions recorded", local.promotionYes, server.promotionYes);
    check("promotions not recorded", local.promotionNo, server.promotionNo);
    check("visits not confirmed", local.visitedNo, server.visitedNo);
    check("distributors", local.distributorTally.length, server.distributorCount);

    const serverByLabel = Object.fromEntries((server.productPenetration || []).map((p) => [p.label, p.count]));
    for (const p of local.productPenetration) {
        if (serverByLabel[p.label] !== p.count) diffs.push(`${p.label}: page ${p.count}, server ${serverByLabel[p.label] ?? "missing"}`);
    }
    return diffs;
}

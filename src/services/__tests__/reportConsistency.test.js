import { describe, it, expect } from "vitest";
import { compareReportMetrics } from "../reportConsistency";
import { buildReportData } from "../reportService";
import { buildAiReportMetrics } from "../../../supabase/functions/_shared/reportMetrics.ts";

const audits = [
    { outlet: { area_name: "Kangemi" }, products: { dtt: { a: true }, champ: { b: true } }, market: { promotion: "Yes", visited: "Yes", feedback: "Needs stock", competitors: { water: ["Dasani", "dasani"], rtd: ["Afia"] }, distributors: ["Acme", "Beta"] } },
    { outlet: { area_name: "Kangemi" }, products: { dtt: { a: true } }, market: { promotion: "No", visited: "No", competitors: { water: ["Aquatick"] }, distributors: ["acme"] } },
    { outlet: { area_name: "Kibera" }, products: {}, market: { promotion: "No", visited: "Yes", competitor: "Brand X, Brand Y" } },
    { outlet: { area_name: "Kibera" }, products: { rtd: { c: true } }, market: { promotion: "Yes" } },
];

describe("the server's metrics are the same figures the page shows", () => {
    const local = buildReportData(audits, {});
    const server = buildAiReportMetrics(audits, "x");

    it("agree on every compared figure (one shared formula)", () => {
        expect(compareReportMetrics(local, server)).toEqual([]);
    });
    it("agree on penetration percentages and tiers, not just counts", () => {
        for (const p of server.productPenetration) {
            const l = local.productPenetration.find((x) => x.label === p.label);
            expect({ pct: l.pct, tier: l.tier }).toEqual({ pct: p.pct, tier: p.tier });
        }
    });
    it("agree on the top competitor categories the UI used to compute inline", () => {
        const inline = [...local.competitorTallyByCategory]
            .filter(([k]) => k !== "other")
            .sort((a, b) => b[1].reduce((s, [, c]) => s + c, 0) - a[1].reduce((s, [, c]) => s + c, 0))
            .slice(0, 3).map(([k]) => k);
        expect(server.topCompetitorCategories).toEqual(inline);
    });
    it("agree on feedback", () => expect(server.rawFeedback).toEqual(local.feedback.slice(0, 30)));
    it("a mismatch is reported in plain words", () => {
        const stale = { ...server, totalOutlets: 7, promotionYes: 0 };
        const d = compareReportMetrics(local, stale);
        expect(d).toContain("audits: page 4, server 7");
        expect(d.some((x) => x.startsWith("promotions recorded"))).toBe(true);
    });
    it("a missing product on the server side is reported", () => {
        const d = compareReportMetrics(local, { ...server, productPenetration: [] });
        expect(d.length).toBeGreaterThan(0);
        expect(compareReportMetrics(local, null)).toHaveLength(1);
    });
});

import { describe, expect, expectTypeOf, it } from "vitest";
import { Lenz, type FactFindingDetail, type Finding } from "../src/index.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "x-lenz-api-version": "2026-10-11" },
  });
}

function factFinding(fact: Record<string, unknown>): Record<string, unknown> {
  return {
    index: 0,
    verifier: "fact",
    status: "completed",
    is_issue: false,
    statement: "The EU AI Act entered into force on 1 August 2024.",
    positions: [],
    verdict: "Accurate",
    confidence: "high",
    rationale: "Regulation (EU) 2024/1689 entered into force on 1 August 2024.",
    suggestion: null,
    fact,
    citation: null,
    failure: null,
  };
}

function checkBody(finding: Record<string, unknown>): Record<string, unknown> {
  return {
    check_id: "chk_src",
    verifier: "fact",
    status: "completed",
    outcome: "clean",
    created_at: "2026-12-08T06:00:00Z",
    completed_at: "2026-12-08T06:00:20Z",
    language: "en",
    poll_after_seconds: null,
    credits: { charged: 1 },
    findings: [finding],
    failure: null,
  };
}

function reviewBody(finding: Record<string, unknown>): Record<string, unknown> {
  return {
    review_id: "rev_src",
    view: "full",
    status: "completed",
    outcome: "clean",
    created_at: "2026-12-08T06:00:00Z",
    completed_at: "2026-12-08T06:02:00Z",
    language: "en",
    credits: { charged: 1 },
    poll_after_seconds: null,
    findings: [finding],
    unchecked: [],
    failure: null,
  };
}

function clientReturning(body: unknown, legacyAliases = true): Lenz {
  return new Lenz({
    apiKey: "lenz_test",
    legacyAliases,
    fetch: async () => jsonResponse(body),
  });
}

describe("Finding.fact.sources_researched", () => {
  it("is typed as an optional, nullable number on FactFindingDetail", () => {
    expectTypeOf<FactFindingDetail["sources_researched"]>().toEqualTypeOf<
      number | null | undefined
    >();

    const withCount: FactFindingDetail = {
      sources: [],
      sources_researched: 24,
      url: "https://lenz.io/workbench/abc",
    };
    const withNull: FactFindingDetail = {
      sources: [],
      sources_researched: null,
      url: null,
    };
    const omitted: FactFindingDetail = {
      sources: [],
      url: null,
    };

    expect(withCount.sources_researched).toBe(24);
    expect(withNull.sources_researched).toBeNull();
    expect(omitted.sources_researched).toBeUndefined();

    const invalidType: FactFindingDetail = {
      sources: [],
      // @ts-expect-error sources_researched must be number | null | undefined, not string
      sources_researched: "24",
      url: null,
    };
    expect(invalidType.sources_researched).toBe("24");
  });

  it("passes a numeric count (including 0) through on getCheck", async () => {
    for (const legacyAliases of [true, false]) {
      const client24 = clientReturning(
        checkBody(
          factFinding({
            sources: [],
            sources_researched: 24,
            url: "https://lenz.io/workbench/abc",
          }),
        ),
        legacyAliases,
      );
      const res24 = await client24.getCheck("chk_src");
      const finding24: Finding | undefined = res24.findings[0];
      expect(finding24?.fact?.sources_researched).toBe(24);

      const clientZero = clientReturning(
        checkBody(factFinding({ sources: [], sources_researched: 0, url: null })),
        legacyAliases,
      );
      const resZero = await clientZero.getCheck("chk_src");
      expect(resZero.findings[0]?.fact?.sources_researched).toBe(0);
    }
  });

  it("keeps explicit null and leaves absent field undefined on getCheck", async () => {
    for (const legacyAliases of [true, false]) {
      const clientNull = clientReturning(
        checkBody(factFinding({ sources: [], sources_researched: null, url: null })),
        legacyAliases,
      );
      const resNull = await clientNull.getCheck("chk_src");
      expect(resNull.findings[0]?.fact).not.toBeNull();
      expect(resNull.findings[0]?.fact?.sources_researched).toBeNull();

      const clientOmitted = clientReturning(
        checkBody(factFinding({ sources: [], url: null })),
        legacyAliases,
      );
      const resOmitted = await clientOmitted.getCheck("chk_src");
      expect(resOmitted.findings[0]?.fact).not.toBeNull();
      expect(resOmitted.findings[0]?.fact?.sources_researched).toBeUndefined();
      expect("sources_researched" in (resOmitted.findings[0]?.fact ?? {})).toBe(false);
    }
  });

  it("passes sources_researched (count, null, omitted) through on getReview", async () => {
    for (const legacyAliases of [true, false]) {
      const revCount = await clientReturning(
        reviewBody(factFinding({ sources: [], sources_researched: 24, url: null })),
        legacyAliases,
      ).getReview("rev_src");
      expect(revCount.findings[0]?.fact?.sources_researched).toBe(24);

      const revNull = await clientReturning(
        reviewBody(factFinding({ sources: [], sources_researched: null, url: null })),
        legacyAliases,
      ).getReview("rev_src");
      expect(revNull.findings[0]?.fact?.sources_researched).toBeNull();

      const revOmitted = await clientReturning(
        reviewBody(factFinding({ sources: [], url: null })),
        legacyAliases,
      ).getReview("rev_src");
      expect(revOmitted.findings[0]?.fact?.sources_researched).toBeUndefined();
      expect("sources_researched" in (revOmitted.findings[0]?.fact ?? {})).toBe(false);

      const revIssues = await clientReturning(
        {
          ...reviewBody(factFinding({ sources: [], sources_researched: 24, url: null })),
          view: "issues",
        },
        legacyAliases,
      ).getReview("rev_src", { view: "issues" });
      expect(revIssues.findings[0]?.fact?.sources_researched).toBe(24);

      const revFailed = await clientReturning(
        reviewBody({
          ...factFinding({}),
          status: "failed",
          verdict: null,
          confidence: null,
          rationale: null,
          fact: null,
          failure: { code: "timeout", message: "Timed out", retryable: true },
        }),
        legacyAliases,
      ).getReview("rev_src");
      expect(revFailed.findings[0]?.fact).toBeNull();
    }
  });
});

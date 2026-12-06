import { describe, expect, expectTypeOf, it } from "vitest";
import { Lenz, type Coverage, type FactFindingDetail, type Finding } from "../src/index.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "x-lenz-api-version": "2026-10-11" },
  });
}

const COVERED: Coverage = {
  status: "covered",
  reasons: [],
  certificate_id: "cert_123",
  certificate_url: "https://lenz.io/certificates/cert_123",
  as_of: "2026-12-05T10:00:00Z",
  currency: "EUR",
  cap: 10000,
  aggregate: 500000,
  terms_version: "2026-11",
};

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
    check_id: "chk_cov",
    verifier: "fact",
    status: "completed",
    outcome: "no_issues",
    created_at: "2026-12-05T10:00:00Z",
    completed_at: "2026-12-05T10:00:20Z",
    language: "en",
    poll_after_seconds: null,
    credits: { charged: 1 },
    findings: [finding],
    failure: null,
  };
}

function clientReturning(body: unknown): Lenz {
  return new Lenz({ apiKey: "lenz_test", fetch: async () => jsonResponse(body) });
}

describe("Finding.fact.coverage", () => {
  it("is typed as an optional, nullable Coverage block", () => {
    expectTypeOf<FactFindingDetail["coverage"]>().toEqualTypeOf<Coverage | null | undefined>();
  });

  it("passes a covered block through on getCheck", async () => {
    const client = clientReturning(
      checkBody(
        factFinding({ sources: [], url: "https://lenz.io/workbench/abc", coverage: COVERED }),
      ),
    );
    const res = await client.getCheck("chk_cov");
    const finding: Finding | undefined = res.findings[0];
    expect(finding?.fact?.coverage).toEqual(COVERED);
    expect(finding?.fact?.coverage?.status).toBe("covered");
    expect(finding?.fact?.coverage?.certificate_id).toBe("cert_123");
  });

  it("passes an uncovered block with reasons through on getCheck", async () => {
    const uncovered: Coverage = {
      status: "uncovered",
      reasons: ["plan"],
      certificate_id: null,
      certificate_url: null,
      as_of: null,
      currency: "EUR",
      cap: 10000,
      aggregate: 500000,
      terms_version: "2026-11",
    };
    const client = clientReturning(
      checkBody(factFinding({ sources: [], url: null, coverage: uncovered })),
    );
    const res = await client.getCheck("chk_cov");
    expect(res.findings[0]?.fact?.coverage?.status).toBe("uncovered");
    expect(res.findings[0]?.fact?.coverage?.reasons).toEqual(["plan"]);
  });

  it("keeps an explicit null (non-owner or failed finding)", async () => {
    const client = clientReturning(
      checkBody(factFinding({ sources: [], url: null, coverage: null })),
    );
    const res = await client.getCheck("chk_cov");
    expect(res.findings[0]?.fact).not.toBeNull();
    expect(res.findings[0]?.fact?.coverage).toBeNull();
  });

  it("leaves coverage absent when an older server omits it", async () => {
    const client = clientReturning(checkBody(factFinding({ sources: [], url: null })));
    const res = await client.getCheck("chk_cov");
    expect(res.findings[0]?.fact).not.toBeNull();
    expect(res.findings[0]?.fact?.coverage).toBeUndefined();
    expect(res.findings[0]?.fact?.coverage ?? null).toBeNull();
  });

  it("passes coverage through on review findings", async () => {
    const client = clientReturning({
      review_id: "rev_cov",
      view: "full",
      status: "completed",
      outcome: "no_issues",
      created_at: "2026-12-05T10:00:00Z",
      completed_at: "2026-12-05T10:02:00Z",
      language: "en",
      credits: { charged: 1 },
      poll_after_seconds: null,
      findings: [factFinding({ sources: [], url: null, coverage: COVERED })],
      unchecked: [],
      failure: null,
    });
    const rev = await client.getReview("rev_cov");
    expect(rev.findings[0]?.fact?.coverage?.status).toBe("covered");
    expect(rev.findings[0]?.fact?.coverage?.cap).toBe(10000);
  });
});

describe("usage() with 1-action-1-check canonical 2026-10-11 payload", () => {
  const usage20261011 = {
    plan: "pro",
    plan_label: "Pro",
    credits: {
      total: 1200,
      used: 15,
      remaining: 1185,
      extra: 120,
      resets_at: "2027-01-01T00:00:00+00:00",
    },
    costs: {
      verify: 1,
      assess: 1,
      citation: 1,
      extract: 1,
    },
    extract: {
      calls_today: 4,
      daily_limit: 1000,
      unlimited: false,
    },
    has_webhook_secret: true,
  };

  it("projects 1-check capabilities 1-to-1 and fills empty cost_options under legacyAliases: true", async () => {
    const client = clientReturning(usage20261011);
    const u = await client.usage();
    expect(u.credits.remaining).toBe(1185);
    expect(u.costs["verify"]).toBe(1);
    expect(u.costs["extract"]).toBe(1);
    expect(u.cost_options).toEqual({});
    expect(u.verify.remaining).toBe(1185);
    expect(u.verify.bonus).toBe(120);
    expect(u.assess.remaining).toBe(1185);
    expect((u as unknown as Record<string, unknown>)["ask"]).toBeUndefined();
  });

  it("returns exact canonical wire body without cost_options under legacyAliases: false", async () => {
    const client = new Lenz({
      apiKey: "lenz_test",
      legacyAliases: false,
      fetch: async () => jsonResponse(usage20261011),
    });
    const u = await client.usage();
    expect(u.credits.remaining).toBe(1185);
    expect(u.costs).toEqual({ verify: 1, assess: 1, citation: 1, extract: 1 });
    expect((u as unknown as Record<string, unknown>)["cost_options"]).toBeUndefined();
    expect((u as unknown as Record<string, unknown>)["verify"]).toBeUndefined();
  });
});

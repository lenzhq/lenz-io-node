import { createHmac } from "node:crypto";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  CheckFailedError,
  CheckTimeoutError,
  Lenz,
  LenzAbortError,
  LenzValidationError,
  LenzWebhooks,
  isEvent,
  isFlagged,
  type Check,
  type CheckItemInput,
  type CheckResult,
  type Finding,
  type FindingTriage,
  type ReviewFull,
  type ReviewIssues,
  type RunProgress,
  type RunResult,
  type RunWarning,
  type Stats,
  type TriageCounts,
  type UncheckedItem,
} from "../src/index.js";
import { withCheckDefaults, withReviewDefaults } from "../src/reviewDefaults.js";

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "x-lenz-api-version": "2026-10-11",
      ...headers,
    },
  });
}

function signWebhook(body: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

const SAMPLE_FACT_FINDING: Finding = {
  index: 0,
  verifier: "fact",
  status: "completed",
  is_issue: true,
  statement: "The EU AI Act entered into force in March 2024.",
  positions: [{ start: 0, end: 47, text: "The EU AI Act entered into force in March 2024." }],
  verdict: "Inaccurate",
  confidence: "high",
  rationale: "Regulation (EU) 2024/1689 entered into force on 1 August 2024.",
  suggestion: {
    rewrite: "The EU AI Act entered into force on 1 August 2024.",
    edits: [{ start: 36, end: 46, text: "March 2024", replacement: "1 August 2024" }],
  },
  fact: {
    url: "https://lenz.io/c/ver_123",
    sources: [
      {
        title: "Regulation (EU) 2024/1689",
        url: "https://eur-lex.europa.eu/eli/reg/2024/1689/oj",
        source_name: "EUR-Lex",
      },
    ],
  },
  citation: null,
  failure: null,
};

const SAMPLE_CITATION_FINDING: Finding = {
  index: 1,
  verifier: "citation",
  status: "completed",
  is_issue: false,
  statement: "Telehealth follow-up reduced readmissions by 14%.",
  positions: [{ start: 48, end: 97, text: "Telehealth follow-up reduced readmissions by 14%." }],
  verdict: "Supported",
  confidence: null,
  rationale: "The source reports a 14% relative reduction in 30-day readmissions.",
  suggestion: null,
  fact: null,
  citation: {
    cited: {
      reference: "Smith et al. (2023)",
      url: "https://example.org/study",
      doi: "10.1000/xyz123",
      quotes: [],
    },
    source: {
      url: "https://example.org/study",
      title: "Outcomes of Telehealth Follow-Up",
      published_date: "2023-05-12",
      language: "en",
      version: "published",
      read: "full",
    },
    reason: null,
    snippet: "30-day readmissions fell by 14% (95% CI, 9–18%).",
    missing_quote: null,
    registry: {
      registered: {
        title: "Outcomes of Telehealth Follow-Up",
        authors: ["Smith"],
        year: 2023,
        journal: "NEJM",
      },
      differences: [],
    },
    hint: null,
  },
  failure: null,
};

describe("extract.statements", () => {
  it("parses statements with positions and populates legacy claims when only statements are sent", async () => {
    const client = new Lenz({
      apiKey: "lenz_test",
      fetch: async () =>
        jsonResponse({
          status: "ready",
          statements: [
            {
              statement: "Acme Corp announced Q3 earnings of $12M.",
              positions: [{ start: 0, end: 40, text: "Acme Corp announced Q3 earnings of $12M." }],
            },
            {
              statement: "Revenue grew 18% year over year.",
              positions: [{ start: 41, end: 73, text: "Revenue grew 18% year over year." }],
            },
          ],
          presumed_intent: "Verify financial figures",
          original_input:
            "Acme Corp announced Q3 earnings of $12M. Revenue grew 18% year over year.",
          language: "en",
        }),
    });

    const out = await client.extract({
      text: "Acme Corp announced Q3 earnings of $12M. Revenue grew 18% year over year.",
      locate: true,
    });
    expect(out.status).toBe("ready");
    expect(out.statements).toHaveLength(2);
    expect(out.statements?.[0]?.statement).toBe("Acme Corp announced Q3 earnings of $12M.");
    expect(out.statements?.[0]?.positions?.[0]?.start).toBe(0);
    // Legacy compatibility fields populated from statements:
    expect(out.claims).toHaveLength(2);
    expect(out.claims?.[0]?.claim).toBe("Acme Corp announced Q3 earnings of $12M.");
    expect(out.claim).toBe("Acme Corp announced Q3 earnings of $12M.");
    expect(out.identified_claims).toEqual([
      "Acme Corp announced Q3 earnings of $12M.",
      "Revenue grew 18% year over year.",
    ]);
  });
});

describe("review.findings", () => {
  it("preserves and normalizes unified findings on getReview and reviewAndWait", async () => {
    const reviewPayload: ReviewFull = {
      review_id: "rev_1",
      view: "full",
      status: "completed",
      outcome: "issues_found",
      created_at: "2026-10-11T10:00:00Z",
      completed_at: "2026-10-11T10:02:00Z",
      language: "en",
      policy: {
        verdicts: ["False", "Mostly False", "Mixed", "No Public Record"],
        confidence: ["low"],
        max_verifications: 5,
        max_assessments: 30,
        depth: "standard",
        max_citations: 10,
        suggest_edits: true,
      },
      summary: {
        claims_selected: 1,
        claims_found: 1,
        claim_limit: 30,
        claim_limit_exceeded: false,
        claim_limit_reached: false,
        input_truncated: false,
        assessments: { completed: 1, failed: 0 },
        verifications: { planned: 1, completed: 1, failed: 0 },
        issues: 1,
        citations_found: 1,
        citations_selected: 1,
        citation_limit: 10,
        citation_limit_exceeded: false,
        citation_limit_reached: false,
        citation_checks: { checked: 1, unchecked: 0, failed: 0 },
        citation_issues: 0,
        citations_skipped: null,
      },
      credits: { charged: 12 },
      poll_after_seconds: null,
      findings: [SAMPLE_FACT_FINDING, SAMPLE_CITATION_FINDING],
      issues: [],
      failures: [],
      claims: [],
      citations: [],
      citation_issues: [],
      citation_failures: [],
      more_claims: [],
      more_claim_locations: [],
      more_citations: [],
      failure: null,
    };

    const client = new Lenz({
      apiKey: "lenz_test",
      fetch: async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (init?.method === "POST" && path.endsWith("/review")) {
          return jsonResponse({ review_id: "rev_1", status: "queued" }, 202);
        }
        return jsonResponse(reviewPayload);
      },
    });

    const rev = await client.reviewAndWait({ text: "Draft text" });
    expect(rev.findings).toHaveLength(2);
    expect(rev.findings[0]?.verifier).toBe("fact");
    expect(rev.findings[0]?.verdict).toBe("Inaccurate");
    expect(rev.findings[0]?.suggestion?.rewrite).toBe(
      "The EU AI Act entered into force on 1 August 2024.",
    );
    expect(rev.findings[0]?.fact?.url).toBe("https://lenz.io/c/ver_123");
    expect(rev.findings[0]?.fact?.sources).toHaveLength(1);
    expect(rev.findings[1]?.verifier).toBe("citation");
    expect(rev.findings[1]?.verdict).toBe("Supported");
    expect(rev.findings[1]?.citation?.cited.doi).toBe("10.1000/xyz123");
  });
});

describe("client.check, checkAndWait, getCheck, and cancelCheck", () => {
  it("submits synchronous check via client.check() and returns findings", async () => {
    let sentUrl = "";
    let sentBody: Record<string, unknown> | null = null;
    let sentIdemKey = "";

    const syncCheckResponse: CheckResult = {
      check_id: "chk_sync1",
      verifier: "fact",
      status: "completed",
      outcome: "issues_found",
      created_at: "2026-10-11T10:00:00Z",
      completed_at: "2026-10-11T10:00:12Z",
      language: "en",
      poll_after_seconds: null,
      credits: { charged: 1 },
      findings: [SAMPLE_FACT_FINDING],
      failure: null,
    };

    const client = new Lenz({
      apiKey: "lenz_test",
      fetch: async (url, init) => {
        sentUrl = String(url);
        sentBody = JSON.parse(String(init?.body));
        const h = new Headers(init?.headers);
        sentIdemKey = h.get("Idempotency-Key") ?? "";
        return jsonResponse(syncCheckResponse, 200);
      },
    });

    const res = await client.check({
      verifier: "fact",
      suggestRewrite: true,
      context: "EU Regulation 2024/1689",
      excludeSources: ["acme.com"],
      items: [
        "The EU AI Act entered into force in March 2024.",
        {
          statement: "Second statement",
          positions: [{ start: 0, end: 16, text: "Second statement" }],
        },
      ],
    });

    expect(sentUrl).toBe("https://lenz.io/api/v1/check");
    expect(sentIdemKey).toBeTruthy();
    expect(sentBody).toEqual({
      verifier: "fact",
      suggest_edits: true,
      context: "EU Regulation 2024/1689",
      exclude_sources: ["acme.com"],
      items: [
        { statement: "The EU AI Act entered into force in March 2024." },
        { statement: "Second statement" },
      ],
    });
    expect(res.httpStatus).toBe(200);
    expect(res.check_id).toBe("chk_sync1");
    expect(res.status).toBe("completed");
    expect(res.findings).toHaveLength(1);
    expect(res.findings[0]?.verdict).toBe("Inaccurate");
  });

  it("returns immediately in checkAndWait when POST /check completes synchronously with 200", async () => {
    let getCalls = 0;
    const progressSeen: string[] = [];

    const client = new Lenz({
      apiKey: "lenz_test",
      fetch: async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (init?.method === "POST" && path.endsWith("/check")) {
          return jsonResponse({
            check_id: "chk_fast",
            verifier: "math",
            status: "completed",
            outcome: "clean",
            created_at: "2026-10-11T10:00:00Z",
            completed_at: "2026-10-11T10:00:02Z",
            language: "en",
            poll_after_seconds: null,
            credits: { charged: 0 },
            findings: [
              {
                index: 0,
                verifier: "math",
                status: "completed",
                is_issue: false,
                statement: "12 + 8 = 20",
                positions: null,
                verdict: "Accurate",
                confidence: "high",
                rationale: "12 + 8 equals 20.",
                suggestion: null,
                fact: null,
                citation: null,
                failure: null,
              },
            ],
            failure: null,
          });
        }
        getCalls++;
        throw new Error("Unexpected GET poll for synchronous check");
      },
    });

    const result = await client.checkAndWait({
      verifier: "math",
      statements: ["12 + 8 = 20"],
      onProgress: (c) => progressSeen.push(c.status),
    });

    expect(getCalls).toBe(0);
    expect(progressSeen).toEqual(["completed"]);
    expect(result.check_id).toBe("chk_fast");
    expect(result.findings[0]?.verifier).toBe("math");
    expect(result.findings[0]?.verdict).toBe("Accurate");
  });

  it("polls GET /checks/{id} in checkAndWait when POST /check returns 202 queued", async () => {
    let polls = 0;
    const updates: string[] = [];

    const client = new Lenz({
      apiKey: "lenz_test",
      fetch: async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (init?.method === "POST" && path.endsWith("/check")) {
          return jsonResponse(
            {
              check_id: "chk_deep1",
              verifier: "fact",
              status: "queued",
              outcome: null,
              created_at: "2026-10-11T10:00:00Z",
              completed_at: null,
              language: "en",
              poll_after_seconds: 1,
              credits: { charged: 0 },
              findings: [],
              failure: null,
            },
            202,
          );
        }
        if (init?.method === "GET" && path.endsWith("/checks/chk_deep1")) {
          polls++;
          if (polls === 1) {
            return jsonResponse({
              check_id: "chk_deep1",
              verifier: "fact",
              status: "verifying",
              outcome: null,
              created_at: "2026-10-11T10:00:00Z",
              completed_at: null,
              language: "en",
              poll_after_seconds: 1,
              credits: { charged: 0 },
              findings: [],
              failure: null,
            });
          }
          return jsonResponse({
            check_id: "chk_deep1",
            verifier: "fact",
            status: "completed",
            outcome: "issues_found",
            created_at: "2026-10-11T10:00:00Z",
            completed_at: "2026-10-11T10:01:00Z",
            language: "en",
            poll_after_seconds: null,
            credits: { charged: 10 },
            findings: [SAMPLE_FACT_FINDING],
            failure: null,
          });
        }
        throw new Error(`Unexpected call: ${init?.method} ${path}`);
      },
    });

    const result = await client.checkAndWait({
      verifier: "fact",
      items: ["The EU AI Act entered into force in March 2024."],
      onUpdate: (c) => updates.push(c.status),
    });

    expect(polls).toBe(2);
    expect(updates).toEqual(["verifying", "completed"]);
    expect(result.status).toBe("completed");
    expect(result.credits.charged).toBe(10);
    expect(result.findings[0]?.fact?.url).toBe("https://lenz.io/c/ver_123");
  }, 15_000);

  it("supports getCheck and cancelCheck and throws CheckFailedError / CheckTimeoutError", async () => {
    const client = new Lenz({
      apiKey: "lenz_test",
      fetch: async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (init?.method === "GET" && path.endsWith("/checks/chk_get1")) {
          return jsonResponse({
            check_id: "chk_get1",
            verifier: "citation",
            status: "completed",
            outcome: "clean",
            created_at: "2026-10-11T10:00:00Z",
            completed_at: "2026-10-11T10:00:20Z",
            language: "en",
            poll_after_seconds: null,
            credits: { charged: 1 },
            findings: [SAMPLE_CITATION_FINDING],
            failure: null,
          });
        }
        if (init?.method === "POST" && path.endsWith("/checks/chk_get1/cancel")) {
          return jsonResponse({
            check_id: "chk_get1",
            verifier: "citation",
            status: "cancelled",
            outcome: "incomplete",
            created_at: "2026-10-11T10:00:00Z",
            completed_at: "2026-10-11T10:00:05Z",
            language: "en",
            poll_after_seconds: null,
            credits: { charged: 0 },
            findings: [],
            failure: null,
          });
        }
        if (init?.method === "POST" && path.endsWith("/check")) {
          const b = JSON.parse(String(init.body));
          if (b.items?.[0]?.statement === "fail-me") {
            return jsonResponse({
              check_id: "chk_fail",
              verifier: "fact",
              status: "failed",
              outcome: "unchecked",
              created_at: "2026-10-11T10:00:00Z",
              completed_at: "2026-10-11T10:00:01Z",
              language: "en",
              poll_after_seconds: null,
              credits: { charged: 0 },
              findings: [],
              failure: {
                code: "no_checkable_claim",
                detail: "No factual statement found.",
                failure_class: "invalid_input",
                retryable: false,
                hint: "Send a verifiable factual statement.",
                docs_url: "https://lenz.io/docs/errors",
              },
            });
          }
          return jsonResponse({ check_id: "chk_slow", status: "queued" }, 202);
        }
        if (init?.method === "GET" && path.endsWith("/checks/chk_slow")) {
          return jsonResponse({
            check_id: "chk_slow",
            verifier: "fact",
            status: "running",
            outcome: null,
            created_at: "2026-10-11T10:00:00Z",
            completed_at: null,
            language: "en",
            poll_after_seconds: 5,
            credits: { charged: 0 },
            findings: [],
            failure: null,
          });
        }
        throw new Error(`Unexpected: ${init?.method} ${path}`);
      },
    });

    const fetched = await client.getCheck("chk_get1");
    expect(fetched.check_id).toBe("chk_get1");
    expect(fetched.findings).toHaveLength(1);

    const cancelled = await client.cancelCheck("chk_get1");
    expect(cancelled.status).toBe("cancelled");

    await expect(client.checkAndWait({ items: ["fail-me"] })).rejects.toThrow(CheckFailedError);
    await expect(client.checkAndWait({ items: ["slow-me"], timeoutMs: 0 })).rejects.toThrow(
      CheckTimeoutError,
    );
  });

  it("cancels in-flight check on abort when cancelOnAbort: true", async () => {
    let cancelCalled = false;
    const ac = new AbortController();

    const client = new Lenz({
      apiKey: "lenz_test",
      fetch: async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (init?.method === "POST" && path.endsWith("/check")) {
          return jsonResponse({ check_id: "chk_abort1", status: "queued" }, 202);
        }
        if (init?.method === "GET" && path.endsWith("/checks/chk_abort1")) {
          setTimeout(() => ac.abort(), 10);
          return jsonResponse({
            check_id: "chk_abort1",
            verifier: "fact",
            status: "running",
            outcome: null,
            created_at: "2026-10-11T10:00:00Z",
            completed_at: null,
            language: "en",
            poll_after_seconds: 5,
            credits: { charged: 0 },
            findings: [],
            failure: null,
          });
        }
        if (init?.method === "POST" && path.endsWith("/checks/chk_abort1/cancel")) {
          cancelCalled = true;
          return jsonResponse({
            check_id: "chk_abort1",
            verifier: "fact",
            status: "cancelled",
            outcome: "incomplete",
            created_at: "2026-10-11T10:00:00Z",
            completed_at: "2026-10-11T10:00:02Z",
            language: "en",
            poll_after_seconds: null,
            credits: { charged: 0 },
            findings: [],
            failure: null,
          });
        }
        throw new Error(`Unexpected: ${init?.method} ${path}`);
      },
    });

    await expect(
      client.checkAndWait({
        verifier: "fact",
        items: ["Statement"],
        signal: ac.signal,
        cancelOnAbort: true,
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(LenzAbortError);
      expect((err as LenzAbortError).checkId).toBe("chk_abort1");
      return true;
    });
    expect(cancelCalled).toBe(true);
  });

  it("validates check() inputs before sending a request", async () => {
    const client = new Lenz({ apiKey: "lenz_test" });
    await expect(client.check({ items: [] })).rejects.toThrow(LenzValidationError);
    await expect(client.check({ items: ["a"], statements: ["b"] })).rejects.toThrow(
      LenzValidationError,
    );
    await expect(client.check({ items: ["   "] })).rejects.toThrow(LenzValidationError);
    await expect(
      client.check({ reviewId: "rev_1", review_id: "rev_2", items: ["a"] }),
    ).rejects.toMatchObject({
      name: "LenzValidationError",
      code: "conflicting_input",
      param: "reviewId",
    });
    await expect(client.check({ reviewId: "   ", items: ["a"] })).rejects.toMatchObject({
      name: "LenzValidationError",
      code: "invalid_argument",
      param: "reviewId",
    });
    await expect(
      client.check({ reviewId: 123 as unknown as string, items: ["a"] }),
    ).rejects.toMatchObject({
      name: "LenzValidationError",
      code: "invalid_argument",
      param: "reviewId",
    });
    await expect(client.check({ reviewId: "r".repeat(65), items: ["a"] })).rejects.toMatchObject({
      name: "LenzValidationError",
      code: "invalid_argument",
      param: "reviewId",
    });
    for (const badIdx of [-1, 1.5, Number.NaN, "1" as unknown as number]) {
      await expect(
        client.check({
          reviewId: "rev_1",
          items: [{ statement: "a", reviewIndex: badIdx }],
        }),
      ).rejects.toMatchObject({
        name: "LenzValidationError",
        code: "invalid_argument",
        param: "items[0].reviewIndex",
      });
    }
    await expect(
      client.check({
        items: [{ statement: "a", reviewIndex: 0 }],
      }),
    ).rejects.toMatchObject({
      name: "LenzValidationError",
      code: "conflicting_input",
      param: "items[0].reviewIndex",
    });
    await expect(
      client.check({
        reviewId: "rev_1",
        items: [{ statement: "a", reviewIndex: 1, review_index: 2 }],
      }),
    ).rejects.toMatchObject({
      name: "LenzValidationError",
      code: "conflicting_input",
    });
    // Context / sources / positions forbidden when reviewId is set
    await expect(
      client.check({ reviewId: "rev_1", context: "extra", items: ["a"] }),
    ).rejects.toMatchObject({
      name: "LenzValidationError",
      code: "conflicting_input",
      param: "context",
    });
    await expect(
      client.check({ reviewId: "rev_1", excludeSources: ["example.com"], items: ["a"] }),
    ).rejects.toMatchObject({
      name: "LenzValidationError",
      code: "conflicting_input",
      param: "excludeSources",
    });
    await expect(
      client.check({
        excludeSources: ["a.com"],
        exclude_sources: ["b.com"],
        items: ["a"],
      }),
    ).rejects.toMatchObject({
      name: "LenzValidationError",
      code: "conflicting_input",
      param: "excludeSources",
    });
    await expect(
      client.check({
        excludeSources: ["ok.com", 42 as unknown as string],
        items: ["a"],
      }),
    ).rejects.toMatchObject({
      name: "LenzValidationError",
      code: "invalid_argument",
      param: "excludeSources[1]",
    });
    await expect(
      client.check({
        excludeSources: Array.from({ length: 21 }, (_, i) => `s${i}.example.com`),
        items: ["a"],
      }),
    ).rejects.toMatchObject({
      name: "LenzValidationError",
      code: "invalid_argument",
      param: "excludeSources",
    });
    await expect(
      client.check({
        reviewId: "rev_1",
        suppliedSources: [{ text: "source text" }],
        items: ["a"],
      }),
    ).rejects.toMatchObject({
      name: "LenzValidationError",
      code: "conflicting_input",
      param: "suppliedSources",
    });
    await expect(
      client.check({
        reviewId: "rev_1",
        items: [{ statement: "a", context: "item ctx" }],
      }),
    ).rejects.toMatchObject({
      name: "LenzValidationError",
      code: "conflicting_input",
      param: "items[0].context",
    });
    await expect(
      client.check({
        reviewId: "rev_1",
        items: [{ statement: "a", positions: [{ start: 0, end: 1, text: "a" }] }],
      }),
    ).rejects.toMatchObject({
      name: "LenzValidationError",
      code: "conflicting_input",
      param: "items[0].positions",
    });
  });

  it("serializes reviewId and items[].reviewIndex across all verifiers on POST /check and checkAndWait", async () => {
    const sentBodies: Record<string, unknown>[] = [];
    const client = new Lenz({
      apiKey: "lenz_test",
      fetch: async (_url, init) => {
        sentBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return jsonResponse(
          {
            check_id: "chk_parent1",
            verifier: "fact",
            status: "completed",
            outcome: "clean",
            created_at: "2026-10-11T10:00:00Z",
            completed_at: "2026-10-11T10:00:05Z",
            language: "en",
            poll_after_seconds: null,
            credits: { charged: 1 },
            findings: [],
            failure: null,
          },
          200,
        );
      },
    });

    await client.check({
      verifier: "fact",
      reviewId: "  rev_parent1  ",
      items: [{ statement: "Claim from more_claims", reviewIndex: 31 }],
    });
    await client.check({
      verifier: "fact",
      reviewId: null,
      review_id: "rev_parent1",
      items: [{ reviewIndex: null, review_index: 12 }],
    });
    await client.checkAndWait({
      verifier: "fact",
      reviewId: "rev_parent1",
      review_id: "rev_parent1",
      items: [{ statement: "Equal aliases", reviewIndex: 4, review_index: 4 }],
    });
    await client.check({
      verifier: "citation",
      review_id: "rev_parent1",
      items: [{ reviewIndex: 2 }, { review_index: 5 }],
    });
    await client.check({
      verifier: "fact",
      reviewId: "rev_parent1",
      items: [
        {
          verifier: "fact",
          index: 32,
          statement: "Unchecked fact statement",
          citation: null,
          positions: [{ start: 100, end: 124, text: "Unchecked fact statement" }],
        },
      ],
    });
    await client.check({
      verifier: "citation",
      reviewId: "rev_parent1",
      items: [
        {
          verifier: "citation",
          index: 4,
          statement: "Cited claim",
          citation: "https://example.org/paper",
          positions: [{ start: 200, end: 211, text: "Cited claim" }],
        },
      ],
    });

    expect(sentBodies[0]).toEqual({
      verifier: "fact",
      review_id: "rev_parent1",
      items: [{ statement: "Claim from more_claims", review_index: 31 }],
    });
    expect(sentBodies[1]).toEqual({
      verifier: "fact",
      review_id: "rev_parent1",
      items: [{ review_index: 12 }],
    });
    expect(sentBodies[2]).toEqual({
      verifier: "fact",
      review_id: "rev_parent1",
      items: [{ statement: "Equal aliases", review_index: 4 }],
    });
    expect(sentBodies[3]).toEqual({
      verifier: "citation",
      review_id: "rev_parent1",
      items: [{ review_index: 2 }, { review_index: 5 }],
    });
    expect(sentBodies[4]).toEqual({
      verifier: "fact",
      review_id: "rev_parent1",
      items: [{ review_index: 32, statement: "Unchecked fact statement" }],
    });
    expect(sentBodies[5]).toEqual({
      verifier: "citation",
      review_id: "rev_parent1",
      items: [{ review_index: 4, statement: "Cited claim", citation: "https://example.org/paper" }],
    });
  });
});

describe("check.* webhooks", () => {
  const secret = "whsec_test_check_hooks";
  const webhooks = new LenzWebhooks({ secret, replayWindowSeconds: 1e9 });

  it.each(["completed", "failed", "cancelled"] as const)(
    "parses and narrows check.%s webhook events",
    (status) => {
      const eventName = `check.${status}` as const;
      const rawPayload = {
        event: eventName,
        event_id: `evt_${status}`,
        check_id: "chk_wh1",
        status,
        attempt: 1,
        delivered_at: new Date().toISOString(),
        check: {
          check_id: "chk_wh1",
          verifier: "fact",
          status,
          outcome: status === "completed" ? "issues_found" : "incomplete",
          created_at: "2026-10-11T10:00:00Z",
          completed_at: "2026-10-11T10:01:00Z",
          language: "en",
          poll_after_seconds: null,
          credits: { charged: status === "completed" ? 10 : 0 },
          findings: status === "completed" ? [SAMPLE_FACT_FINDING] : [],
          failure:
            status === "failed"
              ? {
                  code: "upstream_unavailable",
                  detail: "Provider unavailable.",
                  failure_class: "upstream_unavailable",
                  retryable: true,
                  hint: "Retry shortly.",
                  docs_url: "https://lenz.io/docs/errors",
                }
              : null,
        },
      };
      const bodyStr = JSON.stringify(rawPayload);
      const sig = signWebhook(bodyStr, secret);
      const parsed = webhooks.parse(bodyStr, { "X-Lenz-Signature": sig });

      expect(parsed.event).toBe(eventName);
      expect(parsed.taskId).toBe("chk_wh1");
      expect(isEvent(parsed, eventName)).toBe(true);
      if (isEvent(parsed, "check.completed")) {
        expect(parsed.checkId).toBe("chk_wh1");
        expect(parsed.check.findings).toHaveLength(1);
        expect(parsed.check.findings[0]?.verdict).toBe("Inaccurate");
      } else if (isEvent(parsed, "check.failed")) {
        expect(parsed.check.failure?.code).toBe("upstream_unavailable");
        expect(parsed.check.failure?.failure_reason).toBe("upstream_unavailable");
      } else if (isEvent(parsed, "check.cancelled")) {
        expect(parsed.check.status).toBe("cancelled");
      }
    },
  );

  it("attaches checkId to LenzAbortError when onProgress aborts on a sync-completed check", async () => {
    const fetchMock: typeof fetch = async () =>
      jsonResponse({
        check_id: "chk_sync_abort",
        verifier: "fact",
        status: "completed",
        outcome: "issues_found",
        created_at: "2026-10-11T10:00:00Z",
        completed_at: "2026-10-11T10:00:01Z",
        language: "en",
        poll_after_seconds: null,
        credits: { charged: 1 },
        findings: [SAMPLE_FACT_FINDING],
        failure: null,
      });
    const client = new Lenz({ apiKey: "lenz_test", fetch: fetchMock });
    const controller = new AbortController();
    const err = await client
      .checkAndWait(
        { verifier: "fact", items: [{ statement: "Test claim" }] },
        { signal: controller.signal, onProgress: () => controller.abort() },
      )
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LenzAbortError);
    expect((err as LenzAbortError).checkId).toBe("chk_sync_abort");
  });
});

describe("unified progress, stats, and warnings on /check and /review", () => {
  it("preserves progress, stats (including domains: null), and warnings across Check polling and completion", async () => {
    let poll = 0;
    const seenProgress: Array<RunProgress | null | undefined> = [];
    const client = new Lenz({
      apiKey: "lenz_test",
      fetch: async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (init?.method === "POST" && path.endsWith("/check")) {
          return jsonResponse(
            {
              check_id: "chk_meta1",
              verifier: "fact",
              status: "queued",
              outcome: null,
              created_at: "2026-10-11T10:00:00Z",
              completed_at: null,
              language: "en",
              poll_after_seconds: 0,
              progress: { message: "Queued", completed: 0, total: null },
              stats: null,
              warnings: [],
              credits: { charged: 0 },
              findings: [],
              failure: null,
            },
            202,
          );
        }
        poll++;
        if (poll === 1) {
          return jsonResponse({
            check_id: "chk_meta1",
            verifier: "fact",
            status: "running",
            outcome: null,
            created_at: "2026-10-11T10:00:00Z",
            completed_at: null,
            language: "en",
            poll_after_seconds: 0,
            progress: { message: "Checking 1 of 2 statements", completed: 1, total: 2 },
            stats: {
              checked: 1,
              issues: 0,
              failed: 0,
              unchecked: 0,
              sources: 4,
              domains: null,
            },
            warnings: [],
            credits: { charged: 0 },
            findings: [],
            failure: null,
          });
        }
        return jsonResponse({
          check_id: "chk_meta1",
          verifier: "fact",
          status: "completed",
          outcome: "issues_found",
          created_at: "2026-10-11T10:00:00Z",
          completed_at: "2026-10-11T10:00:09Z",
          language: "en",
          poll_after_seconds: null,
          progress: null,
          stats: {
            checked: 2,
            issues: 1,
            failed: 0,
            unchecked: 0,
            sources: 7,
            domains: 5,
          },
          warnings: [
            {
              code: "verifier_notice",
              verifier: "fact",
              message: "One source timed out during retrieval.",
            },
            {
              code: "future_warning_code",
              verifier: "custom_verifier",
              message: "Open verifier string passes through.",
            },
          ],
          credits: { charged: 2 },
          findings: [SAMPLE_FACT_FINDING],
          failure: null,
        });
      },
    });

    const result: Check = await client.checkAndWait({
      verifier: "fact",
      items: ["Statement A", "Statement B"],
      onUpdate: (c) => seenProgress.push(c.progress),
    });

    expect(seenProgress).toEqual([
      { message: "Checking 1 of 2 statements", completed: 1, total: 2 },
      null,
    ]);
    expect(result.progress).toBeNull();
    const stats: Stats | null | undefined = result.stats;
    expect(stats).toEqual({
      triage: null,
      completed: 2,
      checked: 2,
      issues: 1,
      failed: 0,
      unchecked: 0,
      sources: 7,
      domains: 5,
    });
    const warnings: RunWarning[] | undefined = result.warnings;
    expect(warnings).toEqual([
      {
        code: "verifier_notice",
        verifier: "fact",
        message: "One source timed out during retrieval.",
      },
      {
        code: "future_warning_code",
        verifier: "custom_verifier",
        message: "Open verifier string passes through.",
      },
    ]);
  }, 15_000);

  it("fills nullable sub-fields on partial progress, stats, and warnings without mutating input or adding omitted keys", async () => {
    const rawBody = {
      check_id: "chk_partial",
      verifier: "math",
      status: "running",
      outcome: null,
      created_at: "2026-10-11T10:00:00Z",
      completed_at: null,
      language: "en",
      poll_after_seconds: 1,
      progress: { message: "Starting", completed: 0 },
      stats: { checked: 0, issues: 0, failed: 0, unchecked: 0 },
      warnings: [{ code: "input_truncated", message: "Input truncated." }, "opaque_entry"],
      credits: { charged: 0 },
      findings: [],
      failure: null,
    };
    const client = new Lenz({
      apiKey: "lenz_test",
      fetch: async () => jsonResponse(rawBody),
    });

    const check = await client.getCheck("chk_partial");
    expect(check.progress).toEqual({ message: "Starting", completed: 0, total: null });
    expect(check.stats).toEqual({
      triage: null,
      completed: 0,
      checked: 0,
      issues: 0,
      failed: 0,
      unchecked: 0,
      sources: null,
      domains: null,
    });
    expect(check.warnings).toEqual([
      { code: "input_truncated", verifier: null, message: "Input truncated." },
      "opaque_entry",
    ]);
    // .raw preserves server response untouched
    expect((check.raw as Record<string, unknown>)["progress"]).toEqual({
      message: "Starting",
      completed: 0,
    });
  });

  it("leaves progress, stats, and warnings absent on older Check, ReviewFull, and ReviewIssues payloads", async () => {
    const olderCheck = {
      check_id: "chk_old",
      verifier: "fact",
      status: "completed",
      outcome: "clean",
      created_at: "2026-10-11T10:00:00Z",
      completed_at: "2026-10-11T10:00:05Z",
      language: "en",
      poll_after_seconds: null,
      credits: { charged: 1 },
      findings: [],
      failure: null,
    };
    const olderIssues: Record<string, unknown> = {
      review_id: "rev_old_issues",
      view: "issues",
      status: "completed",
      outcome: "clean",
      created_at: "2026-10-11T10:00:00Z",
      completed_at: "2026-10-11T10:01:00Z",
      language: "en",
      policy: {
        verdicts: ["False"],
        confidence: ["low"],
        max_verifications: 5,
        max_assessments: 30,
        depth: "standard",
      },
      summary: {
        claims_selected: 1,
        claim_limit: 30,
        claim_limit_reached: false,
        input_truncated: false,
        assessments: { completed: 1, failed: 0 },
        verifications: { planned: 0, completed: 0, failed: 0 },
        issues: 0,
      },
      credits: { charged: 1 },
      poll_after_seconds: null,
      findings: [],
      issues: [],
      failures: [],
      failure: null,
    };

    const client = new Lenz({
      apiKey: "lenz_test",
      fetch: async (url) => {
        const path = new URL(String(url)).pathname;
        if (path.endsWith("/checks/chk_old")) return jsonResponse(olderCheck);
        if (path.endsWith("/reviews/rev_old_full")) {
          return jsonResponse({
            ...olderIssues,
            review_id: "rev_old_full",
            view: "full",
            claims: [],
            citations: [],
          });
        }
        return jsonResponse(olderIssues);
      },
    });

    const check = await client.getCheck("chk_old");
    expect("progress" in check).toBe(false);
    expect("stats" in check).toBe(false);
    expect("warnings" in check).toBe(false);

    const issuesView: ReviewIssues = await client.getReview("rev_old_issues", { view: "issues" });
    expect("progress" in issuesView).toBe(false);
    expect("stats" in issuesView).toBe(false);
    expect("warnings" in issuesView).toBe(false);

    const fullView: ReviewFull = await client.getReview("rev_old_full");
    expect("progress" in fullView).toBe(false);
    expect("stats" in fullView).toBe(false);
    expect("warnings" in fullView).toBe(false);
  });

  it("normalizes warnings: null to [] and leaves partial objects untouched under legacyAliases: false", async () => {
    const rawCheck = {
      check_id: "chk_null_warn",
      verifier: "fact",
      status: "completed",
      outcome: "clean",
      created_at: "2026-10-11T10:00:00Z",
      completed_at: "2026-10-11T10:00:05Z",
      language: "en",
      poll_after_seconds: null,
      progress: { message: "Finishing", completed: 1 },
      stats: { checked: 1, issues: 0, failed: 0, unchecked: 0 },
      warnings: null,
      credits: { charged: 1 },
      findings: [],
      failure: null,
    };
    const fetch: typeof globalThis.fetch = async () => jsonResponse(rawCheck);

    const aliased = new Lenz({ apiKey: "lenz_test", fetch });
    const c1 = await aliased.getCheck("chk_null_warn");
    expect(c1.warnings).toEqual([]);
    expect(c1.progress).toEqual({ message: "Finishing", completed: 1, total: null });
    expect(c1.stats).toEqual({
      triage: null,
      completed: 1,
      checked: 1,
      issues: 0,
      failed: 0,
      unchecked: 0,
      sources: null,
      domains: null,
    });

    const rawClient = new Lenz({ apiKey: "lenz_test", legacyAliases: false, fetch });
    const c2 = await rawClient.getCheck("chk_null_warn");
    expect(c2.warnings).toBeNull();
    expect("total" in (c2.progress as unknown as Record<string, unknown>)).toBe(false);
    expect("sources" in (c2.stats as unknown as Record<string, unknown>)).toBe(false);
    expect("domains" in (c2.stats as unknown as Record<string, unknown>)).toBe(false);
  });

  it("does not mutate deeply frozen inputs in withCheckDefaults and withReviewDefaults", () => {
    const frozenWarning = Object.freeze({ code: "input_truncated", message: "Truncated." });
    const frozenWarnings = Object.freeze([frozenWarning]);
    const frozenProgress = Object.freeze({ message: "Running", completed: 1 });
    const frozenStats = Object.freeze({ checked: 1, issues: 0, failed: 0, unchecked: 0 });

    const frozenCheck = Object.freeze({
      check_id: "chk_frozen",
      verifier: "fact",
      status: "running",
      progress: frozenProgress,
      stats: frozenStats,
      warnings: frozenWarnings,
      findings: Object.freeze([]),
    });
    const outCheck = withCheckDefaults(frozenCheck) as Record<string, unknown>;
    expect(outCheck["progress"]).toEqual({ message: "Running", completed: 1, total: null });
    expect(outCheck["stats"]).toEqual({
      triage: null,
      completed: 1,
      checked: 1,
      issues: 0,
      failed: 0,
      unchecked: 0,
      sources: null,
      domains: null,
    });
    expect(outCheck["warnings"]).toEqual([
      { code: "input_truncated", verifier: null, message: "Truncated." },
    ]);

    const frozenReview = Object.freeze({
      review_id: "rev_frozen",
      view: "full",
      status: "completed",
      progress: frozenProgress,
      stats: frozenStats,
      warnings: frozenWarnings,
      claims: Object.freeze([]),
      issues: Object.freeze([]),
    });
    const outReview = withReviewDefaults(frozenReview) as Record<string, unknown>;
    expect(outReview["progress"]).toEqual({ message: "Running", completed: 1, total: null });
    expect(outReview["stats"]).toEqual({
      triage: null,
      completed: 1,
      checked: 1,
      issues: 0,
      failed: 0,
      unchecked: 0,
      sources: null,
      domains: null,
    });
    expect(outReview["warnings"]).toEqual([
      { code: "input_truncated", verifier: null, message: "Truncated." },
    ]);
  });

  it("normalizes progress, stats, and warnings on check.completed and review.completed webhooks", () => {
    const secret = "whsec_progress_stats_warnings";
    const webhooks = new LenzWebhooks({ secret, replayWindowSeconds: 1e9 });

    const checkBody = JSON.stringify({
      event: "check.completed",
      event_id: "evt_chk_meta",
      check_id: "chk_wh_meta",
      status: "completed",
      attempt: 1,
      delivered_at: new Date().toISOString(),
      check: {
        check_id: "chk_wh_meta",
        verifier: "fact",
        status: "completed",
        outcome: "clean",
        created_at: "2026-10-11T10:00:00Z",
        completed_at: "2026-10-11T10:00:10Z",
        language: "en",
        poll_after_seconds: null,
        progress: null,
        stats: { checked: 1, issues: 0, failed: 0, unchecked: 0, sources: 3 },
        warnings: [{ code: "notice", message: "Heads up." }],
        credits: { charged: 1 },
        findings: [],
        failure: null,
      },
    });
    const parsedCheck = webhooks.parse(checkBody, {
      "X-Lenz-Signature": signWebhook(checkBody, secret),
    });
    expect(isEvent(parsedCheck, "check.completed")).toBe(true);
    if (isEvent(parsedCheck, "check.completed")) {
      expect(parsedCheck.check.progress).toBeNull();
      expect(parsedCheck.check.stats).toEqual({
        triage: null,
        completed: 1,
        checked: 1,
        issues: 0,
        failed: 0,
        unchecked: 0,
        sources: 3,
        domains: null,
      });
      expect(parsedCheck.check.warnings).toEqual([
        { code: "notice", verifier: null, message: "Heads up." },
      ]);
    }

    const reviewBody = JSON.stringify({
      event: "review.completed",
      event_id: "evt_rev_meta",
      review_id: "rev_wh_meta",
      status: "completed",
      attempt: 1,
      delivered_at: new Date().toISOString(),
      review: {
        review_id: "rev_wh_meta",
        view: "full",
        status: "completed",
        outcome: "clean",
        created_at: "2026-10-11T10:00:00Z",
        completed_at: "2026-10-11T10:01:00Z",
        language: "en",
        policy: {
          verdicts: ["False"],
          confidence: ["low"],
          max_verifications: 5,
          max_assessments: 30,
          depth: "standard",
        },
        summary: {
          claims_selected: 1,
          claim_limit: 30,
          claim_limit_reached: false,
          input_truncated: false,
          assessments: { completed: 1, failed: 0 },
          verifications: { planned: 0, completed: 0, failed: 0 },
          issues: 0,
        },
        progress: null,
        stats: { checked: 1, issues: 0, failed: 0, unchecked: 0, sources: 5, domains: 2 },
        warnings: null,
        credits: { charged: 1 },
        poll_after_seconds: null,
        findings: [],
        issues: [],
        failures: [],
        claims: [],
        failure: null,
      },
    });
    const parsedReview = webhooks.parse(reviewBody, {
      "X-Lenz-Signature": signWebhook(reviewBody, secret),
    });
    expect(isEvent(parsedReview, "review.completed")).toBe(true);
    if (isEvent(parsedReview, "review.completed")) {
      expect(parsedReview.review.progress).toBeNull();
      expect(parsedReview.review.stats).toEqual({
        triage: null,
        completed: 1,
        checked: 1,
        issues: 0,
        failed: 0,
        unchecked: 0,
        sources: 5,
        domains: 2,
      });
      expect(parsedReview.review.warnings).toEqual([]);
    }
  });
});

describe("server-side triage, run result, and getReview triage filter", () => {
  it("exposes Finding.triage, Stats.triage/completed, top-level result, and isFlagged()", async () => {
    const requestedUrls: string[] = [];
    const triageCounts: TriageCounts = { fix: 1, review: 1, ok: 1, not_checked: 0 };
    const runResult: RunResult = "issues_found";
    const client = new Lenz({
      apiKey: "lenz_test",
      fetch: async (input) => {
        requestedUrls.push(String(input));
        return jsonResponse({
          review_id: "rev_triage_1",
          view: "full",
          status: "completed",
          result: runResult,
          outcome: "issues_found",
          created_at: "2026-10-11T10:00:00Z",
          completed_at: "2026-10-11T10:01:00Z",
          language: "en",
          policy: {
            verdicts: ["False"],
            confidence: ["low"],
            max_verifications: 5,
            max_assessments: 30,
          },
          summary: {
            claims_selected: 3,
            claim_limit: 30,
            claim_limit_exceeded: false,
            input_truncated: false,
            assessments: { completed: 3, failed: 0 },
            verifications: { planned: 0, completed: 0, failed: 0 },
            issues: 1,
          },
          stats: {
            triage: triageCounts,
            completed: 3,
            checked: 3,
            issues: 1,
            failed: 0,
            unchecked: 0,
            sources: 4,
            domains: 2,
          },
          credits: { charged: 3 },
          poll_after_seconds: null,
          findings: [
            { ...SAMPLE_FACT_FINDING, triage: "fix" satisfies FindingTriage },
            {
              ...SAMPLE_CITATION_FINDING,
              verdict: "Partly supported",
              is_issue: false,
              triage: "review" satisfies FindingTriage,
            },
          ],
          issues: [],
          failures: [],
          claims: [],
          failure: null,
        });
      },
    });

    const review = await client.getReview("rev_triage_1", { triage: ["fix", "review"] });
    expect(requestedUrls).toHaveLength(1);
    const url = new URL(requestedUrls[0]!);
    expect(url.pathname).toBe("/api/v1/reviews/rev_triage_1");
    expect(url.searchParams.getAll("triage")).toEqual(["fix", "review"]);
    expect(url.searchParams.get("view")).toBeNull();

    expect(review.result).toBe("issues_found");
    expect(review.stats?.triage).toEqual({ fix: 1, review: 1, ok: 1, not_checked: 0 });
    expect(review.stats?.completed).toBe(3);
    expect(review.findings[0]?.triage).toBe("fix");
    expect(review.findings[1]?.triage).toBe("review");

    expect(isFlagged(review.findings[0])).toBe(true);
    expect(isFlagged(review.findings[1])).toBe(true);
    expect(isFlagged({ triage: "ok", is_issue: true })).toBe(false);
    expect(isFlagged({ triage: "not_checked", is_issue: true })).toBe(false);
    expect(isFlagged({ triage: null, is_issue: true })).toBe(true);
    expect(isFlagged({ is_issue: false })).toBe(false);
    expect(isFlagged(null)).toBe(false);
    expect(isFlagged(undefined)).toBe(false);
  });

  it("rejects invalid triage values, non-array triage, and combining view='issues' with triage", async () => {
    const client = new Lenz({
      apiKey: "lenz_test",
      fetch: async () => {
        throw new Error("should not send");
      },
    });

    await expect(
      client.getReview("rev_1", { triage: ["bad" as FindingTriage] }),
    ).rejects.toMatchObject({ code: "invalid_argument", param: "triage" });

    await expect(
      client.getReview("rev_1", { triage: "fix" as unknown as FindingTriage[] }),
    ).rejects.toMatchObject({ code: "invalid_argument", param: "triage" });

    await expect(
      client.getReview("rev_1", { view: "issues", triage: ["fix"] } as unknown as {
        view: "issues";
      }),
    ).rejects.toMatchObject({ code: "invalid_argument", param: "triage" });

    await expect(
      client.getReview("rev_1", { view: "bogus" } as unknown as { view: "full" }),
    ).rejects.toMatchObject({ code: "invalid_argument", param: "view" });
  });

  it("handles triage: [], pre-deploy fallback (completed <- checked, result <- outcome), and partial TriageCounts", async () => {
    const requestedUrls: string[] = [];
    const client = new Lenz({
      apiKey: "lenz_test",
      fetch: async (input) => {
        requestedUrls.push(String(input));
        return jsonResponse({
          review_id: "rev_pre_1",
          view: "full",
          status: "completed",
          outcome: "clean",
          created_at: "2026-10-11T10:00:00Z",
          completed_at: "2026-10-11T10:01:00Z",
          language: "en",
          policy: {
            verdicts: ["False"],
            confidence: ["low"],
            max_verifications: 5,
            max_assessments: 30,
          },
          summary: {
            claims_selected: 2,
            claim_limit: 30,
            claim_limit_exceeded: false,
            input_truncated: false,
            assessments: { completed: 2, failed: 0 },
            verifications: { planned: 0, completed: 0, failed: 0 },
            issues: 0,
          },
          stats: { checked: 2, issues: 0, failed: 0, unchecked: 0, sources: 1, domains: 1 },
          credits: { charged: 2 },
          poll_after_seconds: null,
          findings: [SAMPLE_CITATION_FINDING],
          issues: [],
          failures: [],
          claims: [],
          failure: null,
        });
      },
    });

    const rev = await client.getReview("rev_pre_1", { triage: [] });
    const url = new URL(requestedUrls[0]!);
    expect(url.search).toBe("");
    expect(rev.result).toBe("clean");
    expect(rev.stats?.completed).toBe(2);
    expect(rev.stats?.triage).toBeNull();
    expect(rev.findings[0]?.triage).toBeNull();

    // Partial/null TriageCounts keys default to 0
    const normalized = withCheckDefaults({
      check_id: "chk_partial_triage",
      verifier: "fact",
      status: "completed",
      outcome: "needs_review",
      stats: {
        triage: { fix: 1, review: null },
        checked: 2,
        issues: 1,
        failed: 0,
        unchecked: 0,
      },
      findings: [],
    }) as unknown as CheckResult;
    expect(normalized.result).toBe("needs_review");
    expect(normalized.stats?.completed).toBe(2);
    expect(normalized.stats?.triage).toEqual({ fix: 1, review: 0, ok: 0, not_checked: 0 });
  });
});

describe("Finding.review_index and UncheckedItem six verifiers", () => {
  it("types Finding.item_id / review_index and widens UncheckedItem.verifier to all six verifiers", () => {
    expectTypeOf<Finding["item_id"]>().toEqualTypeOf<string | null | undefined>();
    expectTypeOf<Finding["review_index"]>().toEqualTypeOf<number | undefined>();
    expectTypeOf<UncheckedItem["item_id"]>().toEqualTypeOf<string | null | undefined>();
    expectTypeOf<UncheckedItem["index"]>().toEqualTypeOf<number | null | undefined>();
    expectTypeOf<UncheckedItem["verifier"]>().toEqualTypeOf<
      "fact" | "citation" | "math" | "visual" | "logic" | "reference"
    >();

    const withReviewIndex: Finding = { ...SAMPLE_FACT_FINDING, review_index: 5 };
    const withoutReviewIndex: Finding = { ...SAMPLE_FACT_FINDING };
    const visualUnchecked: UncheckedItem = {
      verifier: "visual",
      index: 2,
      statement: "Figure 3 shows revenue doubled in Q4.",
      citation: null,
      positions: [],
    };
    const mixedUnchecked: UncheckedItem[] = [
      {
        verifier: "fact",
        index: 0,
        statement: "A fact statement.",
        citation: null,
        positions: [],
      },
      visualUnchecked,
    ];
    const checkableItems: CheckItemInput[] = mixedUnchecked.filter(
      (u): u is Extract<UncheckedItem, { verifier: "fact" }> & { index: number } =>
        u.verifier === "fact" && typeof u.index === "number",
    );

    // Compile-time guard: visual UncheckedItem and unfiltered UncheckedItem are not assignable to CheckItemInput.
    // @ts-expect-error visual UncheckedItem is excluded from CheckItemInput
    const invalidVisualItem: CheckItemInput = visualUnchecked;
    // @ts-expect-error unfiltered UncheckedItem may be visual and is excluded from CheckItemInput
    const invalidMixedItems: CheckItemInput[] = mixedUnchecked;

    expect(withReviewIndex.review_index).toBe(5);
    expect(withoutReviewIndex.review_index).toBeUndefined();
    expect(visualUnchecked.verifier).toBe("visual");
    expect(checkableItems).toHaveLength(1);
    expect(invalidVisualItem).toBe(visualUnchecked);
    expect(invalidMixedItems).toBe(mixedUnchecked);
  });

  it("preserves review_index (including 0) and leaves absent review_index undefined on /review and /check", async () => {
    const priorityFactFinding: Finding = {
      ...SAMPLE_FACT_FINDING,
      index: 0,
      review_index: 5,
    };
    const priorityCitationFinding: Finding = {
      ...SAMPLE_CITATION_FINDING,
      index: 1,
      review_index: 0,
    };
    const visualFinding: Finding = {
      index: 2,
      review_index: 1,
      verifier: "visual",
      status: "completed",
      is_issue: true,
      statement: "Figure 2 bar heights do not match the labeled percentages.",
      positions: null,
      verdict: "Inaccurate",
      confidence: "high",
      rationale: "The bar labeled 40% is shorter than the bar labeled 25%.",
      suggestion: null,
      fact: null,
      citation: null,
      failure: null,
    };
    const legacyFindingWithoutReviewIndex: Finding = {
      ...SAMPLE_FACT_FINDING,
      index: 3,
    };
    const uncheckedItems: UncheckedItem[] = [
      {
        verifier: "fact",
        index: 30,
        statement: "Unchecked statement",
        citation: null,
        positions: [],
      },
      {
        verifier: "visual",
        index: 12,
        statement: "Figure 13 chart",
        citation: null,
        positions: [],
      },
    ];

    for (const legacyAliases of [true, false]) {
      const client = new Lenz({
        apiKey: "lenz_test",
        legacyAliases,
        fetch: async (url) => {
          const path = new URL(String(url)).pathname;
          if (path.endsWith("/reviews/rev_idx")) {
            return jsonResponse({
              review_id: "rev_idx",
              view: "full",
              status: "completed",
              outcome: "issues_found",
              created_at: "2026-10-11T10:00:00Z",
              completed_at: "2026-10-11T10:02:00Z",
              language: "en",
              credits: { charged: 3 },
              poll_after_seconds: null,
              findings: [
                priorityFactFinding,
                priorityCitationFinding,
                visualFinding,
                legacyFindingWithoutReviewIndex,
              ],
              unchecked: uncheckedItems,
              failure: null,
            });
          }
          if (path.endsWith("/checks/chk_idx")) {
            return jsonResponse({
              check_id: "chk_idx",
              verifier: "fact",
              status: "completed",
              outcome: "issues_found",
              created_at: "2026-10-11T10:00:00Z",
              completed_at: "2026-10-11T10:00:10Z",
              language: "en",
              poll_after_seconds: null,
              credits: { charged: 2 },
              findings: [
                { ...SAMPLE_FACT_FINDING, index: 0, review_index: 0 },
                { ...SAMPLE_FACT_FINDING, index: 1 },
              ],
              failure: null,
            });
          }
          throw new Error(`Unexpected path: ${path}`);
        },
      });

      const rev = await client.getReview("rev_idx");
      expect(rev.findings[0]?.index).toBe(0);
      expect(rev.findings[0]?.review_index).toBe(5);
      expect(rev.findings[1]?.index).toBe(1);
      expect(rev.findings[1]?.review_index).toBe(0);
      expect(rev.findings[2]?.verifier).toBe("visual");
      expect(rev.findings[2]?.review_index).toBe(1);
      expect(rev.findings[3]?.review_index).toBeUndefined();
      expect("review_index" in (rev.findings[3] ?? {})).toBe(false);
      expect(rev.unchecked?.[1]?.verifier).toBe("visual");
      expect(rev.unchecked?.[1]?.index).toBe(12);

      const chk = await client.getCheck("chk_idx");
      expect(chk.findings[0]?.review_index).toBe(0);
      expect(chk.findings[1]?.review_index).toBeUndefined();
      expect("review_index" in (chk.findings[1] ?? {})).toBe(false);
    }
  });

  it("handles Finding.review_index on check({ reviewId, items }) and rejects visual UncheckedItem", async () => {
    const sentBodies: Record<string, unknown>[] = [];
    const client = new Lenz({
      apiKey: "lenz_test",
      fetch: async (_url, init) => {
        sentBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return jsonResponse({
          check_id: "chk_ref",
          verifier: "math",
          status: "completed",
          outcome: "clean",
          created_at: "2026-10-11T10:00:00Z",
          completed_at: "2026-10-11T10:00:02Z",
          language: "en",
          poll_after_seconds: null,
          credits: { charged: 1 },
          findings: [],
          failure: null,
        });
      },
    });

    const finding: Finding = { ...SAMPLE_FACT_FINDING, index: 0, review_index: 5 };
    const zeroIndexFinding: Finding = { ...SAMPLE_FACT_FINDING, index: 1, review_index: 0 };

    await client.check({
      verifier: "math",
      reviewId: "rev_parent",
      items: [
        { reviewIndex: finding.review_index },
        { review_index: zeroIndexFinding.review_index },
      ],
    });

    expect(sentBodies[0]).toEqual({
      verifier: "math",
      review_id: "rev_parent",
      items: [{ review_index: 5 }, { review_index: 0 }],
    });

    const visualUnchecked: UncheckedItem = {
      verifier: "visual",
      index: 3,
      statement: "Figure 4 chart",
      citation: null,
      positions: [],
    };
    for (const badVisual of [
      visualUnchecked,
      { ...visualUnchecked, reviewIndex: 0 },
      { verifier: "visual", reviewIndex: 0, statement: "Figure 4 chart" },
      { verifier: "visual", review_index: 0, positions: null, statement: "Figure 4 chart" },
      { verifier: "reference", reviewIndex: 0, statement: "See Section 4.2" },
    ]) {
      await expect(
        client.check({
          verifier: "fact",
          reviewId: "rev_parent",
          items: [badVisual as unknown as CheckItemInput],
        }),
      ).rejects.toMatchObject({
        name: "LenzValidationError",
        code: "invalid_argument",
        param: "items[0]",
      });
    }

    // Raw Finding objects (with or without review_index / positions) must be rejected
    // rather than leaking Finding fields (status, verdict, fact, etc.) onto the wire.
    const legacyFindingNoReviewIndex = { ...SAMPLE_FACT_FINDING, index: 2 };
    const findingWithNullPositions: Finding = {
      ...SAMPLE_FACT_FINDING,
      index: 0,
      review_index: 5,
      positions: null,
    };
    for (const rawFinding of [legacyFindingNoReviewIndex, findingWithNullPositions]) {
      await expect(
        client.check({
          verifier: "fact",
          reviewId: "rev_parent",
          items: [rawFinding as unknown as CheckItemInput],
        }),
      ).rejects.toMatchObject({
        name: "LenzValidationError",
        code: "invalid_argument",
        param: "items[0]",
      });
    }
    await expect(
      client.check({
        verifier: "fact",
        items: [findingWithNullPositions as unknown as CheckItemInput],
      }),
    ).rejects.toMatchObject({
      name: "LenzValidationError",
      code: "invalid_argument",
      param: "items[0]",
    });

    // None of the rejected validation calls above sent a network request.
    expect(sentBodies).toHaveLength(1);
  });
});

/**
 * Unified `Finding`, `extract.statements`, `check`, `checkAndWait`, `getCheck`,
 * `cancelCheck`, and `check.*` webhooks (`2027-02-01`).
 */

import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CheckFailedError,
  CheckTimeoutError,
  Lenz,
  LenzError,
  LenzInvalidResponseError,
  LenzValidationError,
  LenzWebhooks,
  isEvent,
  isFlagged,
  type CheckResult,
  type Finding,
} from "../src/index.js";

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "x-lenz-api-version": "2027-02-01",
      ...headers,
    },
  });
}

function signWebhook(body: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

const SAMPLE_FACT_FINDING: Finding = {
  item_id: "itm_1",
  index: 0,
  verifier: "fact",
  status: "completed",
  triage: "fix",
  statement: "The EU AI Act entered into force in March 2024.",
  positions: [{ start: 0, end: 47, text: "The EU AI Act entered into force in March 2024." }],
  verdict: "Contradicted",
  confidence: "high",
  rationale: "Regulation (EU) 2024/1689 entered into force on 1 August 2024.",
  suggestion: {
    rewrite: "The EU AI Act entered into force on 1 August 2024.",
    edits: [{ start: 36, end: 46, text: "March 2024", replacement: "1 August 2024" }],
  },
  fact: {
    url: "https://lenz.io/workbench/ver_123",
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
  item_id: "itm_2",
  index: 1,
  verifier: "citation",
  status: "completed",
  triage: "ok",
  statement: "Telehealth follow-up reduced readmissions by 14%.",
  positions: null,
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

function makeCheck(overrides: Partial<CheckResult> = {}): CheckResult {
  return {
    check_id: "chk_1",
    verifier: "fact",
    status: "completed",
    result: "issues_found",
    created_at: "2027-02-01T10:00:00Z",
    completed_at: "2027-02-01T10:00:12Z",
    language: "en",
    poll_after_seconds: null,
    progress: null,
    stats: {
      triage: { fix: 1, review: 0, ok: 0, not_checked: 0 },
      completed: 1,
      failed: 0,
      unchecked: 0,
      sources: 3,
      domains: 2,
    },
    warnings: [],
    credits: { charged: 1 },
    findings: [SAMPLE_FACT_FINDING],
    failure: null,
    ...overrides,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("extract.statements", () => {
  it("returns canonical statements[] and status without legacy claim aliases", async () => {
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
          ],
          language: "en",
        }),
    });

    const out = await client.extract({
      text: "Acme Corp announced Q3 earnings of $12M.",
      locate: true,
    });
    expect(out.status).toBe("ready");
    expect(out.statements).toHaveLength(1);
    expect(out.statements[0]?.statement).toBe("Acme Corp announced Q3 earnings of $12M.");
    expect((out as unknown as Record<string, unknown>)["claims"]).toBeUndefined();
    expect((out as unknown as Record<string, unknown>)["locations"]).toBeUndefined();
  });
});

describe("client.check, checkAndWait, getCheck, and cancelCheck", () => {
  it("submits fact and citation checks with clean 2027-02-01 wire bodies", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const responses = [
      jsonResponse(makeCheck()),
      jsonResponse(
        makeCheck({
          check_id: "chk_cit",
          verifier: "citation",
          result: "clean",
          findings: [SAMPLE_CITATION_FINDING],
        }),
      ),
    ];
    const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return responses.shift()!;
    }) as unknown as typeof globalThis.fetch;

    const client = new Lenz({ apiKey: "lenz_t", fetch });
    const factRes = await client.check({
      verifier: "fact",
      statement: "The EU AI Act entered into force in March 2024.",
      context: "EU AI Act timeline",
      excludeSources: ["blog.example"],
      suggestEdits: true,
      visibility: "unlisted",
      webhookUrl: "https://example.com/hook",
      wait: true,
    });
    expect(factRes.findings[0]?.verdict).toBe("Contradicted");
    expect(isFlagged(factRes.findings[0])).toBe(true);
    expect(bodies[0]).toEqual({
      verifier: "fact",
      items: [{ statement: "The EU AI Act entered into force in March 2024." }],
      suggest_edits: true,
      context: "EU AI Act timeline",
      visibility: "unlisted",
      webhook_url: "https://example.com/hook",
      wait: true,
      exclude_sources: ["blog.example"],
    });

    const citRes = await client.check({
      verifier: "citation",
      statements: [
        {
          statement: "Telehealth follow-up reduced readmissions by 14%.",
          doi: "10.1000/xyz123",
          citedTitle: "Outcomes of Telehealth Follow-Up",
          citedAuthors: ["Smith"],
          citedYear: "2023",
          citedJournal: "NEJM",
        },
      ],
    });
    expect(citRes.findings[0]?.verdict).toBe("Supported");
    expect(bodies[1]).toEqual({
      verifier: "citation",
      items: [
        {
          statement: "Telehealth follow-up reduced readmissions by 14%.",
          doi: "10.1000/xyz123",
          cited_title: "Outcomes of Telehealth Follow-Up",
          cited_authors: ["Smith"],
          cited_year: "2023",
          cited_journal: "NEJM",
        },
      ],
    });
  });

  it("preserves positions, coerces numeric citedYear, omits null quotes/citedAuthors, and allowlists item fields", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return jsonResponse(makeCheck({ verifier: "citation", findings: [SAMPLE_CITATION_FINDING] }));
    }) as unknown as typeof globalThis.fetch;

    const client = new Lenz({ apiKey: "lenz_t", fetch });
    await client.check({
      verifier: "citation",
      items: [
        {
          statement: "Telehealth follow-up reduced readmissions by 14%.",
          positions: [
            { start: 0, end: 49, text: "Telehealth follow-up reduced readmissions by 14%." },
          ],
          doi: "10.1000/xyz123",
          citedYear: 2023,
          quotes: null,
          citedAuthors: null,
          // Arbitrary extra properties are stripped by the wire allowlist.
          extraUnknownProp: "ignored",
        } as unknown as Record<string, unknown> as never,
      ],
    });

    expect(bodies[0]).toEqual({
      verifier: "citation",
      items: [
        {
          statement: "Telehealth follow-up reduced readmissions by 14%.",
          positions: [
            { start: 0, end: 49, text: "Telehealth follow-up reduced readmissions by 14%." },
          ],
          doi: "10.1000/xyz123",
          cited_year: "2023",
        },
      ],
    });
  });

  it("rejects non-fact/citation verifiers, deprecated item fields, removed spend controls, conflicting inputs, and blank items", async () => {
    const fetch = vi.fn() as unknown as typeof globalThis.fetch;
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    for (const badVerifier of ["math", "logic", "visual", "reference", "other"]) {
      await expect(
        client.check({ verifier: badVerifier as unknown as "fact", items: ["x"] }),
      ).rejects.toMatchObject({ code: "invalid_option", param: "verifier" });
    }
    for (const badItemField of ["review_index", "reviewIndex", "citation", "is_issue"]) {
      await expect(
        client.check({
          verifier: "fact",
          items: [{ statement: "x", [badItemField]: 1 } as never],
        }),
      ).rejects.toMatchObject({ code: "invalid_option", param: `items[0].${badItemField}` });
    }
    for (const removed of [
      "reviewId",
      "review_id",
      "escalate",
      "maxCitations",
      "max_citations",
      "view",
      "suggestRewrite",
      "suggest_rewrite",
      "allow_without_supplied",
      "allowWithoutSupplied",
    ]) {
      await expect(client.check({ items: ["x"], [removed]: true } as never)).rejects.toMatchObject({
        code: "invalid_option",
        param: removed,
      });
    }
    for (const removed of [
      "escalate",
      "maxCitations",
      "max_citations",
      "view",
      "suggestRewrite",
      "suggest_rewrite",
      "allow_without_supplied",
      "allowWithoutSupplied",
    ]) {
      await expect(
        client.review({ text: "Water boils at 100C.", [removed]: true } as never),
      ).rejects.toMatchObject({ code: "invalid_option", param: removed });
      await expect(
        client.reviewFile(new Uint8Array([1, 2, 3]), {
          filename: "draft.pdf",
          [removed]: true,
        } as never),
      ).rejects.toMatchObject({ code: "invalid_option", param: removed });
      await expect(
        client.reviewFileAndWait(new Uint8Array([1, 2, 3]), {
          filename: "draft.pdf",
          [removed]: true,
        } as never),
      ).rejects.toMatchObject({ code: "invalid_option", param: removed });
    }
    await expect(client.getReview("rev_1", { view: "issues" } as never)).rejects.toMatchObject({
      code: "invalid_option",
      param: "view",
    });
    await expect(
      client.check({
        items: ["a"],
        webhookUrl: "https://a.example",
        webhook_url: "https://b.example",
      }),
    ).rejects.toMatchObject({ code: "conflicting_input", param: "webhookUrl" });

    await expect(client.check({ items: ["a"], statements: ["b"] })).rejects.toMatchObject({
      code: "conflicting_input",
    });
    await expect(client.check({ items: [] })).rejects.toBeInstanceOf(LenzValidationError);
    await expect(client.check({ items: ["   "] })).rejects.toBeInstanceOf(LenzValidationError);
    await expect(client.check({ items: [{ statement: "   " }] })).rejects.toBeInstanceOf(
      LenzValidationError,
    );
    await expect(
      client.check({ items: ["a"], suggestEdits: true, suggest_edits: false }),
    ).rejects.toMatchObject({ code: "conflicting_input", param: "suggestEdits" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("enforces X-Lenz-API-Version guard on 409 idempotency_conflict receipts", async () => {
    const mismatchClient = new Lenz({
      apiKey: "lenz_t",
      fetch: async () =>
        jsonResponse(
          { code: "idempotency_conflict", detail: "In flight", check_id: "chk_old" },
          409,
          { "x-lenz-api-version": "2026-10-11" },
        ),
    });
    const err = await mismatchClient
      .check({ items: ["x"], idempotencyKey: "k_old" })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LenzError);
    expect((err as LenzError).statusCode).toBe(409);
    expect((err as LenzError).servedVersion).toBe("2026-10-11");
  });

  it("waitForReview encodes reviewId once and validates unencoded review_id in body", async () => {
    const urls: string[] = [];
    const client = new Lenz({
      apiKey: "lenz_t",
      fetch: async (url) => {
        urls.push(String(url));
        return jsonResponse({
          review_id: "rev+1",
          status: "completed",
          result: "clean",
          created_at: "2027-02-01T10:00:00Z",
          completed_at: "2027-02-01T10:00:05Z",
          language: "en",
          policy: { max_checks: 30, verifiers: ["fact"], suggest_edits: false },
          stats: {
            triage: { fix: 0, review: 0, ok: 1, not_checked: 0 },
            completed: 1,
            failed: 0,
            unchecked: 0,
            sources: 1,
            domains: 1,
          },
          warnings: [],
          credits: { charged: 1 },
          poll_after_seconds: null,
          findings: [],
          unchecked: [],
          failure: null,
        });
      },
    });
    const res = await client.waitForReview("rev+1");
    expect(res.review_id).toBe("rev+1");
    expect(urls[0]).toMatch(/\/reviews\/rev%2B1$/);
    expect(urls[0]).not.toContain("%252B");
  });

  it("rejects legacy verdicts or contradictory verdict/triage pairs on API responses and webhooks", async () => {
    const legacyClient = new Lenz({
      apiKey: "lenz_t",
      fetch: async () =>
        jsonResponse(
          makeCheck({
            findings: [{ ...SAMPLE_FACT_FINDING, verdict: "Accurate" as never, triage: "ok" }],
          }),
        ),
    });
    await expect(legacyClient.getCheck("chk_1")).rejects.toBeInstanceOf(LenzInvalidResponseError);

    const contradictoryClient = new Lenz({
      apiKey: "lenz_t",
      fetch: async () =>
        jsonResponse(
          makeCheck({
            findings: [{ ...SAMPLE_FACT_FINDING, verdict: "Supported", triage: "fix" }],
          }),
        ),
    });
    await expect(contradictoryClient.getCheck("chk_1")).rejects.toBeInstanceOf(
      LenzInvalidResponseError,
    );

    const secret = "whsec_boundary";
    const hooks = new LenzWebhooks({ secret });
    const badBody = JSON.stringify({
      event: "check.completed",
      event_id: "evt_bad_verdict",
      check_id: "chk_1",
      status: "completed",
      check: makeCheck({
        findings: [{ ...SAMPLE_FACT_FINDING, verdict: "Supported", triage: "fix" }],
      }),
      attempt: 1,
      delivered_at: new Date().toISOString(),
    });
    const evt = hooks.parse(badBody, { "X-Lenz-Signature": signWebhook(badBody, secret) });
    expect(isEvent(evt, "check.completed")).toBe(false);
    expect("check" in evt).toBe(false);
  });

  it("handles 409 idempotency_conflict receipt, async polling, CheckFailedError, and CheckTimeoutError", async () => {
    vi.useFakeTimers();

    const conflictClient = new Lenz({
      apiKey: "lenz_t",
      fetch: async () =>
        jsonResponse({ code: "idempotency_conflict", detail: "In flight", check_id: "chk_c" }, 409),
    });
    const receipt = await conflictClient.check({ items: ["x"], idempotencyKey: "k_c" });
    expect(receipt.check_id).toBe("chk_c");
    expect(receipt.settledByConflict).toBe(true);

    const pollQueue = [
      jsonResponse(
        makeCheck({ check_id: "chk_async", status: "queued", result: null, findings: [] }),
        202,
      ),
      jsonResponse(
        makeCheck({
          check_id: "chk_async",
          status: "running",
          result: null,
          poll_after_seconds: 5,
          findings: [],
        }),
      ),
      jsonResponse(makeCheck({ check_id: "chk_async" })),
    ];
    const seen: string[] = [];
    const pollClient = new Lenz({
      apiKey: "lenz_t",
      fetch: async () => pollQueue.shift()!,
    });
    const pending = pollClient.checkAndWait(
      { items: ["The EU AI Act entered into force in March 2024."] },
      { onUpdate: (c) => seen.push(c.status) },
    );
    await vi.advanceTimersByTimeAsync(10_000);
    const done = await pending;
    expect(done.status).toBe("completed");
    expect(seen).toEqual(["running", "completed"]);

    const syncFailedClient = new Lenz({
      apiKey: "lenz_t",
      fetch: async () =>
        jsonResponse(
          makeCheck({
            status: "failed",
            result: "unchecked",
            findings: [],
            failure: {
              code: "no_checkable_claim",
              detail: "Not a factual statement.",
              failure_class: "invalid_input",
              retryable: false,
              hint: "Send a verifiable claim.",
              docs_url: "https://lenz.io/docs/errors",
            },
          }),
        ),
    });
    await expect(syncFailedClient.checkAndWait({ items: ["Hello!"] })).rejects.toBeInstanceOf(
      CheckFailedError,
    );

    const timeoutClient = new Lenz({
      apiKey: "lenz_t",
      fetch: async (_url, init) => {
        if (init?.method === "POST") {
          return jsonResponse(
            makeCheck({ check_id: "chk_to", status: "queued", result: null, findings: [] }),
            202,
          );
        }
        return jsonResponse(
          makeCheck({ check_id: "chk_to", status: "running", result: null, findings: [] }),
        );
      },
    });
    const toErr = (await timeoutClient
      .checkAndWait({ items: ["x"] }, { timeoutMs: 0 })
      .catch((e: unknown) => e)) as CheckTimeoutError;
    expect(toErr).toBeInstanceOf(CheckTimeoutError);
    expect(toErr.checkId).toBe("chk_to");
  });
});

describe("check.* webhooks", () => {
  it("parses and narrows check.completed, check.failed, and check.cancelled", () => {
    const secret = "whsec_check_test";
    const hooks = new LenzWebhooks({ secret });

    for (const status of ["completed", "failed", "cancelled"] as const) {
      const body = JSON.stringify({
        event: `check.${status}`,
        event_id: `evt_${status}`,
        check_id: "chk_1",
        status,
        check: makeCheck({ status, result: status === "completed" ? "issues_found" : "unchecked" }),
        attempt: 1,
        delivered_at: new Date().toISOString(),
      });
      const evt = hooks.parse(body, { "X-Lenz-Signature": signWebhook(body, secret) });
      expect(isEvent(evt, `check.${status}`)).toBe(true);
    }
  });
});

/**
 * `POST /review`, `GET /reviews/{id}`, and `reviewAndWait` (`2027-02-01`).
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  Lenz,
  LenzInvalidResponseError,
  LenzValidationError,
  ReviewFailedError,
  ReviewTimeoutError,
  isFlagged,
  type ReviewFull,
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

function makeReview(overrides: Partial<ReviewFull> = {}): ReviewFull {
  return {
    review_id: "rev_1",
    status: "completed",
    result: "issues_found",
    created_at: "2027-02-01T10:00:00Z",
    completed_at: "2027-02-01T10:01:00Z",
    language: "en",
    policy: {
      max_checks: 30,
      verifiers: ["fact", "citation", "math", "visual", "logic", "reference"],
      suggest_edits: true,
    },
    progress: null,
    stats: {
      triage: { fix: 1, review: 1, ok: 1, not_checked: 0 },
      completed: 3,
      failed: 0,
      unchecked: 1,
      sources: 9,
      domains: 6,
    },
    warnings: [],
    credits: { charged: 3 },
    poll_after_seconds: null,
    findings: [
      {
        item_id: "itm_1",
        index: 0,
        verifier: "fact",
        status: "completed",
        triage: "fix",
        statement: "The Eiffel Tower is in Berlin.",
        positions: [{ start: 0, end: 30, text: "The Eiffel Tower is in Berlin." }],
        verdict: "Contradicted",
        confidence: "high",
        rationale: "The Eiffel Tower is located in Paris, France.",
        suggestion: {
          rewrite: "The Eiffel Tower is in Paris.",
          edits: [{ start: 23, end: 29, text: "Berlin", replacement: "Paris" }],
        },
        fact: {
          sources: [
            { title: "Tour Eiffel", url: "https://www.toureiffel.paris", source_name: "SETE" },
          ],
          sources_researched: 8,
          url: "https://lenz.io/workbench/abc",
        },
        citation: null,
        failure: null,
      },
      {
        item_id: "itm_2",
        index: 1,
        verifier: "fact",
        status: "completed",
        triage: "review",
        statement: "Acme Corp's internal beta reached 500 users.",
        positions: [],
        verdict: "Insufficient evidence",
        confidence: "low",
        rationale: "No public record settles internal beta user counts.",
        suggestion: null,
        fact: { sources: [], url: null },
        citation: null,
        failure: null,
      },
      {
        item_id: "itm_3",
        index: 2,
        verifier: "citation",
        status: "completed",
        triage: "ok",
        statement: "Water boils at 100 degrees Celsius at sea level.",
        positions: [],
        verdict: "Supported",
        confidence: null,
        rationale: "The cited source confirms 100 °C at 1 atm.",
        suggestion: null,
        fact: null,
        citation: {
          cited: { reference: null, url: "https://example.org/bp", doi: null, quotes: [] },
          source: {
            url: "https://example.org/bp",
            title: "Boiling Point",
            published_date: null,
            language: "en",
            version: null,
            read: "full",
          },
          reason: null,
          snippet: "Water boils at 100 °C at standard atmospheric pressure.",
          missing_quote: null,
          registry: { registered: null, differences: [] },
          hint: null,
        },
        failure: null,
      },
    ],
    unchecked: [
      {
        item_id: "itm_4",
        verifier: "math",
        statement: "Column totals equal 100%.",
        citation: null,
        positions: [],
      },
    ],
    pending_verifiers: [],
    continuation: null,
    failure: null,
    ...overrides,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("review()", () => {
  it("submits canonical fields without escalate and handles 409 idempotency_conflict receipts", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const responses = [
      jsonResponse({ review_id: "rev_1", status: "queued" }, 202),
      jsonResponse(
        { code: "idempotency_conflict", detail: "In flight", review_id: "rev_conflict" },
        409,
      ),
    ];
    const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return responses.shift()!;
    }) as unknown as typeof globalThis.fetch;

    const client = new Lenz({ apiKey: "lenz_t", fetch });
    const r1 = await client.review({
      text: "Draft text.",
      context: "  Surrounding paragraph.  ",
      maxChecks: 25,
      verifiers: ["fact", "citation", "math", "logic", "reference"],
      suggestEdits: true,
      language: "auto",
      webhookUrl: "",
      visibility: "unlisted",
      excludeSources: ["example.com"],
      suppliedSources: [{ text: "Internal memo", publishedDate: "2027-01-10" }],
    });
    expect(r1.review_id).toBe("rev_1");
    expect(r1.settledByConflict).toBe(false);
    expect(bodies[0]).toEqual({
      text: "Draft text.",
      context: "Surrounding paragraph.",
      language: "auto",
      webhook_url: "",
      visibility: "unlisted",
      max_checks: 25,
      verifiers: ["fact", "citation", "math", "logic", "reference"],
      suggest_edits: true,
      supplied_sources: [{ text: "Internal memo", published_date: "2027-01-10" }],
      exclude_sources: ["example.com"],
    });
    expect("escalate" in bodies[0]!).toBe(false);

    const r2 = await client.review({ text: "Draft text.", idempotencyKey: "k_conflict" });
    expect(r2.review_id).toBe("rev_conflict");
    expect(r2.settledByConflict).toBe(true);
    expect(r2.httpStatus).toBe(409);
  });

  it("validates blank text, maxChecks >= 1, verifiers, context, and excludeSources locally", async () => {
    const fetch = vi.fn() as unknown as typeof globalThis.fetch;
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    await expect(client.review({ text: "   " })).rejects.toMatchObject({
      code: "blank_input",
      param: "text",
    });
    await expect(client.review({ text: "Draft.", maxChecks: 0 })).rejects.toMatchObject({
      code: "invalid_argument",
      param: "maxChecks",
    });
    await expect(client.review({ text: "Draft.", verifiers: [] })).rejects.toMatchObject({
      code: "invalid_argument",
      param: "verifiers",
    });
    await expect(
      client.review({ text: "https://example.com", context: "Not allowed on URL" }),
    ).rejects.toMatchObject({
      code: "conflicting_input",
      param: "context",
    });
    await expect(
      client.review({
        text: "Draft.",
        excludeSources: Array.from({ length: 21 }, (_, i) => `d${i}.com`),
      }),
    ).rejects.toMatchObject({
      code: "invalid_argument",
      param: "excludeSources",
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("getReview() and reviewAndWait()", () => {
  it("getReview sends triage and run_id filters and validates triage values", async () => {
    const urls: string[] = [];
    const fetch = vi.fn(async (url: string | URL | Request) => {
      urls.push(String(url));
      return jsonResponse(makeReview());
    }) as unknown as typeof globalThis.fetch;

    const client = new Lenz({ apiKey: "lenz_t", fetch });
    const rev = await client.getReview("rev_1", { triage: ["fix", "review"], runId: "run_2" });
    expect(urls[0]).toBe(
      "https://lenz.io/api/v1/reviews/rev_1?triage=fix&triage=review&run_id=run_2",
    );
    expect(rev.findings.filter(isFlagged)).toHaveLength(2);

    await expect(
      client.getReview("rev_1", { triage: ["bogus" as unknown as "fix"] }),
    ).rejects.toBeInstanceOf(LenzValidationError);
  });

  it("reviewAndWait polls until completed, calls onUpdate on changes, and handles transient 5xx", async () => {
    vi.useFakeTimers();
    const responses = [
      jsonResponse({ review_id: "rev_1", status: "queued" }, 202),
      jsonResponse(
        makeReview({ status: "running", result: null, poll_after_seconds: 5, findings: [] }),
      ),
      jsonResponse({ detail: "temporary 503" }, 503),
      jsonResponse(makeReview()),
    ];
    const fetch = vi.fn(async () => responses.shift()!) as unknown as typeof globalThis.fetch;
    const updates: string[] = [];

    const client = new Lenz({ apiKey: "lenz_t", fetch });
    const pending = client.reviewAndWait(
      { text: "Draft." },
      { timeoutMs: 60_000, onUpdate: (r) => updates.push(r.status) },
    );
    await vi.advanceTimersByTimeAsync(15_000);
    const result = await pending;
    expect(result.status).toBe("completed");
    expect(result.result).toBe("issues_found");
    expect(updates).toEqual(["running", "completed"]);
  });

  it("reviewAndWait throws ReviewFailedError on failed/cancelled, ReviewTimeoutError on deadline, and LenzInvalidResponseError on malformed terminal body", async () => {
    const failedClient = new Lenz({
      apiKey: "lenz_t",
      fetch: async (_url, init) => {
        if (init?.method === "POST")
          return jsonResponse({ review_id: "rev_f", status: "queued" }, 202);
        return jsonResponse(
          makeReview({
            review_id: "rev_f",
            status: "failed",
            result: "unchecked",
            findings: [],
            failure: {
              code: "no_checkable_claim",
              detail: "No statements found.",
              failure_class: "invalid_input",
              retryable: false,
              hint: "Provide factual prose.",
              docs_url: "https://lenz.io/docs/errors",
            },
          }),
        );
      },
    });
    const failedErr = (await failedClient
      .reviewAndWait({ text: "Hello!" })
      .catch((e: unknown) => e)) as ReviewFailedError;
    expect(failedErr).toBeInstanceOf(ReviewFailedError);
    expect(failedErr.code).toBe("no_checkable_claim");
    expect(failedErr.hint).toBe("Provide factual prose.");

    const timeoutClient = new Lenz({
      apiKey: "lenz_t",
      fetch: async (_url, init) => {
        if (init?.method === "POST")
          return jsonResponse({ review_id: "rev_t", status: "queued" }, 202);
        return jsonResponse(makeReview({ review_id: "rev_t", status: "running", result: null }));
      },
    });
    const toErr = (await timeoutClient
      .reviewAndWait({ text: "Draft." }, { timeoutMs: 0 })
      .catch((e: unknown) => e)) as ReviewTimeoutError;
    expect(toErr).toBeInstanceOf(ReviewTimeoutError);
    expect(toErr.reviewId).toBe("rev_t");
    expect(toErr.partial?.status).toBe("running");

    const malformedClient = new Lenz({
      apiKey: "lenz_t",
      fetch: async (_url, init) => {
        if (init?.method === "POST")
          return jsonResponse({ review_id: "rev_m", status: "queued" }, 202);
        return jsonResponse({ review_id: "rev_m", status: "completed" }); // missing findings[]
      },
    });
    await expect(malformedClient.reviewAndWait({ text: "Draft." })).rejects.toBeInstanceOf(
      LenzInvalidResponseError,
    );
  });
});

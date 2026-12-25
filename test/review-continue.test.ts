/**
 * Review continuation API tests:
 * - `POST /api/v1/reviews/{review_id}/continue` (`continueReview` & `continueReviewAndWait`)
 * - `GET /api/v1/reviews/{review_id}?run_id=` (`getReview`)
 * - `POST /api/v1/reviews/{review_id}/cancel?run_id=` (`cancelReview`)
 * - `item_id` on `Finding` and `UncheckedItem` across all 6 verifiers
 * - `continuation` and `pending_verifiers` on reviews
 * - `review.continuation.completed` / `failed` / `cancelled` webhooks & `isEvent` narrowing
 */

import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  API_VERSION,
  Lenz,
  LenzAbortError,
  LenzError,
  LenzGoneError,
  LenzInvalidResponseError,
  LenzValidationError,
  LenzWebhooks,
  ReviewTimeoutError,
  isEvent,
  type CheckItemInput,
  type Finding,
  type ReviewContinuation,
  type ReviewContinuationCompleted,
  type ReviewContinuationFailed,
  type ReviewContinuationCancelled,
  type ReviewContinueAccepted,
  type ReviewFull,
  type UncheckedItem,
} from "../src/index.js";

const SECRET = "whsec_cont_test_secret";

function sign(body: string | Buffer): string {
  return `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;
}

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "X-Lenz-API-Version": API_VERSION,
      ...extraHeaders,
    },
  });
}

function makeFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    item_id: "itm_fact_1",
    index: 0,
    review_index: 0,
    verifier: "fact",
    status: "completed",
    triage: "ok",
    is_issue: false,
    statement: "Water boils at 100 degrees Celsius at sea level.",
    positions: [{ start: 0, end: 46, text: "Water boils at 100 degrees Celsius at sea level." }],
    verdict: "Accurate",
    confidence: "high",
    rationale: "Standard atmospheric boiling point of water is 100°C.",
    suggestion: null,
    fact: { sources: [{ title: "NIST", url: "https://nist.gov", source_name: "NIST" }], url: null },
    citation: null,
    failure: null,
    ...overrides,
  };
}

function makeContinuation(overrides: Partial<ReviewContinuation> = {}): ReviewContinuation {
  return {
    run_id: "run_cont_1",
    status: "queued",
    progress: { total: 3, completed: 0, failed: 0, remaining: 3 },
    credits: { charged: 0 },
    failure: null,
    ...overrides,
  };
}

function makeReview(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    review_id: "rev_cont_test",
    view: "full",
    status: "completed",
    result: "clean",
    outcome: "clean",
    created_at: "2026-12-25T10:00:00Z",
    completed_at: "2026-12-25T10:01:00Z",
    language: "en",
    policy: {
      verdicts: ["False", "Mostly False", "Mixed", "No Public Record"],
      confidence: ["low"],
      max_verifications: 5,
      max_assessments: 30,
      max_checks: 2,
      max_citations: null,
      suggest_edits: false,
    },
    summary: {
      claims_selected: 2,
      claims_found: 5,
      claim_limit: 2,
      claim_limit_exceeded: true,
      input_truncated: false,
      assessments: { completed: 2, failed: 0 },
      verifications: { planned: 0, completed: 0, failed: 0 },
      issues: 0,
    },
    stats: {
      triage: { fix: 0, review: 0, ok: 2, not_checked: 0 },
      completed: 2,
      checked: 2,
      issues: 0,
      failed: 0,
      unchecked: 3,
      sources: 4,
      domains: 3,
    },
    warnings: [],
    credits: { charged: 2 },
    poll_after_seconds: null,
    findings: [makeFinding()],
    issues: [],
    failures: [],
    claims: [],
    citations: [],
    citation_issues: [],
    citation_failures: [],
    unchecked: [
      {
        item_id: "itm_u_fact",
        verifier: "fact",
        index: 1,
        statement: "Unchecked fact statement.",
        citation: null,
        positions: [{ start: 50, end: 75, text: "Unchecked fact statement." }],
      },
      {
        item_id: "itm_u_math",
        verifier: "math",
        index: null,
        statement: "Total equals 105%.",
        citation: null,
        positions: [],
      },
      {
        item_id: "itm_u_ref",
        verifier: "reference",
        index: null,
        statement: "See Section 9.",
        citation: null,
        positions: [],
      },
    ],
    continuation: null,
    pending_verifiers: ["logic"],
    failure: null,
    ...overrides,
  };
}

describe("continueReview", () => {
  it("sends POST /reviews/{review_id}/continue with empty body and Idempotency-Key by default and handles 202 Accepted", async () => {
    const calls: Array<{ url: string; method: string; headers: Headers; body: unknown }> = [];
    const acceptedBody: ReviewContinueAccepted = {
      review_id: "rev_cont_test",
      continuation: makeContinuation({ run_id: "run_99", status: "queued" }),
      poll_after_seconds: 5,
    };
    const client = new Lenz({
      apiKey: "lenz_test",
      fetch: async (input, init) => {
        calls.push({
          url: String(input),
          method: init?.method ?? "GET",
          headers: new Headers(init?.headers),
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        });
        return jsonResponse(acceptedBody, 202, {
          Location: "/api/v1/reviews/rev_cont_test",
          "Retry-After": "5",
        });
      },
    });

    const res = await client.continueReview("rev_cont_test");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url).toBe("https://lenz.io/api/v1/reviews/rev_cont_test/continue");
    expect(calls[0]!.body).toEqual({});
    expect(calls[0]!.headers.get("Idempotency-Key")).toMatch(/^[0-9a-f]{32}$/i);

    expect(res.httpStatus).toBe(202);
    expect(res.headers?.["location"]).toBe("/api/v1/reviews/rev_cont_test");
    expect(res.headers?.["retry-after"]).toBe("5");
    expect("findings" in res).toBe(false);
    if (!("findings" in res)) {
      expect(res.review_id).toBe("rev_cont_test");
      expect(res.continuation.run_id).toBe("run_99");
      expect(res.continuation.status).toBe("queued");
      expect(res.poll_after_seconds).toBe(5);
      expect(res.settledByConflict).toBe(false);
    }
    expect(res.raw).toEqual(acceptedBody);
  });

  it("handles 200 OK full ReviewFull when nothing eligible remains and supports legacyAliases: false", async () => {
    const reviewBody = makeReview({
      unchecked: [],
      pending_verifiers: [],
      credits: { charged: 2 },
    });
    for (const legacyAliases of [true, false]) {
      const client = new Lenz({
        apiKey: "lenz_test",
        legacyAliases,
        fetch: async () => jsonResponse(reviewBody, 200, { "Idempotent-Replayed": "true" }),
      });

      const res = await client.continueReview("rev_cont_test", { idempotencyKey: "k-noop" });
      expect(res.httpStatus).toBe(200);
      expect(res.idempotentReplayed).toBe(true);
      expect("findings" in res).toBe(true);
      if ("findings" in res) {
        expect(res.review_id).toBe("rev_cont_test");
        expect(res.findings[0]?.item_id).toBe("itm_fact_1");
        expect(res.unchecked).toEqual([]);
        expect(res.pending_verifiers).toEqual([]);
      }
      expect(res.raw).toEqual(reviewBody);
    }
  });

  it("fills omitted progress counters with 0 when legacyAliases is enabled while keeping raw untouched", async () => {
    const sparseBody = {
      review_id: "rev_cont_test",
      continuation: {
        run_id: "run_sparse",
        status: "queued",
        progress: {},
        credits: { charged: 0 },
      },
      poll_after_seconds: 5,
    };

    const aliased = new Lenz({
      apiKey: "lenz_test",
      fetch: async () => jsonResponse(sparseBody, 202),
    });
    const resAliased = await aliased.continueReview("rev_cont_test");
    if (!("findings" in resAliased)) {
      expect(resAliased.continuation.progress).toEqual({
        total: 0,
        completed: 0,
        failed: 0,
        remaining: 0,
      });
    }
    expect(resAliased.raw).toEqual(sparseBody);

    const rawClient = new Lenz({
      apiKey: "lenz_test",
      legacyAliases: false,
      fetch: async () => jsonResponse(sparseBody, 202),
    });
    const resRaw = await rawClient.continueReview("rev_cont_test");
    if (!("findings" in resRaw)) {
      expect(resRaw.continuation.progress).toEqual({});
    }
  });

  it("serializes itemIds / verifiers / maxChecks / idempotencyKey and snake_case aliases", async () => {
    const bodies: unknown[] = [];
    const keys: Array<string | null> = [];
    const accepted = (runId: string) =>
      jsonResponse(
        {
          review_id: "rev_cont_test",
          continuation: makeContinuation({ run_id: runId }),
          poll_after_seconds: 5,
        },
        202,
      );

    const client = new Lenz({
      apiKey: "lenz_test",
      fetch: async (_input, init) => {
        bodies.push(JSON.parse(String(init?.body)));
        keys.push(new Headers(init?.headers).get("Idempotency-Key"));
        return accepted(`run_${bodies.length}`);
      },
    });

    await client.continueReview("rev_cont_test", {
      itemIds: [" itm_1 ", "itm_2"],
      maxChecks: 10,
      idempotencyKey: "custom-key-1",
    });
    await client.continueReview("rev_cont_test", {
      verifiers: ["fact", "citation", "math", "visual", "logic", "reference", "fact"],
      max_checks: 5,
      idempotency: false,
    });
    await client.continueReview("rev_cont_test", {
      item_ids: ["itm_3"],
      idempotency_key: "custom-key-3",
    });

    expect(bodies).toEqual([
      { item_ids: ["itm_1", "itm_2"], max_checks: 10 },
      { verifiers: ["fact", "citation", "math", "visual", "logic", "reference"], max_checks: 5 },
      { item_ids: ["itm_3"] },
    ]);
    expect(keys).toEqual(["custom-key-1", null, "custom-key-3"]);
  });

  it("validates options client-side before sending any request (including 200-item cap)", async () => {
    const fetchSpy = vi.fn();
    const client = new Lenz({ apiKey: "lenz_test", fetch: fetchSpy });

    await expect(
      client.continueReview("rev_cont_test", { itemIds: ["itm_1"], verifiers: ["fact"] }),
    ).rejects.toMatchObject({
      code: "conflicting_input",
      param: "itemIds",
    });

    await expect(client.continueReview("rev_cont_test", { maxChecks: 0 })).rejects.toMatchObject({
      code: "invalid_argument",
      param: "maxChecks",
    });

    await expect(client.continueReview("rev_cont_test", { maxChecks: 1.5 })).rejects.toBeInstanceOf(
      LenzValidationError,
    );

    await expect(client.continueReview("rev_cont_test", { itemIds: [] })).rejects.toMatchObject({
      code: "invalid_argument",
      param: "itemIds",
    });

    const tooManyIds = Array.from({ length: 201 }, (_, i) => `itm_${i}`);
    await expect(
      client.continueReview("rev_cont_test", { itemIds: tooManyIds }),
    ).rejects.toMatchObject({
      code: "invalid_argument",
      param: "itemIds",
    });

    await expect(client.continueReview("rev_cont_test", { itemIds: ["  "] })).rejects.toMatchObject(
      {
        code: "invalid_argument",
        param: "itemIds[0]",
      },
    );

    await expect(
      client.continueReview("rev_cont_test", { itemIds: ["itm_1"], item_ids: ["itm_2"] }),
    ).rejects.toMatchObject({
      code: "conflicting_input",
      param: "itemIds",
    });

    await expect(
      client.continueReview("rev_cont_test", { maxChecks: 2, max_checks: 3 }),
    ).rejects.toMatchObject({
      code: "conflicting_input",
      param: "maxChecks",
    });

    await expect(
      client.continueReview("rev_cont_test", { idempotencyKey: "a", idempotency_key: "b" }),
    ).rejects.toMatchObject({
      code: "conflicting_input",
      param: "idempotencyKey",
    });

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("settles 409 idempotency_conflict carrying run_id as a conflictReceipt, throws 409 without run_id, throws 409 review_running, and maps 410 content_expired to LenzGoneError with accurate fix", async () => {
    const clientConflict = new Lenz({
      apiKey: "lenz_test",
      fetch: async () =>
        jsonResponse(
          {
            detail: "Idempotency key is already in flight.",
            code: "idempotency_conflict",
            review_id: "rev_cont_test",
            run_id: "run_existing",
          },
          409,
        ),
    });

    const settled = await clientConflict.continueReview("rev_cont_test", {
      idempotencyKey: "k-dup",
    });
    expect("findings" in settled).toBe(false);
    if (!("findings" in settled)) {
      expect(settled.settledByConflict).toBe(true);
      expect(settled.httpStatus).toBe(409);
      expect(settled.continuation.run_id).toBe("run_existing");
    }

    const clientConflictNoRunId = new Lenz({
      apiKey: "lenz_test",
      maxRetries: 0,
      fetch: async () =>
        jsonResponse(
          {
            detail: "Idempotency key is already in flight.",
            code: "idempotency_conflict",
            review_id: "rev_cont_test",
          },
          409,
        ),
    });

    await expect(
      clientConflictNoRunId.continueReview("rev_cont_test", { idempotencyKey: "k-dup-2" }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "idempotency_conflict",
    });

    const clientRunning = new Lenz({
      apiKey: "lenz_test",
      fetch: async () =>
        jsonResponse(
          {
            detail: "A continuation is already running on this review.",
            code: "review_running",
            review_id: "rev_cont_test",
            run_id: "run_active",
          },
          409,
        ),
    });

    let runningErr: unknown;
    try {
      await clientRunning.continueReview("rev_cont_test");
    } catch (e) {
      runningErr = e;
    }
    expect(runningErr).toBeInstanceOf(LenzError);
    expect((runningErr as LenzError).statusCode).toBe(409);
    expect((runningErr as LenzError).code).toBe("review_running");
    expect((runningErr as LenzError).body?.["run_id"]).toBe("run_active");

    const clientExpired = new Lenz({
      apiKey: "lenz_test",
      maxRetries: 0,
      fetch: async () =>
        jsonResponse(
          {
            detail: "Review content expired and can no longer be continued.",
            code: "content_expired",
          },
          410,
        ),
    });

    let caught: unknown;
    try {
      await clientExpired.continueReview("rev_cont_test");
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(LenzGoneError);
    expect((caught as LenzGoneError).statusCode).toBe(410);
    expect((caught as LenzGoneError).code).toBe("content_expired");
    expect((caught as LenzGoneError).retryable).toBe(false);
    expect((caught as LenzGoneError).fix).toMatch(/new review/i);
    expect((caught as LenzGoneError).fix).not.toMatch(/certificate/i);
  });

  it("throws LenzInvalidResponseError preserving idempotencyKey on a malformed 2xx response or legacy review missing findings", async () => {
    const clientMalformed = new Lenz({
      apiKey: "lenz_test",
      fetch: async () => jsonResponse({ review_id: "rev_cont_test", unexpected: true }, 202),
    });
    let malformedErr: unknown;
    try {
      await clientMalformed.continueReview("rev_cont_test", { idempotencyKey: "k-malformed" });
    } catch (err) {
      malformedErr = err;
    }
    expect(malformedErr).toBeInstanceOf(LenzInvalidResponseError);
    expect((malformedErr as LenzInvalidResponseError).idempotencyKey).toBe("k-malformed");

    const legacyNoFindings = makeReview();
    delete legacyNoFindings["findings"];
    const clientLegacyNoFindings = new Lenz({
      apiKey: "lenz_test",
      fetch: async () => jsonResponse(legacyNoFindings, 200),
    });
    await expect(clientLegacyNoFindings.continueReview("rev_cont_test")).rejects.toBeInstanceOf(
      LenzInvalidResponseError,
    );
  });
});

describe("continueReviewAndWait", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns immediately on 200 OK without polling and fires onUpdate once", async () => {
    const urls: string[] = [];
    const updates: ReviewFull[] = [];
    const client = new Lenz({
      apiKey: "lenz_test",
      fetch: async (input) => {
        urls.push(String(input));
        return jsonResponse(makeReview({ unchecked: [], pending_verifiers: [] }), 200);
      },
    });

    const res = await client.continueReviewAndWait("rev_cont_test", {
      onUpdate: (r) => updates.push(r),
    });
    expect(urls).toEqual(["https://lenz.io/api/v1/reviews/rev_cont_test/continue"]);
    expect(updates).toHaveLength(1);
    expect(res.review_id).toBe("rev_cont_test");
    expect(res.httpStatus).toBe(200);
  });

  it("polls GET /reviews/{review_id}?run_id={run_id} on 202 until continuation.status is completed, retrying past a stale poll naming a different run", async () => {
    const requests: Array<{ method: string; url: string }> = [];
    const updates: string[] = [];
    const replies = [
      jsonResponse(
        {
          review_id: "rev_cont_test",
          continuation: makeContinuation({ run_id: "run_poll_1", status: "queued" }),
          poll_after_seconds: 5,
        },
        202,
        { "Idempotent-Replayed": "true" },
      ),
      // Stale poll reporting a DIFFERENT earlier completed continuation run: must retry, NOT throw!
      jsonResponse(
        makeReview({
          status: "completed",
          poll_after_seconds: 5,
          continuation: makeContinuation({
            run_id: "run_older_0",
            status: "completed",
            progress: { total: 1, completed: 1, failed: 0, remaining: 0 },
            credits: { charged: 1 },
          }),
        }),
      ),
      jsonResponse(
        makeReview({
          status: "completed",
          poll_after_seconds: 5,
          continuation: makeContinuation({
            run_id: "run_poll_1",
            status: "running",
            progress: { total: 2, completed: 1, failed: 0, remaining: 1 },
            credits: { charged: 1 },
          }),
        }),
      ),
      jsonResponse(
        makeReview({
          status: "completed",
          poll_after_seconds: null,
          findings: [
            makeFinding({ item_id: "itm_fact_1", index: 0 }),
            makeFinding({
              item_id: "itm_u_fact",
              index: 1,
              statement: "Unchecked fact statement.",
            }),
          ],
          unchecked: [],
          pending_verifiers: [],
          continuation: makeContinuation({
            run_id: "run_poll_1",
            status: "completed",
            progress: { total: 2, completed: 2, failed: 0, remaining: 0 },
            credits: { charged: 2 },
          }),
        }),
      ),
    ];

    const client = new Lenz({
      apiKey: "lenz_test",
      fetch: async (input, init) => {
        requests.push({ method: init?.method ?? "GET", url: String(input) });
        return replies.shift()!;
      },
    });

    const pending = client.continueReviewAndWait("rev_cont_test", {
      itemIds: ["itm_u_fact"],
      onUpdate: (r) => updates.push(r.continuation?.status ?? "none"),
    });
    await vi.advanceTimersByTimeAsync(20_000);
    const final = await pending;

    expect(requests).toEqual([
      { method: "POST", url: "https://lenz.io/api/v1/reviews/rev_cont_test/continue" },
      { method: "GET", url: "https://lenz.io/api/v1/reviews/rev_cont_test?run_id=run_poll_1" },
      { method: "GET", url: "https://lenz.io/api/v1/reviews/rev_cont_test?run_id=run_poll_1" },
      { method: "GET", url: "https://lenz.io/api/v1/reviews/rev_cont_test?run_id=run_poll_1" },
    ]);
    expect(updates).toEqual(["running", "completed"]);
    expect(final.continuation?.status).toBe("completed");
    expect(final.findings).toHaveLength(2);
    expect(final.idempotentReplayed).toBe(true);
  });

  it("returns the final ReviewFull (without throwing) when continuation.status ends failed or cancelled", async () => {
    for (const terminal of ["failed", "cancelled"] as const) {
      const replies = [
        jsonResponse(
          {
            review_id: "rev_cont_test",
            continuation: makeContinuation({ run_id: `run_${terminal}`, status: "queued" }),
            poll_after_seconds: 5,
          },
          202,
        ),
        jsonResponse(
          makeReview({
            status: "completed",
            poll_after_seconds: null,
            continuation: makeContinuation({
              run_id: `run_${terminal}`,
              status: terminal,
              progress: {
                total: 3,
                completed: 1,
                failed: terminal === "failed" ? 2 : 0,
                remaining: 0,
              },
              credits: { charged: 1 },
              failure:
                terminal === "failed"
                  ? {
                      code: "insufficient_credits",
                      detail: "Out of checks.",
                      failure_reason: "insufficient_credits",
                      failure_class: "invalid_input",
                      retryable: false,
                      hint: "Top up your balance.",
                      docs_url: "https://lenz.io/docs/errors",
                    }
                  : null,
            }),
          }),
        ),
      ];
      const client = new Lenz({
        apiKey: "lenz_test",
        fetch: async () => replies.shift()!,
      });

      const final = await client.continueReviewAndWait("rev_cont_test");
      expect(final.status).toBe("completed");
      expect(final.continuation?.status).toBe(terminal);
      if (terminal === "failed") {
        expect(final.continuation?.failure?.code).toBe("insufficient_credits");
      }
    }
  });

  it("throws ReviewTimeoutError with runId and continuation-specific recovery instructions even when partial is null", async () => {
    const client = new Lenz({
      apiKey: "lenz_test",
      fetch: async (_input, init) => {
        if (init?.method === "POST") {
          return jsonResponse(
            {
              review_id: "rev_cont_test",
              continuation: makeContinuation({ run_id: "run_slow", status: "queued" }),
              poll_after_seconds: 5,
            },
            202,
          );
        }
        return jsonResponse({ detail: "Temporary gateway error" }, 503);
      },
    });

    const pending = client.continueReviewAndWait("rev_cont_test", { timeoutMs: 8_000 });
    const settled = pending.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(20_000);
    const err = await settled;

    expect(err).toBeInstanceOf(ReviewTimeoutError);
    const timeoutErr = err as ReviewTimeoutError;
    expect(timeoutErr.reviewId).toBe("rev_cont_test");
    expect(timeoutErr.runId).toBe("run_slow");
    expect(timeoutErr.partial).toBeNull();
    expect(timeoutErr.message).toContain("run_slow");
    expect(timeoutErr.fix).toContain("runId: 'run_slow'");
    expect(timeoutErr.fix).toContain("review.continuation.completed");
  });

  it("aborts with LenzAbortError carrying reviewId + runId, and cancels ONLY that run when cancelOnAbort is true", async () => {
    const requests: Array<{ method: string; url: string }> = [];
    const controller = new AbortController();

    const client = new Lenz({
      apiKey: "lenz_test",
      fetch: async (input, init) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        requests.push({ method, url });
        if (method === "POST" && url.endsWith("/continue")) {
          return jsonResponse(
            {
              review_id: "rev_cont_test",
              continuation: makeContinuation({ run_id: "run_abort_me", status: "queued" }),
              poll_after_seconds: 5,
            },
            202,
          );
        }
        if (method === "POST" && url.includes("/cancel")) {
          return jsonResponse(
            makeReview({
              status: "completed",
              continuation: makeContinuation({ run_id: "run_abort_me", status: "cancelled" }),
            }),
          );
        }
        setTimeout(() => controller.abort(new Error("caller disconnected")), 1000);
        return jsonResponse(
          makeReview({
            poll_after_seconds: 5,
            continuation: makeContinuation({ run_id: "run_abort_me", status: "running" }),
          }),
        );
      },
    });

    const pending = client.continueReviewAndWait("rev_cont_test", {
      signal: controller.signal,
      cancelOnAbort: true,
    });
    const settled = pending.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(10_000);
    const err = await settled;

    expect(err).toBeInstanceOf(LenzAbortError);
    expect((err as LenzAbortError).reviewId).toBe("rev_cont_test");
    expect((err as LenzAbortError).runId).toBe("run_abort_me");
    expect(requests).toEqual([
      { method: "POST", url: "https://lenz.io/api/v1/reviews/rev_cont_test/continue" },
      { method: "GET", url: "https://lenz.io/api/v1/reviews/rev_cont_test?run_id=run_abort_me" },
      {
        method: "POST",
        url: "https://lenz.io/api/v1/reviews/rev_cont_test/cancel?run_id=run_abort_me",
      },
    ]);
  });

  it("does not send cancelOnAbort if continuation already ended before abort in onUpdate, and warns without throwing if cancel fails", async () => {
    const requests1: string[] = [];
    const controller1 = new AbortController();
    const client1 = new Lenz({
      apiKey: "lenz_test",
      fetch: async (input, init) => {
        requests1.push(`${init?.method ?? "GET"} ${String(input)}`);
        if (init?.method === "POST") {
          return jsonResponse(
            {
              review_id: "rev_cont_test",
              continuation: makeContinuation({ run_id: "run_done", status: "queued" }),
              poll_after_seconds: 5,
            },
            202,
          );
        }
        return jsonResponse(
          makeReview({
            continuation: makeContinuation({ run_id: "run_done", status: "completed" }),
          }),
        );
      },
    });

    await expect(
      client1.continueReviewAndWait("rev_cont_test", {
        signal: controller1.signal,
        cancelOnAbort: true,
        onUpdate: () => controller1.abort(),
      }),
    ).rejects.toBeInstanceOf(LenzAbortError);
    expect(requests1.some((r) => r.includes("/cancel"))).toBe(false);

    const warn = vi.fn();
    const controller2 = new AbortController();
    const client2 = new Lenz({
      apiKey: "lenz_test",
      logger: { debug: vi.fn(), info: vi.fn(), warn },
      fetch: async (input, init) => {
        const url = String(input);
        if (init?.method === "POST" && url.endsWith("/continue")) {
          return jsonResponse(
            {
              review_id: "rev_cont_test",
              continuation: makeContinuation({ run_id: "run_fail_cancel", status: "queued" }),
              poll_after_seconds: 5,
            },
            202,
          );
        }
        if (init?.method === "POST" && url.includes("/cancel")) {
          return jsonResponse({ detail: "Server error" }, 500);
        }
        setTimeout(() => controller2.abort(), 500);
        return jsonResponse(
          makeReview({
            poll_after_seconds: 5,
            continuation: makeContinuation({ run_id: "run_fail_cancel", status: "running" }),
          }),
        );
      },
    });

    const pending = client2.continueReviewAndWait("rev_cont_test", {
      signal: controller2.signal,
      cancelOnAbort: true,
    });
    const settled = pending.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await settled).toBeInstanceOf(LenzAbortError);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("scopes parent reviewAndWait cancelOnAbort with ?run_id={reviewId} so newer continuations are unaffected", async () => {
    const requests: Array<{ method: string; url: string }> = [];
    const controller = new AbortController();

    const client = new Lenz({
      apiKey: "lenz_test",
      fetch: async (input, init) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        requests.push({ method, url });
        if (method === "POST" && url.endsWith("/review")) {
          return jsonResponse({ review_id: "rev_parent", status: "queued" }, 202);
        }
        if (method === "POST" && url.includes("/cancel")) {
          return jsonResponse(makeReview({ review_id: "rev_parent", status: "cancelled" }));
        }
        setTimeout(() => controller.abort(), 500);
        return jsonResponse(
          makeReview({ review_id: "rev_parent", status: "running", poll_after_seconds: 5 }),
        );
      },
    });

    const pending = client.reviewAndWait(
      { text: "Some draft." },
      { signal: controller.signal, cancelOnAbort: true },
    );
    const settled = pending.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await settled).toBeInstanceOf(LenzAbortError);
    expect(requests[requests.length - 1]).toEqual({
      method: "POST",
      url: "https://lenz.io/api/v1/reviews/rev_parent/cancel?run_id=rev_parent",
    });
  });
});

describe("getReview and cancelReview with runId, item_id, and six-verifier unchecked", () => {
  it("passes run_id query param on getReview and exposes continuation, pending_verifiers, and item_id across all 6 verifiers", async () => {
    const urls: string[] = [];
    const sixUnchecked: UncheckedItem[] = [
      {
        item_id: "itm_1",
        verifier: "fact",
        index: 0,
        statement: "s1",
        citation: null,
        positions: [],
      },
      {
        item_id: "itm_2",
        verifier: "citation",
        index: 1,
        statement: "s2",
        citation: "https://example.com",
        positions: [],
      },
      {
        item_id: "itm_3",
        verifier: "math",
        index: null,
        statement: "s3",
        citation: null,
        positions: [],
      },
      {
        item_id: "itm_4",
        verifier: "visual",
        index: null,
        statement: "s4",
        citation: "Figure 1",
        positions: [],
      },
      {
        item_id: "itm_5",
        verifier: "logic",
        index: null,
        statement: "s5",
        citation: null,
        positions: [],
      },
      {
        item_id: "itm_6",
        verifier: "reference",
        index: null,
        statement: "s6",
        citation: null,
        positions: [],
      },
    ];
    const client = new Lenz({
      apiKey: "lenz_test",
      fetch: async (input) => {
        urls.push(String(input));
        return jsonResponse(
          makeReview({
            unchecked: sixUnchecked,
            pending_verifiers: ["math", "reference"],
            continuation: makeContinuation({ run_id: "run_hist_2", status: "completed" }),
          }),
        );
      },
    });

    const review = await client.getReview("rev_cont_test", {
      runId: "run_hist_2",
      triage: ["fix", "review"],
    });
    expect(urls).toEqual([
      "https://lenz.io/api/v1/reviews/rev_cont_test?triage=fix&triage=review&run_id=run_hist_2",
    ]);
    expect(review.continuation?.run_id).toBe("run_hist_2");
    expect(review.pending_verifiers).toEqual(["math", "reference"]);
    expect(review.findings[0]?.item_id).toBe("itm_fact_1");
    expect(review.unchecked?.map((u) => [u.verifier, u.item_id])).toEqual([
      ["fact", "itm_1"],
      ["citation", "itm_2"],
      ["math", "itm_3"],
      ["visual", "itm_4"],
      ["logic", "itm_5"],
      ["reference", "itm_6"],
    ]);
  });

  it("rejects non-checkable or null-index UncheckedItem rows on check() with guidance pointing to continueReview", async () => {
    const fetchSpy = vi.fn();
    const client = new Lenz({ apiKey: "lenz_test", fetch: fetchSpy });

    const mathUnchecked: UncheckedItem = {
      item_id: "itm_m",
      verifier: "math",
      index: null,
      statement: "Total equals 105%.",
      citation: null,
      positions: [],
    };
    const nullIndexFact: UncheckedItem = {
      item_id: "itm_f",
      verifier: "fact",
      index: null,
      statement: "Revenue doubled.",
      citation: null,
      positions: [],
    };

    // Compile-time guards: math/logic and null-index UncheckedItems are excluded from CheckItemInput.
    // @ts-expect-error math UncheckedItem is excluded from CheckItemInput
    const invalidMath: CheckItemInput = mathUnchecked;
    // @ts-expect-error fact UncheckedItem without numeric index is excluded from CheckItemInput
    const invalidNullIndex: CheckItemInput = nullIndexFact;
    expect([invalidMath, invalidNullIndex]).toHaveLength(2);

    await expect(
      client.check({
        verifier: "math",
        reviewId: "rev_cont_test",
        items: [mathUnchecked as unknown as CheckItemInput],
      }),
    ).rejects.toThrow(/continueReview/);

    await expect(
      client.check({
        verifier: "fact",
        reviewId: "rev_cont_test",
        items: [nullIndexFact as unknown as CheckItemInput],
      }),
    ).rejects.toThrow(/continueReview/);

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("passes run_id query param on cancelReview and preserves parent status", async () => {
    const urls: string[] = [];
    const client = new Lenz({
      apiKey: "lenz_test",
      fetch: async (input) => {
        urls.push(String(input));
        return jsonResponse(
          makeReview({
            status: "completed",
            continuation: makeContinuation({ run_id: "run_stop_1", status: "cancelled" }),
          }),
        );
      },
    });

    const cancelled = await client.cancelReview("rev_cont_test", { runId: "run_stop_1" });
    expect(urls).toEqual(["https://lenz.io/api/v1/reviews/rev_cont_test/cancel?run_id=run_stop_1"]);
    expect(cancelled.status).toBe("completed");
    expect(cancelled.continuation?.status).toBe("cancelled");
  });

  it("validates blank and conflicting runId on getReview and cancelReview", async () => {
    const fetchSpy = vi.fn();
    const client = new Lenz({ apiKey: "lenz_test", fetch: fetchSpy });

    await expect(client.getReview("rev_cont_test", { runId: "   " })).rejects.toMatchObject({
      code: "invalid_argument",
      param: "runId",
    });
    await expect(
      client.getReview("rev_cont_test", { runId: "run_1", run_id: "run_2" }),
    ).rejects.toMatchObject({
      code: "conflicting_input",
      param: "runId",
    });
    await expect(client.cancelReview("rev_cont_test", { runId: "" })).rejects.toMatchObject({
      code: "invalid_argument",
      param: "runId",
    });
    await expect(
      client.cancelReview("rev_cont_test", { runId: "run_1", run_id: "run_2" }),
    ).rejects.toMatchObject({
      code: "conflicting_input",
      param: "runId",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("review.continuation.* webhooks", () => {
  const hooks = new LenzWebhooks({ secret: SECRET });

  function makeContinuationWebhook(
    status: "completed" | "failed" | "cancelled",
    overrides: Record<string, unknown> = {},
  ): string {
    const continuation = makeContinuation({
      run_id: "run_wh_1",
      status,
      progress: {
        total: 3,
        completed: status === "completed" ? 3 : 1,
        failed: status === "failed" ? 2 : 0,
        remaining: 0,
      },
      credits: { charged: status === "completed" ? 3 : 1 },
      failure:
        status === "failed"
          ? {
              code: "upstream_unavailable",
              detail: "Providers timed out.",
              failure_reason: "upstream_unavailable",
              failure_class: "upstream_unavailable",
              retryable: true,
              hint: "Retry later.",
              docs_url: "https://lenz.io/docs/errors",
            }
          : null,
    });
    return JSON.stringify({
      event: `review.continuation.${status}`,
      event_id: `evt_cont_${status}`,
      review_id: "rev_cont_test",
      run_id: "run_wh_1",
      status,
      continuation,
      review: makeReview({ status: "completed", continuation }),
      attempt: 1,
      delivered_at: new Date().toISOString(),
      ...overrides,
    });
  }

  it("parses and narrows review.continuation.completed, failed, and cancelled across parse, parseAsync, and unwrap", async () => {
    for (const status of ["completed", "failed", "cancelled"] as const) {
      const body = makeContinuationWebhook(status);
      const headers = { "X-Lenz-Signature": sign(body) };

      const syncEvt = hooks.parse(body, headers);
      const asyncEvt = await hooks.parseAsync(body, headers);
      const reqEvt = await hooks.unwrap(
        new Request("https://example.com/webhook", {
          method: "POST",
          headers,
          body,
        }),
      );

      for (const evt of [syncEvt, asyncEvt, reqEvt]) {
        const kind = `review.continuation.${status}` as const;
        expect(isEvent(evt, kind)).toBe(true);
        // Must NOT falsely narrow as a parent review.* event!
        expect(isEvent(evt, "review.completed")).toBe(false);
        expect(isEvent(evt, "review.failed")).toBe(false);
        expect(isEvent(evt, "review.cancelled")).toBe(false);

        if (isEvent(evt, "review.continuation.completed")) {
          const typed: ReviewContinuationCompleted = evt;
          expect(typed.reviewId).toBe("rev_cont_test");
          expect(typed.runId).toBe("run_wh_1");
          expect(typed.eventId).toBe("evt_cont_completed");
          expect(typed.continuation.progress.completed).toBe(3);
          expect(typed.review.findings[0]?.item_id).toBe("itm_fact_1");
        } else if (isEvent(evt, "review.continuation.failed")) {
          const typed: ReviewContinuationFailed = evt;
          expect(typed.runId).toBe("run_wh_1");
          expect(typed.continuation.failure?.code).toBe("upstream_unavailable");
          // Parent review remains completed even though continuation failed!
          expect(typed.review.status).toBe("completed");
        } else if (isEvent(evt, "review.continuation.cancelled")) {
          const typed: ReviewContinuationCancelled = evt;
          expect(typed.runId).toBe("run_wh_1");
          expect(typed.continuation.status).toBe("cancelled");
          expect(typed.review.status).toBe("completed");
        }
      }
    }
  });

  it("rejects malformed, missing-id, or status-mismatched review.continuation.* payloads in isEvent", () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      [
        "mismatched continuation.status",
        { continuation: makeContinuation({ run_id: "run_wh_1", status: "running" }) },
      ],
      ["mismatched top-level status", { status: "failed" }],
      ["mismatched run_id vs continuation.run_id", { run_id: "run_other" }],
      ["mismatched review_id vs review.review_id", { review_id: "rev_other" }],
      ["missing event_id", { event_id: undefined }],
      ["empty event_id", { event_id: "" }],
      ["non-string run_id object", { run_id: {} }],
      ["missing continuation object", { continuation: null }],
      ["missing review object", { review: null }],
    ];

    for (const [label, overrides] of cases) {
      const body = makeContinuationWebhook("completed", overrides);
      const evt = hooks.parse(body, { "X-Lenz-Signature": sign(body) });
      expect(isEvent(evt, "review.continuation.completed"), label).toBe(false);
    }
  });
});

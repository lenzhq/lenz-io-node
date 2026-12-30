import { describe, expect, it } from "vitest";

import {
  CheckFailedError,
  LenzAPIError,
  LenzAuthError,
  LenzError,
  LenzGoneError,
  LenzPipelineError,
  LenzQuotaExceededError,
  LenzRateLimitError,
  LenzUpstreamUnavailableError,
  LenzValidationError,
  ReviewFailedError,
  failureWillNotSucceedAgain,
  mapResponseToError,
} from "../src/errors.js";

function body(obj: Record<string, unknown>): string {
  return JSON.stringify(obj);
}

describe("mapResponseToError", () => {
  it("401 → LenzAuthError with requestId", () => {
    const e = mapResponseToError(401, body({ detail: "bad key" }), { "X-Request-ID": "rq1" });
    expect(e).toBeInstanceOf(LenzAuthError);
    expect(e.requestId).toBe("rq1");
    expect(e.docUrl).toContain("/docs/auth");
    expect(e.statusCode).toBe(401);
    expect(e.retryable).toBe(false);
  });

  it("403 → LenzAuthError", () => {
    expect(mapResponseToError(403, body({ detail: "forbidden" }), {})).toBeInstanceOf(
      LenzAuthError,
    );
  });

  it("402 → LenzQuotaExceededError with full envelope and derived remaining", () => {
    const e = mapResponseToError(
      402,
      body({
        detail: "No remaining checks.",
        code: "no_credits",
        upgrade_url: "https://lenz.io/plans",
        remaining: 0,
        credits_remaining: 4,
        cost: 10,
        requested: 10,
        resets_at: "2027-03-01T00:00:00+00:00",
      }),
      {},
    ) as LenzQuotaExceededError;
    expect(e).toBeInstanceOf(LenzQuotaExceededError);
    expect(e).not.toBeInstanceOf(LenzAuthError);
    expect(e.code).toBe("no_credits");
    expect(e.upgradeUrl).toBe("https://lenz.io/plans");
    expect(e.remaining).toBe(0);
    expect(e.creditBalance).toBe(4);
    expect(e.cost).toBe(10);
    expect(e.requested).toBe(10);
    expect(e.resetsAt).toBe("2027-03-01T00:00:00+00:00");
    expect("creditsRemaining" in e).toBe(false);
  });

  it("402 derives remaining from credits_remaining and cost when remaining is omitted", () => {
    const e = mapResponseToError(
      402,
      body({
        detail: "Insufficient checks.",
        code: "no_credits",
        credits_remaining: 3,
        cost: 5,
        requested: 5,
      }),
      {},
    ) as LenzQuotaExceededError;
    expect(e.remaining).toBe(3);
    expect(e.creditBalance).toBe(3);
    expect(e.cost).toBe(5);
  });

  it("402 leaves omitted/blank numeric fields null", () => {
    const e = mapResponseToError(
      402,
      body({ detail: "out", code: "no_credits", remaining: "  " }),
      {},
    ) as LenzQuotaExceededError;
    expect(e.remaining).toBeNull();
    expect(e.resetsAt).toBeNull();
    expect(e.requested).toBeNull();
    expect(e.creditBalance).toBeNull();
    expect(e.cost).toBeNull();
  });

  it("malformed code and upgrade_url do not stringify", () => {
    const e = mapResponseToError(
      402,
      body({ detail: "out", code: 42, upgrade_url: { a: 1 } }),
      {},
    ) as LenzQuotaExceededError;
    expect(e.code).toBe("");
    expect(e.upgradeUrl).toBe("");
  });

  it("422 → LenzValidationError with errors and page_unreadable hint", () => {
    const e = mapResponseToError(
      422,
      body({
        code: "validation_error",
        detail: "Validation failed",
        errors: [{ loc: ["text"], msg: "required", type: "missing" }],
      }),
      {},
    ) as LenzValidationError;
    expect(e).toBeInstanceOf(LenzValidationError);
    expect(e.errors).toHaveLength(1);

    const unreadable = mapResponseToError(
      422,
      body({ code: "page_unreadable", detail: "Could not read URL." }),
      {},
    );
    expect(unreadable).toBeInstanceOf(LenzValidationError);
    expect(unreadable.fix).toBe("Paste the page's text instead.");
  });

  it("429 → LenzRateLimitError reads Retry-After header and body retry_after", () => {
    const fromHeader = mapResponseToError(429, body({ detail: "slow down" }), {
      "Retry-After": "30",
    }) as LenzRateLimitError;
    expect(fromHeader).toBeInstanceOf(LenzRateLimitError);
    expect(fromHeader.retryAfter).toBe(30);
    expect(fromHeader.retryable).toBe(true);
    expect("resetInSeconds" in fromHeader).toBe(false);

    const fromBody = mapResponseToError(
      429,
      body({
        detail: "Daily limit reached.",
        code: "extract_daily_limit",
        limit: 1000,
        retry_after: 7200,
        upgrade_url: "https://lenz.io/plans",
      }),
      { "Retry-After": "" },
    ) as LenzRateLimitError;
    expect(fromBody.retryAfter).toBe(7200);
    expect(fromBody.limit).toBe(1000);
    expect(fromBody.upgradeUrl).toBe("https://lenz.io/plans");
  });

  it("410 purged / content_expired → LenzGoneError", () => {
    const purged = mapResponseToError(
      410,
      body({
        detail: "This review is no longer available.",
        code: "purged",
        purged_at: "2027-02-01T10:00:00+00:00",
      }),
      { "X-Request-ID": "rq_gone" },
    ) as LenzGoneError;
    expect(purged).toBeInstanceOf(LenzGoneError);
    expect(purged.purgedAt).toBe("2027-02-01T10:00:00+00:00");
    expect(purged.fix).not.toMatch(/retry/i);

    const expired = mapResponseToError(
      410,
      body({ detail: "Content expired.", code: "content_expired" }),
      {},
    ) as LenzGoneError;
    expect(expired).toBeInstanceOf(LenzGoneError);
    expect(expired.fix).toContain("Submit a new review instead");

    const plain410 = mapResponseToError(410, body({ code: "other" }), {});
    expect(plain410.constructor).toBe(LenzError);
  });

  it("409 retryable codes vs non-retryable 409", () => {
    const conflict = mapResponseToError(
      409,
      body({ code: "idempotency_conflict", detail: "In flight" }),
      {},
    );
    expect(conflict.retryable).toBe(true);

    const running = mapResponseToError(
      409,
      body({ code: "review_running", detail: "Already running" }),
      {},
    );
    expect(running.retryable).toBe(false);
  });

  it("503 upstream_unavailable / capacity → LenzUpstreamUnavailableError", () => {
    const e = mapResponseToError(
      503,
      body({ code: "capacity", detail: "At capacity", retry_after: 90 }),
      {},
    ) as LenzUpstreamUnavailableError;
    expect(e).toBeInstanceOf(LenzUpstreamUnavailableError);
    expect(e).toBeInstanceOf(LenzAPIError);
    expect(e.retryAfter).toBe(90);
  });

  it("5xx internal / retryable:false sets non-retryable fix", () => {
    const e = mapResponseToError(502, body({ code: "internal", detail: "Internal failure" }), {});
    expect(e).toBeInstanceOf(LenzAPIError);
    expect(e.retryable).toBe(false);
    expect(e.fix).toContain("contact support");
    expect(failureWillNotSucceedAgain(502, { code: "internal" })).toBe(true);
    expect(failureWillNotSucceedAgain(502, { retryable: false })).toBe(true);
    expect(failureWillNotSucceedAgain(502, { retryable: true })).toBe(false);
    expect(failureWillNotSucceedAgain(422, { retryable: false })).toBe(false);
  });

  it("ReviewFailedError and CheckFailedError inherit LenzPipelineError cleanly", () => {
    const rErr = new ReviewFailedError({
      review_id: "rev_1",
      status: "cancelled",
      result: "unchecked",
      created_at: "2027-02-01T00:00:00Z",
      completed_at: "2027-02-01T00:00:10Z",
      language: "en",
      policy: { max_checks: 30, verifiers: ["fact"], suggest_edits: false },
      stats: {
        triage: { fix: 0, review: 0, ok: 0, not_checked: 0 },
        completed: 0,
        failed: 0,
        unchecked: 0,
        sources: 0,
        domains: null,
      },
      credits: { charged: 0 },
      poll_after_seconds: null,
      findings: [],
      failure: null,
    });
    expect(rErr).toBeInstanceOf(LenzPipelineError);
    expect(rErr.code).toBe("cancelled");
    expect(rErr.failureClass).toBe("cancelled");
    expect(rErr.retryable).toBe(false);

    const cErr = new CheckFailedError({
      check_id: "chk_1",
      verifier: "fact",
      status: "failed",
      result: "unchecked",
      created_at: "2027-02-01T00:00:00Z",
      completed_at: "2027-02-01T00:00:10Z",
      language: "en",
      poll_after_seconds: null,
      stats: {
        triage: { fix: 0, review: 0, ok: 0, not_checked: 0 },
        completed: 0,
        failed: 1,
        unchecked: 0,
        sources: 0,
        domains: null,
      },
      credits: { charged: 0 },
      findings: [],
      failure: {
        code: "upstream_unavailable",
        detail: "Providers unavailable.",
        failure_class: "upstream_unavailable",
        retryable: true,
        hint: "Retry shortly.",
        docs_url: "https://lenz.io/docs/errors",
      },
    });
    expect(cErr).toBeInstanceOf(LenzPipelineError);
    expect(cErr.code).toBe("upstream_unavailable");
    expect(cErr.retryable).toBe(true);
    expect(cErr.hint).toBe("Retry shortly.");
  });

  it("unknown status falls through to LenzError and malformed JSON does not explode", () => {
    expect(mapResponseToError(418, body({ detail: "teapot" }), {}).constructor).toBe(LenzError);
    expect(mapResponseToError(500, "not json {", {})).toBeInstanceOf(LenzAPIError);
  });

  it("toString includes cause, fix, docs, and request id", () => {
    const e = mapResponseToError(401, body({ detail: "bad key" }), { "X-Request-ID": "rq_abc" });
    const s = e.toString();
    expect(s).toContain("Cause:");
    expect(s).toContain("Fix:");
    expect(s).toContain("Docs:");
    expect(s).toContain("rq_abc");
  });
});

describe.each([
  [401, LenzAuthError],
  [403, LenzAuthError],
  [402, LenzQuotaExceededError],
  [422, LenzValidationError],
  [429, LenzRateLimitError],
  [500, LenzAPIError],
  [502, LenzAPIError],
  [503, LenzAPIError],
  [504, LenzAPIError],
] as const)("status %d → class", (status, cls) => {
  it(`maps to ${cls.name}`, () => {
    expect(mapResponseToError(status, "{}", {})).toBeInstanceOf(cls);
  });
});

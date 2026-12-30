/**
 * Stopping a run: `cancelReview` and `cancelCheck`.
 */

import { describe, expect, it, vi } from "vitest";

import {
  Lenz,
  LenzGoneError,
  LenzInvalidResponseError,
  LenzNotFoundError,
  LenzValidationError,
} from "../src/index.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "x-lenz-api-version": "2027-02-01" },
  });
}

const CANCELLED_REVIEW = {
  review_id: "rev_1",
  status: "cancelled",
  result: "unchecked",
  created_at: "2027-02-01T10:00:00Z",
  completed_at: "2027-02-01T10:00:05Z",
  language: "en",
  credits: { charged: 0 },
  poll_after_seconds: null,
  findings: [],
  failure: null,
};

const CANCELLED_CHECK = {
  check_id: "chk_1",
  verifier: "fact",
  status: "cancelled",
  result: "unchecked",
  created_at: "2027-02-01T10:00:00Z",
  completed_at: "2027-02-01T10:00:05Z",
  language: "en",
  poll_after_seconds: null,
  credits: { charged: 0 },
  findings: [],
  failure: null,
};

describe("cancelReview()", () => {
  it("POSTs /reviews/{id}/cancel without body or Idempotency-Key and returns ReviewFull", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return jsonResponse(CANCELLED_REVIEW);
    }) as unknown as typeof globalThis.fetch;

    const client = new Lenz({ apiKey: "lenz_t", fetch });
    const res = await client.cancelReview("rev_1");
    expect(res.review_id).toBe("rev_1");
    expect(res.status).toBe("cancelled");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://lenz.io/api/v1/reviews/rev_1/cancel");
    expect(calls[0]!.init.method).toBe("POST");
    expect(calls[0]!.init.body).toBeUndefined();
    expect(new Headers(calls[0]!.init.headers).has("idempotency-key")).toBe(false);
  });

  it("supports runId query param and surfaces 404 / 410 errors", async () => {
    const urls: string[] = [];
    const responses = [
      jsonResponse(CANCELLED_REVIEW),
      jsonResponse({ code: "not_found", detail: "Not found." }, 404),
      jsonResponse({ code: "purged", detail: "Purged." }, 410),
    ];
    const fetch = vi.fn(async (url: string | URL | Request) => {
      urls.push(String(url));
      return responses.shift()!;
    }) as unknown as typeof globalThis.fetch;

    const client = new Lenz({ apiKey: "lenz_t", fetch });
    await client.cancelReview("rev_1", { runId: "run_9" });
    expect(urls[0]).toBe("https://lenz.io/api/v1/reviews/rev_1/cancel?run_id=run_9");
    await expect(client.cancelReview("rev_missing")).rejects.toBeInstanceOf(LenzNotFoundError);
    await expect(client.cancelReview("rev_purged")).rejects.toBeInstanceOf(LenzGoneError);
  });

  it("throws LenzInvalidResponseError on unexpected 200 shape", async () => {
    const client = new Lenz({
      apiKey: "lenz_t",
      fetch: async () => jsonResponse({ review_id: "other", status: "cancelled", findings: [] }),
    });
    await expect(client.cancelReview("rev_1")).rejects.toBeInstanceOf(LenzInvalidResponseError);
  });
});

describe("cancelCheck()", () => {
  it("POSTs /checks/{id}/cancel without body or Idempotency-Key and validates response shape", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const responses = [
      jsonResponse(CANCELLED_CHECK),
      jsonResponse({ check_id: "other", status: "cancelled", findings: [] }),
    ];
    const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return responses.shift()!;
    }) as unknown as typeof globalThis.fetch;

    const client = new Lenz({ apiKey: "lenz_t", fetch });
    const res = await client.cancelCheck("chk_1");
    expect(res.check_id).toBe("chk_1");
    expect(res.status).toBe("cancelled");
    expect(calls[0]!.url).toBe("https://lenz.io/api/v1/checks/chk_1/cancel");
    expect(calls[0]!.init.body).toBeUndefined();
    expect(new Headers(calls[0]!.init.headers).has("idempotency-key")).toBe(false);

    await expect(client.cancelCheck("chk_1")).rejects.toBeInstanceOf(LenzInvalidResponseError);
  });
});

describe("invalid path ids refused locally before any request", () => {
  it("refuses empty, '.', '..', and lone surrogates on every id-bearing method", async () => {
    const fetch = vi.fn() as unknown as typeof globalThis.fetch;
    const client = new Lenz({ apiKey: "lenz_t", fetch });
    const bad = ["", ".", "..", "\ud800"];

    for (const id of bad) {
      await expect(client.getReview(id)).rejects.toBeInstanceOf(LenzValidationError);
      await expect(client.waitForReview(id)).rejects.toBeInstanceOf(LenzValidationError);
      await expect(client.continueReview(id)).rejects.toBeInstanceOf(LenzValidationError);
      await expect(client.continueReviewAndWait(id)).rejects.toBeInstanceOf(LenzValidationError);
      await expect(client.cancelReview(id)).rejects.toBeInstanceOf(LenzValidationError);
      await expect(client.deleteReview(id)).rejects.toBeInstanceOf(LenzValidationError);
      await expect(client.exportReview(id)).rejects.toBeInstanceOf(LenzValidationError);
      await expect(client.getCheck(id)).rejects.toBeInstanceOf(LenzValidationError);
      await expect(client.cancelCheck(id)).rejects.toBeInstanceOf(LenzValidationError);
      await expect(client.deleteCheck(id)).rejects.toBeInstanceOf(LenzValidationError);
      await expect(client.getCertificate(id)).rejects.toBeInstanceOf(LenzValidationError);
    }

    expect(fetch).not.toHaveBeenCalled();
  });
});

/**
 * `cancelOnAbort`: when a wait's signal fires after the run was accepted,
 * sends the matching server cancel (`cancelReview` or `cancelCheck`) best-effort
 * within 5s, logs warnings on failures / already-ended runs, and throws
 * `LenzAbortError`.
 */

import { describe, expect, it, vi } from "vitest";

import { Lenz, LenzAbortError, LenzValidationError, ReviewTimeoutError } from "../src/index.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "x-lenz-api-version": "2027-02-01" },
  });
}

function runningReview(id: string) {
  return {
    review_id: id,
    status: "running",
    result: null,
    created_at: "2027-02-01T00:00:00Z",
    completed_at: null,
    language: "en",
    credits: { charged: 0 },
    poll_after_seconds: 5,
    findings: [],
    failure: null,
  };
}

function runningCheck(id: string) {
  return {
    check_id: id,
    verifier: "fact",
    status: "running",
    result: null,
    created_at: "2027-02-01T00:00:00Z",
    completed_at: null,
    language: "en",
    poll_after_seconds: 5,
    credits: { charged: 0 },
    findings: [],
    failure: null,
  };
}

describe("cancelOnAbort", () => {
  it("off by default: aborting reviewAndWait sends no cancel", async () => {
    const controller = new AbortController();
    const paths: string[] = [];
    const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      paths.push(`${init?.method ?? "GET"} ${path}`);
      if (path.endsWith("/review"))
        return jsonResponse({ review_id: "rev_1", status: "queued" }, 202);
      return jsonResponse(runningReview("rev_1"));
    }) as unknown as typeof globalThis.fetch;

    const client = new Lenz({ apiKey: "lenz_t", fetch });
    await expect(
      client.reviewAndWait(
        { text: "Draft." },
        { signal: controller.signal, onUpdate: () => controller.abort() },
      ),
    ).rejects.toBeInstanceOf(LenzAbortError);

    expect(paths.some((p) => p.includes("/cancel"))).toBe(false);
  });

  it("cancels review on abort when cancelOnAbort: true", async () => {
    const controller = new AbortController();
    const paths: string[] = [];
    const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = new URL(String(url));
      paths.push(`${init?.method ?? "GET"} ${u.pathname}${u.search}`);
      if (u.pathname.endsWith("/review")) {
        return jsonResponse({ review_id: "rev_1", status: "queued" }, 202);
      }
      if (u.pathname.endsWith("/cancel")) {
        return jsonResponse({ ...runningReview("rev_1"), status: "cancelled" });
      }
      return jsonResponse(runningReview("rev_1"));
    }) as unknown as typeof globalThis.fetch;

    const client = new Lenz({ apiKey: "lenz_t", fetch });
    const err = (await client
      .reviewAndWait(
        { text: "Draft." },
        { signal: controller.signal, cancelOnAbort: true, onUpdate: () => controller.abort() },
      )
      .catch((e: unknown) => e)) as LenzAbortError;

    expect(err).toBeInstanceOf(LenzAbortError);
    expect(err.reviewId).toBe("rev_1");
    expect(paths).toContain("POST /api/v1/reviews/rev_1/cancel?run_id=rev_1");
  });

  it("cancels check on abort when cancelOnAbort: true", async () => {
    const controller = new AbortController();
    const paths: string[] = [];
    const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = new URL(String(url));
      paths.push(`${init?.method ?? "GET"} ${u.pathname}`);
      if (u.pathname.endsWith("/check")) {
        return jsonResponse({ ...runningCheck("chk_1"), status: "queued" }, 202);
      }
      if (u.pathname.endsWith("/cancel")) {
        return jsonResponse({ ...runningCheck("chk_1"), status: "cancelled" });
      }
      return jsonResponse(runningCheck("chk_1"));
    }) as unknown as typeof globalThis.fetch;

    const client = new Lenz({ apiKey: "lenz_t", fetch });
    const err = (await client
      .checkAndWait(
        { verifier: "fact", items: ["Water boils at 100C."] },
        { signal: controller.signal, cancelOnAbort: true, onUpdate: () => controller.abort() },
      )
      .catch((e: unknown) => e)) as LenzAbortError;

    expect(err).toBeInstanceOf(LenzAbortError);
    expect(err.checkId).toBe("chk_1");
    expect(paths).toContain("POST /api/v1/checks/chk_1/cancel");
  });

  it("logs a warning via logger.warn when cancel finds run already completed or fails", async () => {
    const warnings: string[] = [];
    const c1 = new AbortController();
    const fetchAlreadyDone = vi.fn(async (url: string | URL | Request) => {
      const p = new URL(String(url)).pathname;
      if (p.endsWith("/review"))
        return jsonResponse({ review_id: "rev_done", status: "queued" }, 202);
      if (p.endsWith("/cancel")) {
        return jsonResponse({ ...runningReview("rev_done"), status: "completed", result: "clean" });
      }
      return jsonResponse(runningReview("rev_done"));
    }) as unknown as typeof globalThis.fetch;

    await expect(
      new Lenz({
        apiKey: "lenz_t",
        fetch: fetchAlreadyDone,
        logger: { warn: (m) => warnings.push(m) },
      }).reviewAndWait(
        { text: "Draft." },
        { signal: c1.signal, cancelOnAbort: true, onUpdate: () => c1.abort() },
      ),
    ).rejects.toBeInstanceOf(LenzAbortError);

    expect(warnings[0]).toContain("rev_done");
    expect(warnings[0]).toContain("already finished");

    const c2 = new AbortController();
    const fetchCancelFails = vi.fn(async (url: string | URL | Request) => {
      const p = new URL(String(url)).pathname;
      if (p.endsWith("/review"))
        return jsonResponse({ review_id: "rev_err", status: "queued" }, 202);
      if (p.endsWith("/cancel")) return jsonResponse({ code: "internal", detail: "boom" }, 500);
      return jsonResponse(runningReview("rev_err"));
    }) as unknown as typeof globalThis.fetch;

    await expect(
      new Lenz({
        apiKey: "lenz_t",
        fetch: fetchCancelFails,
        logger: { warn: (m) => warnings.push(m) },
      }).reviewAndWait(
        { text: "Draft." },
        { signal: c2.signal, cancelOnAbort: true, onUpdate: () => c2.abort() },
      ),
    ).rejects.toBeInstanceOf(LenzAbortError);

    expect(warnings[1]).toContain("rev_err");
    expect(warnings[1]).toContain("HTTP 500");
  });

  it("wait timeout does not trigger cancelOnAbort, and plain calls / withOptions refuse cancelOnAbort: true", async () => {
    const paths: string[] = [];
    const fetch = vi.fn(async (url: string | URL | Request) => {
      const p = new URL(String(url)).pathname;
      paths.push(p);
      if (p.endsWith("/review"))
        return jsonResponse({ review_id: "rev_to", status: "queued" }, 202);
      return jsonResponse(runningReview("rev_to"));
    }) as unknown as typeof globalThis.fetch;

    const client = new Lenz({ apiKey: "lenz_t", fetch });
    await expect(
      client.reviewAndWait({ text: "Draft." }, { timeoutMs: 0, cancelOnAbort: true }),
    ).rejects.toBeInstanceOf(ReviewTimeoutError);
    expect(paths.some((p) => p.includes("/cancel"))).toBe(false);

    expect(() =>
      client.withOptions({ cancelOnAbort: true } as unknown as Record<string, unknown>),
    ).toThrow(LenzValidationError);
  });
});

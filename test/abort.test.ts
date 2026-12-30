/**
 * `signal` and `LenzAbortError` across plain calls, retries, and waits.
 */

import { describe, expect, it, vi } from "vitest";

import { Lenz, LenzAbortError, LenzError } from "../src/index.js";

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "x-lenz-api-version": "2027-02-01", ...headers },
  });
}

describe("signal and LenzAbortError", () => {
  it("an already-aborted signal throws LenzAbortError before any request", async () => {
    const fetch = vi.fn() as unknown as typeof globalThis.fetch;
    const client = new Lenz({ apiKey: "lenz_t", fetch });
    const reason = new Error("stop now");
    const signal = AbortSignal.abort(reason);

    const err = (await client.usage({ signal }).catch((e: unknown) => e)) as LenzAbortError;
    expect(err).toBeInstanceOf(LenzAbortError);
    expect(err).not.toBeInstanceOf(LenzError);
    expect(err.name).toBe("AbortError");
    expect(err.cause).toBe(reason);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("aborts an in-flight request without retrying and stamps idempotencyKey", async () => {
    const controller = new AbortController();
    let calls = 0;
    const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      calls += 1;
      return new Promise<Response>((_res, rej) => {
        init?.signal?.addEventListener("abort", () =>
          rej(new DOMException("Aborted", "AbortError")),
        );
        controller.abort("caller gone");
      });
    }) as unknown as typeof globalThis.fetch;

    const client = new Lenz({ apiKey: "lenz_t", fetch, maxRetries: 3 });
    const err = (await client
      .review({ text: "Draft.", idempotencyKey: "k_abort" }, { signal: controller.signal })
      .catch((e: unknown) => e)) as LenzAbortError;

    expect(err).toBeInstanceOf(LenzAbortError);
    expect(err.cause).toBe("caller gone");
    expect(err.idempotencyKey).toBe("k_abort");
    expect(calls).toBe(1);
  });

  it("aborts during retry sleep", async () => {
    const controller = new AbortController();
    const fetch = vi.fn(async () => {
      setTimeout(() => controller.abort(), 10);
      return jsonResponse({ detail: "server error" }, 502);
    }) as unknown as typeof globalThis.fetch;

    const client = new Lenz({ apiKey: "lenz_t", fetch, maxRetries: 3 });
    const err = await client.usage({ signal: controller.signal }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LenzAbortError);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("reviewAndWait and checkAndWait attach reviewId / checkId / idempotencyKey when aborted during polling", async () => {
    const c1 = new AbortController();
    const reviewFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === "POST")
        return jsonResponse({ review_id: "rev_a", status: "queued" }, 202);
      return jsonResponse({
        review_id: "rev_a",
        status: "running",
        result: null,
        created_at: "2027-02-01T00:00:00Z",
        completed_at: null,
        language: "en",
        credits: { charged: 0 },
        poll_after_seconds: 5,
        findings: [],
        failure: null,
      });
    }) as unknown as typeof globalThis.fetch;

    const revErr = (await new Lenz({ apiKey: "lenz_t", fetch: reviewFetch })
      .reviewAndWait(
        { text: "Draft.", idempotencyKey: "k_rev" },
        { signal: c1.signal, onUpdate: () => c1.abort() },
      )
      .catch((e: unknown) => e)) as LenzAbortError;
    expect(revErr).toBeInstanceOf(LenzAbortError);
    expect(revErr.reviewId).toBe("rev_a");
    expect(revErr.idempotencyKey).toBe("k_rev");

    const c2 = new AbortController();
    const checkFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === "POST") {
        return jsonResponse(
          {
            check_id: "chk_a",
            verifier: "fact",
            status: "queued",
            result: null,
            created_at: "2027-02-01T00:00:00Z",
            completed_at: null,
            language: "en",
            poll_after_seconds: 5,
            credits: { charged: 0 },
            findings: [],
            failure: null,
          },
          202,
        );
      }
      return jsonResponse({
        check_id: "chk_a",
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
      });
    }) as unknown as typeof globalThis.fetch;

    const chkErr = (await new Lenz({ apiKey: "lenz_t", fetch: checkFetch })
      .checkAndWait(
        { verifier: "fact", items: ["x"], idempotencyKey: "k_chk" },
        { signal: c2.signal, onUpdate: () => c2.abort() },
      )
      .catch((e: unknown) => e)) as LenzAbortError;
    expect(chkErr).toBeInstanceOf(LenzAbortError);
    expect(chkErr.checkId).toBe("chk_a");
    expect(chkErr.idempotencyKey).toBe("k_chk");
  });

  it("withOptions({ signal }) kills only the copy when fired", async () => {
    const controller = new AbortController();
    const fetch = vi.fn(async () =>
      jsonResponse({ plan: "free" }),
    ) as unknown as typeof globalThis.fetch;
    const root = new Lenz({ apiKey: "lenz_t", fetch });
    const scoped = root.withOptions({ signal: controller.signal });

    controller.abort();
    await expect(scoped.usage()).rejects.toBeInstanceOf(LenzAbortError);
    await expect(root.usage()).resolves.toMatchObject({ plan: "free" });
  });
});

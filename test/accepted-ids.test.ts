/**
 * An acceptance body that names a review or check by an id that cannot be put
 * in a path ("", "." or "..") is a bad answer from the server: every `*AndWait`
 * fails at once, after the submit alone, with a LenzAPIError.
 */

import { describe, expect, it } from "vitest";

import { Lenz, LenzAPIError } from "../src/index.js";

const BAD = ["", ".", ".."];

function oneSubmit(accepted: unknown): { fetch: typeof fetch; calls: string[] } {
  const calls: string[] = [];
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    calls.push(`${init?.method} ${new URL(String(url)).pathname}`);
    return new Response(JSON.stringify(accepted), {
      status: 202,
      headers: { "content-type": "application/json", "x-lenz-api-version": "2027-02-01" },
    });
  }) as typeof fetch;
  return { fetch: fetchImpl, calls };
}

const client = (fetch: typeof globalThis.fetch) =>
  new Lenz({ apiKey: "lenz_test", fetch, maxRetries: 0 });

const CASES: Array<
  [string, (c: Lenz) => Promise<unknown>, (id: string) => unknown, string, string]
> = [
  [
    "reviewAndWait",
    (c) => c.reviewAndWait({ text: "x" }, { timeoutMs: 60_000 }),
    (id) => ({ review_id: id, status: "queued" }),
    "/api/v1/review",
    "review_id",
  ],
  [
    "checkAndWait",
    (c) => c.checkAndWait({ verifier: "fact", items: ["x"] }, { timeoutMs: 60_000 }),
    (id) => ({
      check_id: id,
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
    }),
    "/api/v1/check",
    "check_id",
  ],
];

describe("an accepted id that cannot name one thing", () => {
  for (const [name, call, accepted, path, field] of CASES) {
    it.each(BAD)(`${name}: id %j fails at once after the submit alone`, async (id) => {
      const { fetch, calls } = oneSubmit(accepted(id));
      const started = Date.now();
      const err = (await call(client(fetch)).catch((e: unknown) => e)) as LenzAPIError;
      expect(Date.now() - started).toBeLessThan(1_000);
      expect(err).toBeInstanceOf(LenzAPIError);
      expect(err.message).toBe(`The API accepted the request with an invalid ${field}.`);
      expect(calls).toEqual([`POST ${path}`]);
    });
  }
});

describe("a local validation error is never a transient poll failure", () => {
  const refusing = new Lenz({ apiKey: "lenz_test", maxRetries: 0 });

  it("the review and check poll loop stops immediately on a local argument error", async () => {
    const c = client(oneSubmit({}).fetch) as unknown as {
      _waitJob(job: Record<string, unknown>): Promise<unknown>;
    };
    const started = Date.now();
    const err = (await c
      ._waitJob({
        deadline: Date.now() + 30_000,
        path: "/reviews/..",
        id: ["review_id", ".."],
        read: () => refusing.getReview(".."),
        isBody: () => true,
        failed: () => new Error("failed"),
        timedOut: () => new Error("timed out"),
      })
      .catch((e: unknown) => e)) as Error;
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(err.message).toBe("getReview() was given an invalid review_id.");
  });
});

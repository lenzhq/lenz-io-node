/**
 * Core Lenz client construction, HTTP transport, retries, error handling,
 * lone surrogates, response metadata, extract, and usage tests (`2027-02-01`).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  API_VERSION,
  DEFAULT_BASE_URL,
  Lenz,
  LenzAPIError,
  LenzConnectionError,
  LenzError,
  LenzInvalidKeyError,
  LenzInvalidResponseError,
  LenzMissingKeyError,
  LenzRateLimitError,
  LenzRequestTimeoutError,
  LenzUpstreamUnavailableError,
  LenzValidationError,
} from "../src/index.js";

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "x-lenz-api-version": API_VERSION,
      ...headers,
    },
  });
}

let envSnapshot: Record<string, string | undefined>;

beforeEach(() => {
  envSnapshot = {
    LENZ_API_KEY: process.env["LENZ_API_KEY"],
    LENZ_BASE_URL: process.env["LENZ_BASE_URL"],
  };
  delete process.env["LENZ_API_KEY"];
  delete process.env["LENZ_BASE_URL"];
});

afterEach(() => {
  vi.useRealTimers();
  for (const [k, v] of Object.entries(envSnapshot)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("Construction", () => {
  it("reads LENZ_API_KEY and LENZ_BASE_URL from env and strips trailing slash", async () => {
    process.env["LENZ_API_KEY"] = "  lenz_env_key  ";
    process.env["LENZ_BASE_URL"] = "https://staging.lenz.io/api/v1/";
    const seen: Array<{ url: string; auth: string | null }> = [];
    const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), auth: new Headers(init?.headers).get("authorization") });
      return jsonResponse({ plan: "pro" });
    }) as unknown as typeof globalThis.fetch;

    const client = new Lenz({ fetch });
    await client.usage();
    expect(seen[0]).toEqual({
      url: "https://staging.lenz.io/api/v1/me/usage",
      auth: "Bearer lenz_env_key",
    });
    expect(DEFAULT_BASE_URL).toBe("https://lenz.io/api/v1");
  });

  it("refuses invalid keys, missing keys on authed calls, and bad constructor options", async () => {
    expect(() => new Lenz(null as never)).toThrow(LenzValidationError);
    expect(() => new Lenz({ apiKey: "lenz bad key" })).toThrow(LenzInvalidKeyError);
    expect(() => new Lenz({ apiKey: "lenz\nkey" })).toThrow(LenzInvalidKeyError);
    expect(() => new Lenz({ timeoutMs: 0 })).toThrow(LenzValidationError);
    expect(() => new Lenz({ maxRetries: -1 })).toThrow(LenzValidationError);

    process.env["LENZ_API_KEY"] = "lenz_env";
    const keyless = new Lenz({ apiKey: "", fetch: vi.fn() as unknown as typeof fetch });
    await expect(keyless.usage()).rejects.toBeInstanceOf(LenzMissingKeyError);
  });
});

describe("HTTP transport, retries, and invalid responses", () => {
  it("retries on 5xx, 429, network error, and 409 idempotency_conflict", async () => {
    const debugLines: string[] = [];
    let attempt = 0;
    const fetch = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) throw new TypeError("socket hang up");
      if (attempt === 2) return jsonResponse({ detail: "rate limit" }, 429, { "Retry-After": "0" });
      if (attempt === 3) {
        return jsonResponse(
          { code: "idempotency_conflict", detail: "in flight", retry_after: 0 },
          409,
        );
      }
      return jsonResponse({ status: "ready", statements: [] });
    }) as unknown as typeof globalThis.fetch;

    const client = new Lenz({
      apiKey: "lenz_t",
      fetch,
      maxRetries: 3,
      logger: { debug: (m) => debugLines.push(m) },
    });
    const out = await client.extract({ text: "Water boils at 100 C." });
    expect(out.status).toBe("ready");
    expect(attempt).toBe(4);
    expect(debugLines.length).toBeGreaterThanOrEqual(2);
  });

  it("does not retry 5xx with retryable:false / code:internal, 429 review_in_flight, or long Retry-After on 429/typed 503", async () => {
    const cases: Array<[number, Record<string, unknown>, Record<string, string>, unknown]> = [
      [502, { code: "internal", detail: "Internal failure" }, {}, LenzAPIError],
      [500, { code: "other", retryable: false, detail: "Fatal" }, {}, LenzAPIError],
      [429, { code: "review_in_flight", retry_after: 5 }, {}, LenzRateLimitError],
      [
        429,
        { code: "extract_daily_limit", retry_after: 3600 },
        { "Retry-After": "3600" },
        LenzRateLimitError,
      ],
      [
        503,
        { code: "capacity", retry_after: 120 },
        { "Retry-After": "120" },
        LenzUpstreamUnavailableError,
      ],
    ];

    for (const [status, body, headers, cls] of cases) {
      let calls = 0;
      const fetch = vi.fn(async () => {
        calls += 1;
        return jsonResponse(body, status, headers);
      }) as unknown as typeof globalThis.fetch;

      const client = new Lenz({ apiKey: "lenz_t", fetch, maxRetries: 3 });
      const err = await client.usage().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(cls);
      expect(calls).toBe(1);
    }
  });

  it("retries an untyped 503 with long Retry-After using SDK backoff", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const fetch = vi.fn(async () => {
      calls += 1;
      if (calls === 1)
        return jsonResponse({ detail: "maintenance" }, 503, { "Retry-After": "3600" });
      return jsonResponse({ plan: "pro" });
    }) as unknown as typeof globalThis.fetch;

    const client = new Lenz({ apiKey: "lenz_t", fetch, maxRetries: 1 });
    const pending = client.usage();
    await vi.advanceTimersByTimeAsync(2000);
    await expect(pending).resolves.toMatchObject({ plan: "pro" });
    expect(calls).toBe(2);
  });

  it("sanitizes lone UTF-16 surrogates in request JSON strings and object keys", async () => {
    let rawSent = "";
    const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      rawSent = String(init?.body ?? "");
      return jsonResponse({ status: "ready", statements: [] });
    }) as unknown as typeof globalThis.fetch;

    const client = new Lenz({ apiKey: "lenz_t", fetch });
    await client.extract({ text: "Hello \ud800 world \udfff!" });
    expect(rawSent).not.toContain("\\ud800");
    expect(rawSent).not.toContain("\\udfff");
    expect(JSON.parse(rawSent).text).toBe("Hello \ufffd world \ufffd!");
  });

  it("throws LenzInvalidResponseError for redirects, empty bodies, non-JSON, and non-object JSON", async () => {
    const responses = [
      new Response("", { status: 302, headers: { location: "https://other.example" } }),
      new Response("", { status: 200 }),
      new Response("<html>proxy error</html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
      new Response("[1,2,3]", { status: 200, headers: { "content-type": "application/json" } }),
    ];
    for (const r of responses) {
      const client = new Lenz({
        apiKey: "lenz_t",
        fetch: async () => r,
        maxRetries: 0,
      });
      await expect(client.usage()).rejects.toBeInstanceOf(LenzInvalidResponseError);
    }
  });

  it("throws LenzConnectionError on network failure, non-Response fetch, or lost body stream", async () => {
    const netClient = new Lenz({
      apiKey: "lenz_t",
      fetch: async () => {
        throw new TypeError("ECONNREFUSED");
      },
      maxRetries: 0,
    });
    await expect(netClient.usage()).rejects.toBeInstanceOf(LenzConnectionError);

    const badFetchClient = new Lenz({
      apiKey: "lenz_t",
      fetch: (async () => null) as unknown as typeof fetch,
      maxRetries: 0,
    });
    await expect(badFetchClient.usage()).rejects.toBeInstanceOf(LenzConnectionError);

    const broken = new ReadableStream({
      start(c) {
        c.error(new TypeError("stream reset"));
      },
    });
    const lostBodyClient = new Lenz({
      apiKey: "lenz_t",
      fetch: async () => new Response(broken, { status: 200 }),
      maxRetries: 0,
    });
    await expect(lostBodyClient.usage()).rejects.toBeInstanceOf(LenzConnectionError);
  });

  it("throws LenzRequestTimeoutError when attempt or body read times out and stamps idempotencyKey", async () => {
    const hanging = new Lenz({
      apiKey: "lenz_t",
      timeoutMs: 25,
      maxRetries: 0,
      fetch: async (_url, init) =>
        new Promise<Response>((_res, rej) => {
          init?.signal?.addEventListener("abort", () =>
            rej(new DOMException("Aborted", "AbortError")),
          );
        }),
    });
    const err = (await hanging
      .extract({ text: "Hi", idempotencyKey: "k_to" }, { timeoutMs: 25 })
      .catch((e: unknown) => e)) as LenzRequestTimeoutError;
    expect(err).toBeInstanceOf(LenzRequestTimeoutError);
    expect(err).toBeInstanceOf(LenzConnectionError);
    expect(err.idempotencyKey).toBe("k_to");
  });

  it("attaches non-enumerable raw, httpStatus, and headers metadata on results", async () => {
    const body = {
      plan: "pro",
      plan_label: "Pro",
      credits: { total: 500, used: 10, remaining: 490, extra: 0, resets_at: null },
      costs: { fact: 1, citation: 1, extract: 1 },
      extract: { calls_today: 1, daily_limit: 1000, unlimited: false },
      has_webhook_secret: true,
    };
    const client = new Lenz({
      apiKey: "lenz_t",
      fetch: async () => jsonResponse(body, 200, { "X-Request-ID": "req_meta" }),
    });
    const out = await client.usage();
    expect(out.httpStatus).toBe(200);
    expect(out.headers["x-request-id"]).toBe("req_meta");
    expect(out.raw).toEqual(body);
    expect(out.credits.raw).toEqual(body.credits);
    expect(Object.keys(out)).not.toContain("raw");
    expect(Object.keys(out)).not.toContain("httpStatus");
    expect(Object.keys(out)).not.toContain("headers");
  });

  it("extract() sends automatic Idempotency-Key and rejects invalid explicit idempotencyKey", async () => {
    const seenKeys: Array<string | null> = [];
    const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      seenKeys.push(new Headers(init?.headers).get("idempotency-key"));
      return jsonResponse({ status: "ready", statements: [] });
    }) as unknown as typeof globalThis.fetch;

    const client = new Lenz({ apiKey: "lenz_t", fetch });
    await client.extract({ text: "Water boils at 100 C." });
    await client.extract({ text: "Water boils at 100 C.", idempotency: false });
    await client.extract({ text: "Water boils at 100 C.", idempotencyKey: "custom_key" });

    expect(seenKeys[0]).toMatch(/^[0-9a-f]{32}$/);
    expect(seenKeys[1]).toBeNull();
    expect(seenKeys[2]).toBe("custom_key");

    await expect(client.extract({ text: "x", idempotencyKey: "bad\nkey" })).rejects.toBeInstanceOf(
      LenzValidationError,
    );
  });

  it("throws LenzError on unmapped 4xx statuses", async () => {
    const client = new Lenz({
      apiKey: "lenz_t",
      fetch: async () => jsonResponse({ code: "teapot", detail: "Nope" }, 418),
      maxRetries: 0,
    });
    const err = (await client.usage().catch((e: unknown) => e)) as LenzError;
    expect(err).toBeInstanceOf(LenzError);
    expect(err.statusCode).toBe(418);
    expect(err.code).toBe("teapot");
  });
});

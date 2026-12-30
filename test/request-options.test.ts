/**
 * Per-call request options (`signal`, `timeoutMs`, `maxRetries`, `headers`)
 * and `withOptions()` precedence, header merging, and validation.
 */

import { describe, expect, it, vi } from "vitest";

import {
  Lenz,
  LenzInvalidKeyError,
  LenzMissingKeyError,
  LenzValidationError,
} from "../src/index.js";

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "x-lenz-api-version": "2027-02-01",
      ...extraHeaders,
    },
  });
}

describe("request options and withOptions()", () => {
  it("merges headers case-insensitively and removes headers set to null", async () => {
    const seen: Headers[] = [];
    const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      seen.push(new Headers(init?.headers));
      return jsonResponse({ plan: "pro" });
    }) as unknown as typeof globalThis.fetch;

    const root = new Lenz({ apiKey: "lenz_root", fetch });
    const copy = root.withOptions({
      headers: { "X-Tenant": "t1", "X-Remove": "yes", "User-Agent": "custom-ua/1.0" },
    });

    await copy.usage({ headers: { "x-tenant": "t2", "x-remove": null, "X-Call": "c1" } });
    expect(seen[0]!.get("x-tenant")).toBe("t2");
    expect(seen[0]!.has("x-remove")).toBe(false);
    expect(seen[0]!.get("x-call")).toBe("c1");
    expect(seen[0]!.get("user-agent")).toBe("custom-ua/1.0");
  });

  it("refuses reserved headers and invalid header names/values", async () => {
    const client = new Lenz({ apiKey: "lenz_t", fetch: vi.fn() as unknown as typeof fetch });
    for (const reserved of [
      "Authorization",
      "X-Lenz-API-Version",
      "Idempotency-Key",
      "Content-Type",
      "Content-Length",
      "Host",
      "Transfer-Encoding",
    ]) {
      await expect(client.usage({ headers: { [reserved]: "x" } })).rejects.toMatchObject({
        code: "invalid_header",
        param: "headers",
      });
    }
    await expect(client.usage({ headers: { "Bad Header": "x" } })).rejects.toMatchObject({
      code: "invalid_header",
      param: "headers",
    });
    await expect(client.usage({ headers: { "X-Ok": "bad\nvalue" } })).rejects.toMatchObject({
      code: "invalid_header",
      param: "headers",
    });
  });

  it("withOptions({ apiKey }) overrides or clears key without touching root client", async () => {
    const authHeaders: Array<string | null> = [];
    const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      authHeaders.push(new Headers(init?.headers).get("authorization"));
      return jsonResponse({ plan: "pro" });
    }) as unknown as typeof globalThis.fetch;

    const root = new Lenz({ apiKey: "lenz_root", fetch });
    const tenant = root.withOptions({ apiKey: "lenz_tenant" });
    const keyless = root.withOptions({ apiKey: "" });

    await root.usage();
    await tenant.usage();
    await expect(keyless.usage()).rejects.toBeInstanceOf(LenzMissingKeyError);
    expect(authHeaders).toEqual(["Bearer lenz_root", "Bearer lenz_tenant"]);

    expect(() => root.withOptions({ apiKey: "bad key" })).toThrow(LenzInvalidKeyError);
    expect(() =>
      root.withOptions({ unknownOption: 1 } as unknown as Record<string, unknown>),
    ).toThrow(LenzValidationError);
  });

  it("validates timeoutMs, maxRetries, and signal eagerly", async () => {
    const client = new Lenz({ apiKey: "lenz_t", fetch: vi.fn() as unknown as typeof fetch });
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 2_147_483_648]) {
      await expect(client.usage({ timeoutMs: bad })).rejects.toMatchObject({
        code: "invalid_option",
        param: "timeoutMs",
      });
    }
    for (const bad of [-1, 1.5, Number.NaN]) {
      await expect(client.usage({ maxRetries: bad })).rejects.toMatchObject({
        code: "invalid_option",
        param: "maxRetries",
      });
    }
    await expect(client.usage({ signal: {} as unknown as AbortSignal })).rejects.toMatchObject({
      code: "invalid_option",
      param: "signal",
    });
  });

  it("applies maxRetries precedence: call > copy > client", async () => {
    let calls = 0;
    const fetch = vi.fn(async () => {
      calls += 1;
      return jsonResponse({ detail: "err" }, 502, { "Retry-After": "0" });
    }) as unknown as typeof globalThis.fetch;

    const root = new Lenz({ apiKey: "lenz_t", fetch, maxRetries: 2 });
    const copy = root.withOptions({ maxRetries: 1 });

    calls = 0;
    await copy.usage().catch(() => {});
    expect(calls).toBe(2);

    calls = 0;
    await copy.usage({ maxRetries: 0 }).catch(() => {});
    expect(calls).toBe(1);
  });
});

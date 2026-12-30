/**
 * Multi-language SDK behavior across canonical 2027-02-01 methods
 * (`review`, `extract`, `check`).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Lenz, LenzError } from "../src/index.js";

interface FetchCall {
  url: string;
  init: RequestInit;
}

interface MockResponse {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
}

function makeFetch(responses: Iterable<MockResponse>) {
  const queue = Array.from(responses);
  const calls: FetchCall[] = [];
  const impl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = queue.shift();
    if (!next) throw new Error("No more mocked responses");
    const headers = new Headers(next.headers ?? {});
    if (!headers.has("content-type")) headers.set("content-type", "application/json");
    if (!headers.has("x-lenz-api-version")) headers.set("x-lenz-api-version", "2027-02-01");
    return new Response(next.body === undefined ? null : JSON.stringify(next.body), {
      status: next.status ?? 200,
      headers,
    });
  });
  return { fetch: impl as unknown as typeof fetch, calls };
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
  for (const [k, v] of Object.entries(envSnapshot)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

function bodyOf(calls: FetchCall[], i = 0): Record<string, unknown> {
  return JSON.parse(String(calls[i]!.init.body)) as Record<string, unknown>;
}

const EXTRACT_OK = {
  status: "ready",
  statements: [{ statement: "x", positions: null }],
  language: "en",
};

const CHECK_OK = {
  check_id: "chk_1",
  verifier: "fact",
  status: "completed",
  result: "issues_found",
  created_at: "2027-02-01T00:00:00Z",
  completed_at: "2027-02-01T00:00:05Z",
  language: "es",
  poll_after_seconds: null,
  credits: { charged: 1 },
  findings: [
    {
      index: 0,
      verifier: "fact",
      status: "completed",
      triage: "fix",
      statement: "La Tierra es plana",
      positions: null,
      verdict: "Contradicted",
      confidence: "high",
      rationale: "La Tierra es un esferoide oblato.",
      suggestion: null,
      fact: { sources: [], url: null },
      citation: null,
      failure: null,
    },
  ],
  failure: null,
};

describe("omit-language wire-format regression (CRITICAL)", () => {
  it("review: no language key when omitted", async () => {
    const { fetch, calls } = makeFetch([
      { status: 202, body: { review_id: "r1", status: "queued" } },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });
    await client.review({ text: "The earth is flat." });
    expect(bodyOf(calls)).not.toHaveProperty("language");
  });

  it("check: no language key when omitted", async () => {
    const { fetch, calls } = makeFetch([{ body: CHECK_OK }]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });
    await client.check({ verifier: "fact", items: ["The earth is flat."] });
    expect(bodyOf(calls)).not.toHaveProperty("language");
  });

  it("extract: omits language, focus, and locate when unset, sends explicit locate: false", async () => {
    const { fetch, calls } = makeFetch([
      { body: EXTRACT_OK },
      { body: EXTRACT_OK },
      { body: EXTRACT_OK },
      { body: EXTRACT_OK },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });
    await client.extract({ text: "The earth is flat" });
    expect(bodyOf(calls, 0)).not.toHaveProperty("language");
    expect(bodyOf(calls, 0)).not.toHaveProperty("focus");
    expect(bodyOf(calls, 0)).not.toHaveProperty("locate");

    await client.extract({ text: "x", focus: "" });
    expect(bodyOf(calls, 1)).not.toHaveProperty("focus");

    await client.extract({ text: "x", locate: false });
    expect(bodyOf(calls, 2)).toHaveProperty("locate", false);

    await client.extract({ text: "x", language: "es", focus: "competidores", locate: true });
    expect(bodyOf(calls, 3)).toMatchObject({
      language: "es",
      focus: "competidores",
      locate: true,
    });
  });
});

describe("explicit language and language: auto wire format", () => {
  it("review, check, and extract send explicit language codes and auto unchanged", async () => {
    const { fetch, calls } = makeFetch([
      { status: 202, body: { review_id: "r1", status: "queued" } },
      { status: 202, body: { review_id: "r2", status: "queued" } },
      { body: CHECK_OK },
      { body: { ...CHECK_OK, language: "de" } },
      {
        body: {
          status: "ready",
          statements: [{ statement: "Die Erde ist rund.", positions: null }],
          language: "de",
        },
      },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    await client.review({ text: "La Tierra es plana", language: "es" });
    await client.review({ text: "Die Erde ist flach", language: "auto" });
    const c1 = await client.checkAndWait({
      verifier: "fact",
      items: ["La Tierra es plana"],
      language: "es",
    });
    const c2 = await client.checkAndWait({
      verifier: "fact",
      items: ["Die Erde ist flach"],
      language: "auto",
    });
    const ext = await client.extract({ text: "Die Erde ist rund.", language: "auto" });

    expect(bodyOf(calls, 0).language).toBe("es");
    expect(bodyOf(calls, 1).language).toBe("auto");
    expect(bodyOf(calls, 2).language).toBe("es");
    expect(c1.language).toBe("es");
    expect(c1.findings[0]?.verdict).toBe("Contradicted");
    expect(bodyOf(calls, 3).language).toBe("auto");
    expect(c2.language).toBe("de");
    expect(bodyOf(calls, 4).language).toBe("auto");
    expect(ext.language).toBe("de");
    expect(ext.statements).toHaveLength(1);
  });

  it("422 unsupported language surfaces as typed LenzError", async () => {
    const { fetch } = makeFetch([
      { status: 422, body: { code: "unsupported_language", detail: "Unsupported language 'xx'." } },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });
    await expect(
      client.check({ verifier: "fact", items: ["x"], language: "xx" }),
    ).rejects.toBeInstanceOf(LenzError);
  });
});

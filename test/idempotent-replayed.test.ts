/**
 * `idempotentReplayed` metadata on responses from idempotent POST endpoints
 * and `*AndWait` helpers (parsed from `Idempotent-Replayed: true`).
 */

import { describe, expect, it, vi } from "vitest";

import { Lenz } from "../src/index.js";

interface Sent {
  url: string;
  method: string;
  headers: Headers;
}

type Reply = { status?: number; body?: unknown; headers?: Record<string, string> };

function makeServer(reply: (sent: Sent, index: number) => Reply) {
  const sent: Sent[] = [];
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const s: Sent = {
      url: String(url),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
    };
    const index = sent.length;
    sent.push(s);
    const r = reply(s, index);
    return new Response(JSON.stringify(r.body ?? {}), {
      status: r.status ?? 200,
      headers: {
        "content-type": "application/json",
        "x-lenz-api-version": "2027-02-01",
        ...(r.headers ?? {}),
      },
    });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, sent };
}

const COMPLETED_REVIEW = {
  review_id: "r1",
  status: "completed",
  result: "clean",
  created_at: "2027-02-01T00:00:00Z",
  completed_at: "2027-02-01T00:00:05Z",
  language: "en",
  credits: { charged: 1 },
  findings: [],
  poll_after_seconds: null,
  failure: null,
};

const COMPLETED_CHECK = {
  check_id: "ck1",
  verifier: "fact",
  status: "completed",
  findings: [],
  result: "clean",
  created_at: "2027-02-01T00:00:00Z",
  completed_at: "2027-02-01T00:00:05Z",
  language: "en",
  poll_after_seconds: null,
  credits: { charged: 1 },
  failure: null,
};

describe("idempotentReplayed on idempotent POST methods", () => {
  const postCases: Array<[string, (c: Lenz) => Promise<{ idempotentReplayed?: boolean }>, Reply]> =
    [
      [
        "review",
        (c) => c.review({ text: "Draft." }),
        { status: 202, body: { review_id: "r1", status: "queued" } },
      ],
      [
        "reviewFile",
        (c) => c.reviewFile(new Uint8Array([1, 2, 3]), { filename: "draft.pdf" }),
        { status: 202, body: { review_id: "r1", status: "queued" } },
      ],
      [
        "continueReview",
        (c) => c.continueReview("r1"),
        {
          status: 202,
          body: {
            review_id: "r1",
            continuation: {
              run_id: "run_1",
              status: "queued",
              progress: { total: 1, completed: 0, failed: 0, remaining: 1 },
              credits: { charged: 0 },
              failure: null,
            },
            poll_after_seconds: 5,
          },
        },
      ],
      [
        "check",
        (c) => c.check({ verifier: "fact", items: ["Water boils at 100 C."] }),
        { status: 202, body: { ...COMPLETED_CHECK, status: "queued", completed_at: null } },
      ],
      [
        "extract",
        (c) => c.extract({ text: "Draft." }),
        { body: { statements: [], status: "no_checkable_claim" } },
      ],
      [
        "extractFile",
        (c) => c.extractFile(new Uint8Array([1, 2, 3]), { filename: "draft.pdf" }),
        { body: { statements: [], status: "no_checkable_claim" } },
      ],
    ];

  it("is true when Idempotent-Replayed: true is present, and false when absent", async () => {
    for (const [name, run, baseReply] of postCases) {
      const replayedServer = makeServer(() => ({
        ...baseReply,
        headers: { "Idempotent-Replayed": "true" },
      }));
      const replayedOut = await run(new Lenz({ apiKey: "lenz_t", fetch: replayedServer.fetch }));
      expect([name, replayedOut.idempotentReplayed]).toEqual([name, true]);

      const freshServer = makeServer(() => baseReply);
      const freshOut = await run(new Lenz({ apiKey: "lenz_t", fetch: freshServer.fetch }));
      expect([name, freshOut.idempotentReplayed]).toEqual([name, false]);
    }
  });

  it("parses header name and value case-insensitively and rejects non-true values", async () => {
    for (const headers of [
      { "Idempotent-Replayed": "true" },
      { "idempotent-replayed": "TRUE" },
      { "IDEMPOTENT-REPLAYED": "True" },
      { "Idempotent-Replayed": " true " },
    ] as Array<Record<string, string>>) {
      const { fetch } = makeServer(() => ({
        status: 202,
        body: { review_id: "r1", status: "queued" },
        headers,
      }));
      const out = await new Lenz({ apiKey: "lenz_t", fetch }).review({ text: "Draft." });
      expect(out.idempotentReplayed).toBe(true);
    }

    for (const headers of [
      {},
      { "Idempotent-Replayed": "false" },
      { "Idempotent-Replayed": "1" },
      { "Idempotent-Replayed": "" },
    ] as Array<Record<string, string>>) {
      const { fetch } = makeServer(() => ({
        status: 202,
        body: { review_id: "r1", status: "queued" },
        headers,
      }));
      const out = await new Lenz({ apiKey: "lenz_t", fetch }).review({ text: "Draft." });
      expect(out.idempotentReplayed).toBe(false);
    }
  });

  it("is non-enumerable, omitted from JSON/spread, and does not overwrite a body's own key", async () => {
    const body = { review_id: "r1", status: "queued" };
    const { fetch } = makeServer(() => ({
      status: 202,
      body,
      headers: { "Idempotent-Replayed": "true" },
    }));
    const out = await new Lenz({ apiKey: "lenz_t", fetch }).review({ text: "Draft." });
    expect(out.idempotentReplayed).toBe(true);
    expect(Object.keys(out)).not.toContain("idempotentReplayed");
    expect(JSON.parse(JSON.stringify(out))).toEqual(body);
    expect({ ...out }).toEqual(body);

    const ownKeyServer = makeServer(() => ({
      status: 200,
      body: { plan: "free", idempotentReplayed: "server's" },
      headers: { "Idempotent-Replayed": "true" },
    }));
    const ownKeyOut = (await new Lenz({
      apiKey: "lenz_t",
      fetch: ownKeyServer.fetch,
    }).usage()) as unknown as Record<string, unknown>;
    expect(ownKeyOut["idempotentReplayed"]).toBe("server's");
  });

  it("is false on a 409 idempotency_conflict receipt without Idempotent-Replayed header", async () => {
    const { fetch } = makeServer(() => ({
      status: 409,
      body: {
        detail: "A request with this key is still running.",
        code: "idempotency_conflict",
        review_id: "r1",
      },
    }));
    const out = await new Lenz({ apiKey: "lenz_t", fetch }).review({ text: "Draft." });
    expect(out.settledByConflict).toBe(true);
    expect(out.idempotentReplayed).toBe(false);
  });
});

describe("idempotentReplayed preserved across *AndWait helpers", () => {
  it("reviewAndWait and reviewFileAndWait preserve idempotentReplayed from initial 202 POST through GET polls", async () => {
    for (const replayed of [true, false]) {
      const { fetch, sent } = makeServer((s) => {
        if (s.method === "POST") {
          return {
            status: 202,
            body: { review_id: "r1", status: "queued" },
            headers: replayed ? { "Idempotent-Replayed": "true" } : ({} as Record<string, string>),
          };
        }
        return { body: COMPLETED_REVIEW };
      });
      const out = await new Lenz({ apiKey: "lenz_t", fetch }).reviewAndWait({ text: "Draft." });
      expect(sent.map((s) => s.method)).toEqual(["POST", "GET"]);
      expect(out.idempotentReplayed).toBe(replayed);

      const fileSrv = makeServer((s) => {
        if (s.method === "POST") {
          return {
            status: 202,
            body: { review_id: "r1", status: "queued" },
            headers: replayed ? { "Idempotent-Replayed": "true" } : ({} as Record<string, string>),
          };
        }
        return { body: COMPLETED_REVIEW };
      });
      const fileOut = await new Lenz({ apiKey: "lenz_t", fetch: fileSrv.fetch }).reviewFileAndWait(
        new Uint8Array([1, 2, 3]),
        { filename: "draft.pdf" },
      );
      expect(fileOut.idempotentReplayed).toBe(replayed);
    }
  });

  it("checkAndWait preserves idempotentReplayed on both async 202+GET and sync 200 responses", async () => {
    for (const replayed of [true, false]) {
      const asyncSrv = makeServer((s) => {
        if (s.method === "POST") {
          return {
            status: 202,
            body: { ...COMPLETED_CHECK, status: "queued", completed_at: null },
            headers: replayed ? { "Idempotent-Replayed": "true" } : ({} as Record<string, string>),
          };
        }
        return { body: COMPLETED_CHECK };
      });
      const asyncOut = await new Lenz({ apiKey: "lenz_t", fetch: asyncSrv.fetch }).checkAndWait({
        verifier: "fact",
        items: ["Water boils at 100 C."],
      });
      expect(asyncSrv.sent.map((s) => s.method)).toEqual(["POST", "GET"]);
      expect(asyncOut.idempotentReplayed).toBe(replayed);

      const syncSrv = makeServer(() => ({
        status: 200,
        body: COMPLETED_CHECK,
        headers: replayed ? { "Idempotent-Replayed": "true" } : ({} as Record<string, string>),
      }));
      const syncOut = await new Lenz({ apiKey: "lenz_t", fetch: syncSrv.fetch }).checkAndWait({
        verifier: "fact",
        items: ["Water boils at 100 C."],
      });
      expect(syncSrv.sent.map((s) => s.method)).toEqual(["POST"]);
      expect(syncOut.idempotentReplayed).toBe(replayed);
    }
  });

  it("derives *AndWait replay state from POST headers and ignores GET-only headers", async () => {
    const spoofed = makeServer((s) => {
      if (s.method === "POST") {
        return {
          status: 202,
          body: { review_id: "r1", status: "queued", idempotentReplayed: "false" },
        };
      }
      return { body: COMPLETED_REVIEW, headers: { "Idempotent-Replayed": "true" } };
    });
    const outSpoofed = await new Lenz({ apiKey: "lenz_t", fetch: spoofed.fetch }).reviewAndWait({
      text: "Draft.",
    });
    expect(outSpoofed.idempotentReplayed).toBe(false);

    const seenInCallback: Array<boolean | undefined> = [];
    const masked = makeServer((s) => {
      if (s.method === "POST") {
        return {
          status: 202,
          body: { review_id: "r1", status: "queued", idempotentReplayed: false },
          headers: { "Idempotent-Replayed": "true" },
        };
      }
      return { body: COMPLETED_REVIEW };
    });
    const outMasked = await new Lenz({ apiKey: "lenz_t", fetch: masked.fetch }).reviewAndWait(
      { text: "Draft." },
      {
        onUpdate(r) {
          seenInCallback.push(r.idempotentReplayed);
          Object.freeze(r);
        },
      },
    );
    expect(seenInCallback).toEqual([true]);
    expect(outMasked.idempotentReplayed).toBe(true);
  });
});

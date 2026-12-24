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
      headers: { "content-type": "application/json", ...(r.headers ?? {}) },
    });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, sent };
}

const COMPLETED_REVIEW = {
  review_id: "r1",
  status: "completed",
  claims: [],
  findings: [],
  issues: [],
  failures: [],
  summary: {},
  poll_after_seconds: null,
};

const COMPLETED_CHECK = {
  check_id: "ck1",
  verifier: "fact",
  status: "completed",
  findings: [],
  result: null,
  outcome: null,
  created_at: "2026-01-01T00:00:00Z",
  completed_at: "2026-01-01T00:00:05Z",
  language: "en",
  poll_after_seconds: null,
  credits: { charged: 1 },
  failure: null,
};

const COMPLETED_CITECHECK = {
  citecheck_id: "cc1",
  status: "completed",
  citations: [],
  citation_issues: [],
  citation_failures: [],
  summary: {},
  credits: {},
  poll_after_seconds: null,
};

const COMPLETED_VERIFICATION = {
  verification_id: "v1",
  claim: "Water boils at 100 C.",
  verdict: "True",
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
        "check",
        (c) => c.check({ verifier: "fact", items: ["Water boils at 100 C."] }),
        { status: 202, body: { ...COMPLETED_CHECK, status: "queued", completed_at: null } },
      ],
      [
        "extract",
        (c) => c.extract({ text: "Draft." }),
        { body: { statements: [], claims: [], status: "ok" } },
      ],
      [
        "extractFile",
        (c) => c.extractFile(new Uint8Array([1, 2, 3]), { filename: "draft.pdf" }),
        { body: { statements: [], claims: [], status: "ok" } },
      ],
      [
        "verify",
        (c) => c.verify({ claim: "Water boils at 100 C." }),
        { status: 202, body: { task_id: "t1", status: "pending", poll_url: "/verify/status/t1" } },
      ],
      [
        "verifyBatch",
        (c) => c.verifyBatch({ claims: [{ claim: "Water boils at 100 C." }] }),
        {
          status: 202,
          body: { batch_id: "b1", items: [{ task_id: "t1", claim: "Water boils at 100 C." }] },
        },
      ],
      [
        "assess",
        (c) => c.assess({ claim: "Water boils at 100 C." }),
        { body: { claims: [], more_claims: [] } },
      ],
      [
        "select",
        (c) => c.select("t1", { claims: ["Water boils at 100 C."] }),
        {
          status: 202,
          body: { batch_id: "b1", items: [{ task_id: "t2", claim: "Water boils at 100 C." }] },
        },
      ],
      [
        "citecheck",
        (c) => c.citecheck({ text: "See https://example.com." }),
        { status: 202, body: { citecheck_id: "cc1", status: "queued" } },
      ],
    ];

  it("is true when Idempotent-Replayed: true is present, and false when absent, in both alias modes", async () => {
    for (const legacyAliases of [true, false]) {
      for (const [name, run, baseReply] of postCases) {
        const replayedServer = makeServer(() => ({
          ...baseReply,
          headers: { "Idempotent-Replayed": "true" },
        }));
        const replayedOut = await run(
          new Lenz({ apiKey: "lenz_t", fetch: replayedServer.fetch, legacyAliases }),
        );
        expect([name, legacyAliases, replayedOut.idempotentReplayed]).toEqual([
          name,
          legacyAliases,
          true,
        ]);

        const freshServer = makeServer(() => baseReply);
        const freshOut = await run(
          new Lenz({ apiKey: "lenz_t", fetch: freshServer.fetch, legacyAliases }),
        );
        expect([name, legacyAliases, freshOut.idempotentReplayed]).toEqual([
          name,
          legacyAliases,
          false,
        ]);
      }
    }
  });

  it("parses header name and value case-insensitively and rejects non-true values", async () => {
    const truthyHeaders: Array<Record<string, string>> = [
      { "Idempotent-Replayed": "true" },
      { "idempotent-replayed": "TRUE" },
      { "IDEMPOTENT-REPLAYED": "True" },
      { "Idempotent-Replayed": " true " },
    ];
    for (const headers of truthyHeaders) {
      const { fetch } = makeServer(() => ({
        status: 202,
        body: { review_id: "r1", status: "queued" },
        headers,
      }));
      const out = await new Lenz({ apiKey: "lenz_t", fetch }).review({ text: "Draft." });
      expect(out.idempotentReplayed).toBe(true);
    }

    const falsyHeaders: Array<Record<string, string>> = [
      {},
      { "Idempotent-Replayed": "false" },
      { "Idempotent-Replayed": "FALSE" },
      { "Idempotent-Replayed": "1" },
      { "Idempotent-Replayed": "" },
    ];
    for (const headers of falsyHeaders) {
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
      body: { tier: "free", idempotentReplayed: "server's" },
      headers: { "Idempotent-Replayed": "true" },
    }));
    const ownKeyOut = (await new Lenz({
      apiKey: "lenz_t",
      fetch: ownKeyServer.fetch,
      legacyAliases: false,
    }).usage()) as unknown as Record<string, unknown>;
    expect(ownKeyOut["idempotentReplayed"]).toBe("server's");
  });

  it("is not attached to nested objects or direct wait() results", async () => {
    const { fetch } = makeServer((s) => {
      if (s.url.endsWith("/assess")) {
        return {
          body: {
            claims: [{ claim: "a", status: "completed", verdict: "True", confidence: "high" }],
            more_claims: [],
          },
          headers: { "Idempotent-Replayed": "true" },
        };
      }
      return {
        body: { task_id: "t1", status: "completed", result: COMPLETED_VERIFICATION },
      };
    });
    const client = new Lenz({ apiKey: "lenz_t", fetch });
    const assessed = await client.assess({ claim: "a" });
    expect(assessed.idempotentReplayed).toBe(true);
    expect(
      (assessed.claims[0] as unknown as { idempotentReplayed?: boolean }).idempotentReplayed,
    ).toBeUndefined();
    const waited = await client.wait("t1");
    expect(waited.idempotentReplayed).toBeUndefined();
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
  it("reviewAndWait preserves idempotentReplayed: true from initial 202 POST through GET polls", async () => {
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
      expect(Object.keys(out)).not.toContain("idempotentReplayed");
    }
  });

  it("reviewFileAndWait preserves idempotentReplayed: true from initial 202 POST through GET polls", async () => {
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
      const out = await new Lenz({ apiKey: "lenz_t", fetch }).reviewFileAndWait(
        new Uint8Array([1, 2, 3]),
        { filename: "draft.pdf" },
      );
      expect(sent.map((s) => s.method)).toEqual(["POST", "GET"]);
      expect(out.idempotentReplayed).toBe(replayed);
      expect(Object.keys(out)).not.toContain("idempotentReplayed");
    }
  });

  it("checkAndWait preserves idempotentReplayed: true on both async 202+GET and sync 200 responses", async () => {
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
      expect(Object.keys(asyncOut)).not.toContain("idempotentReplayed");

      const syncSrv = makeServer(() => ({
        status: 200,
        body: COMPLETED_CHECK,
        headers: replayed ? { "Idempotent-Replayed": "true" } : ({} as Record<string, string>),
      }));
      const syncOut = await new Lenz({ apiKey: "lenz_t", fetch: syncSrv.fetch }).checkAndWait({
        verifier: "math",
        items: ["2 + 2 = 4"],
      });
      expect(syncSrv.sent.map((s) => s.method)).toEqual(["POST"]);
      expect(syncOut.idempotentReplayed).toBe(replayed);
    }
  });

  it("citecheckAndWait preserves idempotentReplayed: true from initial 202 POST through GET polls", async () => {
    for (const replayed of [true, false]) {
      const { fetch, sent } = makeServer((s) => {
        if (s.method === "POST") {
          return {
            status: 202,
            body: { citecheck_id: "cc1", status: "queued" },
            headers: replayed ? { "Idempotent-Replayed": "true" } : ({} as Record<string, string>),
          };
        }
        return { body: COMPLETED_CITECHECK };
      });
      const out = await new Lenz({ apiKey: "lenz_t", fetch }).citecheckAndWait({
        text: "See https://example.com.",
      });
      expect(sent.map((s) => s.method)).toEqual(["POST", "GET"]);
      expect(out.idempotentReplayed).toBe(replayed);
      expect(Object.keys(out)).not.toContain("idempotentReplayed");
    }
  });

  it("verifyAndWait preserves idempotentReplayed: true from initial 202 POST through GET polls", async () => {
    for (const replayed of [true, false]) {
      const { fetch, sent } = makeServer((s) => {
        if (s.method === "POST") {
          return {
            status: 202,
            body: { task_id: "t1", status: "pending", poll_url: "/verify/status/t1" },
            headers: replayed ? { "Idempotent-Replayed": "true" } : ({} as Record<string, string>),
          };
        }
        return {
          body: { task_id: "t1", status: "completed", result: COMPLETED_VERIFICATION },
        };
      });
      const out = await new Lenz({ apiKey: "lenz_t", fetch }).verifyAndWait({
        claim: "Water boils at 100 C.",
      });
      expect(sent.map((s) => s.method)).toEqual(["POST", "GET"]);
      expect(out.idempotentReplayed).toBe(replayed);
      expect(out.httpStatus).toBeUndefined();
      expect(Object.keys(out)).not.toContain("idempotentReplayed");
    }
  });

  it("derives *AndWait replay state from POST headers even when the 202 body has an idempotentReplayed key", async () => {
    // Body carries truthy string "false" without header -> must NOT falsely propagate true.
    const spoofed = makeServer((s) => {
      if (s.method === "POST") {
        return {
          status: 202,
          body: { review_id: "r1", status: "queued", idempotentReplayed: "false" },
        };
      }
      return { body: COMPLETED_REVIEW };
    });
    const outSpoofed = await new Lenz({
      apiKey: "lenz_t",
      fetch: spoofed.fetch,
      legacyAliases: false,
    }).reviewAndWait({ text: "Draft." });
    expect(outSpoofed.idempotentReplayed).toBe(false);

    // Body carries false WITH Idempotent-Replayed: true header -> must still propagate true.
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
    const outMasked = await new Lenz({
      apiKey: "lenz_t",
      fetch: masked.fetch,
      legacyAliases: false,
    }).reviewAndWait({ text: "Draft." });
    expect(outMasked.idempotentReplayed).toBe(true);
  });

  it("applies idempotentReplayed before onUpdate (even if onUpdate freezes the object) and ignores GET-only headers", async () => {
    const seenInCallback: Array<boolean | undefined> = [];
    const replayedSrv = makeServer((s) => {
      if (s.method === "POST") {
        return {
          status: 202,
          body: { review_id: "r1", status: "queued" },
          headers: { "Idempotent-Replayed": "true" },
        };
      }
      return { body: COMPLETED_REVIEW };
    });
    const out = await new Lenz({ apiKey: "lenz_t", fetch: replayedSrv.fetch }).reviewAndWait(
      { text: "Draft." },
      {
        onUpdate(r) {
          seenInCallback.push(r.idempotentReplayed);
          Object.freeze(r);
        },
      },
    );
    expect(seenInCallback).toEqual([true]);
    expect(out.idempotentReplayed).toBe(true);

    // Fresh POST + stray Idempotent-Replayed: true on GET -> must report false (POST governs).
    const getOnlySrv = makeServer((s) => {
      if (s.method === "POST") {
        return { status: 202, body: { review_id: "r1", status: "queued" } };
      }
      return { body: COMPLETED_REVIEW, headers: { "Idempotent-Replayed": "true" } };
    });
    const getOnlyOut = await new Lenz({ apiKey: "lenz_t", fetch: getOnlySrv.fetch }).reviewAndWait({
      text: "Draft.",
    });
    expect(getOnlyOut.idempotentReplayed).toBe(false);
  });

  it("verifyBatchAndWait rows do not carry idempotentReplayed (use verifyBatch for receipt metadata)", async () => {
    const { fetch } = makeServer((s) => {
      if (s.method === "POST") {
        return {
          status: 202,
          body: { batch_id: "b1", items: [{ task_id: "t1", claim: "Water boils at 100 C." }] },
          headers: { "Idempotent-Replayed": "true" },
        };
      }
      return { body: { task_id: "t1", status: "completed", result: COMPLETED_VERIFICATION } };
    });
    const rows = await new Lenz({ apiKey: "lenz_t", fetch }).verifyBatchAndWait({
      claims: [{ claim: "Water boils at 100 C." }],
    });
    expect(rows).toHaveLength(1);
    expect(
      (rows[0] as unknown as { idempotentReplayed?: boolean }).idempotentReplayed,
    ).toBeUndefined();
  });
});

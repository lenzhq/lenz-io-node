/**
 * `unwrap(request)` and `parseAsync(rawBody, headers)` verify with WebCrypto
 * and must agree with the synchronous `parse` on every input: the same event
 * for a valid delivery, the same `LenzWebhookSignatureError` for everything else.
 */

import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  LenzValidationError,
  LenzWebhooks,
  LenzWebhookSignatureError,
  verifySignature,
  verifySignatureAsync,
} from "../src/index.js";

const SECRET = "whsec_test_async";

function sign(body: Uint8Array | string, secret = SECRET): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

const hooks = new LenzWebhooks({ secret: SECRET, replayWindowSeconds: 1e12 });

type Outcome = { event: unknown } | { error: Record<string, unknown> };

async function settle(run: () => unknown): Promise<Outcome> {
  try {
    return { event: await run() };
  } catch (exc) {
    if (!(exc instanceof LenzWebhookSignatureError)) throw exc;
    const e = exc as unknown as Record<string, unknown>;
    return {
      error: {
        name: exc.name,
        message: exc.message,
        cause: e["cause"],
        fix: e["fix"],
        docUrl: e["docUrl"],
      },
    };
  }
}

const viaParse = (raw: Uint8Array | string, headers: Record<string, string> | Headers) =>
  settle(() => hooks.parse(raw, headers));
const viaParseAsync = (raw: Uint8Array | string, headers: Record<string, string> | Headers) =>
  settle(() => hooks.parseAsync(raw, headers));
const viaUnwrap = (raw: Uint8Array | string, headers: Record<string, string>) =>
  settle(() =>
    hooks.unwrap(new Request("https://example.test/hook", { method: "POST", headers, body: raw })),
  );

describe("canonical deliveries: parse, parseAsync and unwrap agree", () => {
  const now = () => new Date().toISOString();
  const canonicalPayloads: Array<[string, Record<string, unknown>]> = [
    [
      "review.completed",
      {
        event: "review.completed",
        event_id: "evt_rev_1",
        review_id: "rev_1",
        status: "completed",
        attempt: 1,
        delivered_at: now(),
        review: {
          review_id: "rev_1",
          status: "completed",
          result: "issues_found",
          created_at: now(),
          completed_at: now(),
          language: "en",
          credits: { charged: 1 },
          poll_after_seconds: null,
          findings: [],
          failure: null,
        },
      },
    ],
    [
      "review.continuation.completed",
      {
        event: "review.continuation.completed",
        event_id: "evt_cont_1",
        review_id: "rev_1",
        run_id: "run_1",
        status: "completed",
        attempt: 1,
        delivered_at: now(),
        continuation: {
          run_id: "run_1",
          status: "completed",
          progress: { total: 1, completed: 1, failed: 0, remaining: 0 },
          credits: { charged: 1 },
          failure: null,
        },
        review: {
          review_id: "rev_1",
          status: "completed",
          result: "clean",
          created_at: now(),
          completed_at: now(),
          language: "en",
          credits: { charged: 2 },
          poll_after_seconds: null,
          findings: [],
          failure: null,
        },
      },
    ],
    [
      "check.completed",
      {
        event: "check.completed",
        event_id: "evt_chk_1",
        check_id: "chk_1",
        status: "completed",
        attempt: 1,
        delivered_at: now(),
        check: {
          check_id: "chk_1",
          verifier: "fact",
          status: "completed",
          result: "clean",
          created_at: now(),
          completed_at: now(),
          language: "en",
          poll_after_seconds: null,
          credits: { charged: 1 },
          findings: [],
          failure: null,
        },
      },
    ],
    [
      "certificate.timestamped",
      {
        event: "certificate.timestamped",
        event_id: "evt_cert_1",
        certificate_id: "cert_1",
        status: "covered",
        attempt: 1,
        delivered_at: now(),
        coverage: { status: "covered", certificate_id: "cert_1" },
      },
    ],
    [
      "certificate.withdrawn",
      {
        event: "certificate.withdrawn",
        event_id: "evt_cert_2",
        certificate_id: "cert_1",
        status: "withdrawn",
        attempt: 1,
        delivered_at: now(),
        coverage: { status: "withdrawn", certificate_id: "cert_1" },
      },
    ],
  ];

  it.each(canonicalPayloads)(
    "%s: unwrap and parseAsync return what parse returns",
    async (_name, payload) => {
      const raw = Buffer.from(JSON.stringify(payload));
      const headers = { "X-Lenz-Signature": sign(raw) };
      const expected = hooks.parse(raw, headers);
      expect(await hooks.parseAsync(raw, headers)).toEqual(expected);
      expect(
        await hooks.unwrap(
          new Request("https://example.test/hook", { method: "POST", headers, body: raw }),
        ),
      ).toEqual(expected);
    },
  );
});

describe("parse, parseAsync and unwrap agree on edge cases", () => {
  const now = () => new Date().toISOString();
  const good = JSON.stringify({
    event: "check.failed",
    event_id: "evt_1",
    check_id: "chk_1",
    status: "failed",
    attempt: 1,
    delivered_at: now(),
  });
  const goodBytes = new TextEncoder().encode(good);
  const strict = new LenzWebhooks({ secret: SECRET });
  const stale = JSON.stringify({
    event: "check.failed",
    event_id: "evt_stale",
    delivered_at: new Date(Date.now() - 3600_000).toISOString(),
  });

  const inputs: Array<[string, Uint8Array | string, Record<string, string>, LenzWebhooks]> = [
    ["a valid delivery (bytes)", goodBytes, { "X-Lenz-Signature": sign(goodBytes) }, strict],
    ["a valid delivery (string)", good, { "X-Lenz-Signature": sign(good) }, strict],
    ["lower-case header name", good, { "x-lenz-signature": sign(good) }, strict],
    ["a tampered body", good + " ", { "X-Lenz-Signature": sign(good) }, strict],
    ["a wrong secret", good, { "X-Lenz-Signature": sign(good, "whsec_other") }, strict],
    ["a missing header", good, {}, strict],
    ["an empty header", good, { "X-Lenz-Signature": "" }, strict],
    ["no sha256= prefix", good, { "X-Lenz-Signature": sign(good).slice(7) }, strict],
    ["upper-case hex", good, { "X-Lenz-Signature": sign(good).toUpperCase() }, strict],
    ["a truncated signature", good, { "X-Lenz-Signature": sign(good).slice(0, -2) }, strict],
    [
      "a signature with non-hex text",
      good,
      { "X-Lenz-Signature": "sha256=" + "zz".repeat(32) },
      strict,
    ],
    ["a non-ASCII signature", good, { "X-Lenz-Signature": "sha256=" + "é".repeat(32) }, strict],
    ["a stale delivered_at", stale, { "X-Lenz-Signature": sign(stale) }, strict],
    ["a stale delivered_at in a wide window", stale, { "X-Lenz-Signature": sign(stale) }, hooks],
    ["not JSON", "not json", { "X-Lenz-Signature": sign("not json") }, strict],
    ["an empty body", "", { "X-Lenz-Signature": sign("") }, strict],
    ["a JSON array", "[1,2]", { "X-Lenz-Signature": sign("[1,2]") }, strict],
    ["JSON null", "null", { "X-Lenz-Signature": sign("null") }, strict],
    ["a JSON string", '"hi"', { "X-Lenz-Signature": sign('"hi"') }, strict],
    ["a BOM before the JSON", "﻿" + good, { "X-Lenz-Signature": sign("﻿" + good) }, strict],
    [
      "non-ASCII text in the body",
      JSON.stringify({ event: "x.y", event_id: "evt_u", note: "héllo \u{1F600} wörld" }),
      {
        "X-Lenz-Signature": sign(
          JSON.stringify({ event: "x.y", event_id: "evt_u", note: "héllo \u{1F600} wörld" }),
        ),
      },
      strict,
    ],
    [
      "invalid UTF-8 under a valid signature",
      new Uint8Array([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d]),
      {
        "X-Lenz-Signature": sign(
          new Uint8Array([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d]),
        ),
      },
      strict,
    ],
  ];

  it.each(inputs)("%s", async (_name, raw, headers, h) => {
    const run = (fn: "parse" | "parseAsync" | "unwrap") =>
      settle(() =>
        fn === "unwrap"
          ? h.unwrap(
              new Request("https://example.test/hook", {
                method: "POST",
                headers,
                body: raw,
              }),
            )
          : h[fn](raw, headers),
      );
    const expected = await run("parse");
    expect(await run("parseAsync")).toEqual(expected);
    expect(await run("unwrap")).toEqual(expected);
  });

  it("covers both outcomes and Headers object", async () => {
    expect(await viaParse(good, { "X-Lenz-Signature": sign(good) })).toHaveProperty("event");
    expect(await viaParse(good, {})).toHaveProperty("error");
    expect(await viaParseAsync(good, {})).toHaveProperty("error");
    expect(await viaUnwrap(good, {})).toHaveProperty("error");
    const headers = new Headers({ "X-Lenz-Signature": sign(good) });
    expect(await viaParseAsync(good, headers)).toEqual(await viaParse(good, headers));
  });

  it("unwrap reads the body once and accepts ArrayBuffer / Node Buffer", async () => {
    const request = new Request("https://example.test/hook", {
      method: "POST",
      headers: { "X-Lenz-Signature": sign(good) },
      body: good,
    });
    const event = await strict.unwrap(request);
    expect(event.event).toBe("check.failed");
    expect(request.bodyUsed).toBe(true);

    const buf = Buffer.from(good);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
    const headers = { "X-Lenz-Signature": sign(buf) };
    expect((await strict.parseAsync(buf, headers)).event).toBe("check.failed");
    expect((await strict.parseAsync(ab, headers)).event).toBe("check.failed");
  });
});

describe("the bytes that were signed are the bytes that are parsed", () => {
  const strict = new LenzWebhooks({ secret: SECRET });
  const signed = JSON.stringify({
    event: "check.failed",
    event_id: "evt_signed",
    delivered_at: new Date().toISOString(),
  });

  it("parseAsync ignores a caller who changes the buffer while it verifies", async () => {
    const buf = Buffer.from(signed);
    const headers = { "X-Lenz-Signature": sign(buf) };
    const at = buf.indexOf("evt_signed");
    setImmediate(() => buf.write("evt_forged", at));
    const outcome = await strict.parseAsync(buf, headers).then(
      (event) => ({ eventId: event.eventId }),
      (exc: unknown) => ({ error: exc }),
    );
    if ("eventId" in outcome) expect(outcome.eventId).toBe("evt_signed");
    else expect(outcome.error).toBeInstanceOf(LenzWebhookSignatureError);
    expect(buf.toString()).toContain("evt_forged");
  });

  it("unwrap and parse read the bytes as signed", async () => {
    const buf = Buffer.from(signed);
    const headers = { "X-Lenz-Signature": sign(buf) };
    const at = buf.indexOf("evt_signed");
    const pending = strict.unwrap(
      new Request("https://example.test/hook", { method: "POST", headers, body: buf }),
    );
    buf.write("evt_forged", at);
    expect((await pending).eventId).toBe("evt_signed");

    const buf2 = Buffer.from(signed);
    expect(strict.parse(buf2, { "X-Lenz-Signature": sign(buf2) }).eventId).toBe("evt_signed");
  });
});

describe("a body that is not bytes", () => {
  const strict = new LenzWebhooks({ secret: SECRET });
  const headers = { "X-Lenz-Signature": "sha256=" + "0".repeat(64) };
  const hostile: Array<[string, unknown]> = [
    ["{} from express.json()", {}],
    ["a parsed object", { event: "review.completed", event_id: "evt_1" }],
    ["null", null],
    ["undefined", undefined],
    ["a number", 42],
    ["an array", [1, 2]],
  ];

  it.each(hostile)(
    "%s is the local argument error, naming the body parser, on every path",
    async (_n, body) => {
      const message = /body parser ran before LenzWebhooks/;
      expect(() => strict.parse(body as never, headers)).toThrow(LenzValidationError);
      expect(() => strict.parse(body as never, headers)).toThrow(message);
      await expect(strict.parseAsync(body as never, headers)).rejects.toThrow(LenzValidationError);
      await expect(strict.parseAsync(body as never, headers)).rejects.toThrow(message);
    },
  );

  it("a DataView, Uint16Array, and sub-slice Uint8Array are read as the bytes they cover", async () => {
    let text = JSON.stringify({ event: "x.y", event_id: "evt_view" });
    if (text.length % 2) text += " ";
    const bytes = new TextEncoder().encode(text);
    expect(bytes.length % 2).toBe(0);
    const h = { "X-Lenz-Signature": sign(bytes) };
    const u16 = new Uint16Array(bytes.buffer.slice(0));
    const dv = new DataView(bytes.buffer.slice(0));
    for (const view of [u16, dv]) {
      expect(strict.parse(view as never, h).eventId).toBe("evt_view");
      expect((await strict.parseAsync(view as never, h)).eventId).toBe("evt_view");
    }
    const big = new Uint8Array(bytes.length + 8);
    big.set(bytes, 4);
    const part = new Uint8Array(big.buffer, 4, bytes.length);
    expect(strict.parse(part, h).eventId).toBe("evt_view");
    expect((await strict.parseAsync(part, h)).eventId).toBe("evt_view");
  });
});

describe("the secret, header values, and consumed Request", () => {
  const strict = new LenzWebhooks({ secret: SECRET });
  const body = JSON.stringify({ event: "x.y", event_id: "evt_arr" });
  const good = sign(body);

  it("refuses empty secret on both verify functions", async () => {
    const sig = sign("{}", "");
    expect(() => verifySignature("{}", sig, "")).toThrow(/non-empty/);
    await expect(verifySignatureAsync("{}", sig, "")).rejects.toThrow(/non-empty/);
  });

  it("handles array header values consistently on both paths", async () => {
    const headers = { "X-Lenz-Signature": [good, "sha256=other"] } as never;
    expect(strict.parse(body, headers).eventId).toBe("evt_arr");
    expect((await strict.parseAsync(body, headers)).eventId).toBe("evt_arr");

    const wrong = { "X-Lenz-Signature": ["sha256=other", good] } as never;
    expect(() => strict.parse(body, wrong)).toThrow(/signature mismatch/);
    await expect(strict.parseAsync(body, wrong)).rejects.toThrow(/signature mismatch/);

    const empty = { "X-Lenz-Signature": [] } as never;
    expect(() => strict.parse(body, empty)).toThrow(/Missing webhook signature/);
    await expect(strict.parseAsync(body, empty)).rejects.toThrow(/Missing webhook signature/);
  });

  it("rejects unwrap on a Request whose body was already read", async () => {
    const request = new Request("https://example.test/hook", {
      method: "POST",
      headers: { "X-Lenz-Signature": sign("{}") },
      body: "{}",
    });
    await request.text();
    await expect(strict.unwrap(request)).rejects.toThrow(/unwrap before reading the body/);
  });
});

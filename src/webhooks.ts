/**
 * Webhook signature verification + typed event parsing (`2027-02-01`).
 *
 * The Lenz Public API delivers lifecycle events as HMAC-SHA256-signed JSON
 * POSTs to a customer-supplied `webhook_url`:
 *
 *   - `LenzWebhooks({ secret }).parse(rawBody, headers)` — synchronous (Node).
 *   - `LenzWebhooks({ secret }).parseAsync(rawBody, headers)` — WebCrypto (any runtime).
 *   - `LenzWebhooks({ secret }).unwrap(request)` — WebCrypto from a standard `Request`.
 *   - `verifySignature` / `verifySignatureAsync` — low-level HMAC check only.
 */

import { LenzValidationError, LenzWebhookSignatureError } from "./errors.js";
import { asObject, has } from "./events.js";
import type {
  CertificateTimestamped,
  CertificateWithdrawn,
  WebhookEvent,
  WebhookEventBase,
} from "./events.js";
import type {
  CheckResult,
  CheckWebhookPayload,
  Coverage,
  ReviewContinuation,
  ReviewContinuationWebhookPayload,
  ReviewFull,
} from "./types.js";

function argumentError(
  message: string,
  param: string,
  code: "invalid_argument" | "invalid_option" = "invalid_argument",
): LenzValidationError {
  const err = new LenzValidationError({ message, code });
  err.param = param;
  return err;
}

export const SIGNATURE_HEADER = "X-Lenz-Signature";
const SIGNATURE_PREFIX = "sha256=";
export const DEFAULT_REPLAY_WINDOW_SECONDS = 300;

/** The raw request body: a string (encoded as UTF-8), or bytes. A Node `Buffer` is a `Uint8Array`. */
type RawBody = string | Uint8Array;

/** Request headers: a `Headers`, or a plain object (`req.headers`). */
type HeaderBag = Record<string, string | string[] | undefined> | Headers;

/** What the WebCrypto path also takes: the `ArrayBuffer` a `Request` reads. */
type RawBodyAsync = RawBody | ArrayBuffer;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

const NOT_BYTES =
  "The webhook body must be the raw request body: a string, bytes (a Uint8Array or Node buffer) or an " +
  "ArrayBuffer. A body parser ran before LenzWebhooks and replaced it (an object, null or " +
  "undefined): use express.raw({ type: 'application/json' }) in Express, or " +
  "`await request.arrayBuffer()` (or `unwrap(request)`) with a Request.";

function snapshot(body: unknown): Uint8Array {
  if (typeof body === "string") {
    return encoder.encode(body);
  }
  if (ArrayBuffer.isView(body)) {
    return new Uint8Array(body.buffer, body.byteOffset, body.byteLength).slice();
  }
  if (Object.prototype.toString.call(body) === "[object ArrayBuffer]") {
    return new Uint8Array(body as ArrayBuffer).slice();
  }
  throw argumentError(NOT_BYTES, "body");
}

function requireSecret(secret: string): void {
  if (!secret) {
    throw argumentError(
      "Webhook verification requires a non-empty secret. Get it from /api-credentials.",
      "secret",
    );
  }
}

function hex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

function missingSignature(): LenzWebhookSignatureError {
  return new LenzWebhookSignatureError({
    message: "Missing webhook signature",
    cause: `No ${SIGNATURE_HEADER} header on the request.`,
    fix: "Inspect the webhook delivery in /api-credentials to confirm the secret is set.",
    docUrl: "https://lenz.io/docs/webhooks",
  });
}

function signatureMismatch(): LenzWebhookSignatureError {
  return new LenzWebhookSignatureError({
    message: "Webhook signature mismatch",
    cause: "HMAC of the raw body using your secret does not match X-Lenz-Signature.",
    fix: "Verify the secret in /api-credentials matches the one you configured here.",
    docUrl: "https://lenz.io/docs/webhooks",
  });
}

type NodeCrypto = Pick<typeof import("node:crypto"), "createHmac" | "timingSafeEqual">;

let nodeCrypto: NodeCrypto | undefined;

function loadNodeCrypto(): NodeCrypto {
  if (nodeCrypto) return nodeCrypto;
  const proc = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process;
  const mod =
    typeof proc?.getBuiltinModule === "function"
      ? (proc.getBuiltinModule("crypto") as NodeCrypto | undefined)
      : undefined;
  if (!mod) {
    throw new Error(
      "LenzWebhooks.parse() is synchronous and needs Node's crypto module, which this " +
        "runtime does not provide (it is there on Node 22.12 or later). Use " +
        "`await webhooks.unwrap(request)` or `await webhooks.parseAsync(rawBody, headers)`, " +
        "which verify with WebCrypto and run anywhere.",
    );
  }
  nodeCrypto = mod;
  return mod;
}

function sign(body: Uint8Array, secret: string): string {
  const mac = loadNodeCrypto().createHmac("sha256", secret).update(body).digest("hex");
  return `${SIGNATURE_PREFIX}${mac}`;
}

function verifyBytes(bytes: Uint8Array, signature: string, secret: string): true {
  const expected = encoder.encode(sign(bytes, secret));
  const given = encoder.encode(signature);
  if (expected.length !== given.length || !loadNodeCrypto().timingSafeEqual(expected, given)) {
    throw signatureMismatch();
  }
  return true;
}

export function verifySignature(rawBody: RawBody, signature: string, secret: string): true {
  requireSecret(secret);
  if (!signature) throw missingSignature();
  return verifyBytes(snapshot(rawBody), signature, secret);
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

async function signAsync(body: Uint8Array, secret: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("LenzWebhooks needs WebCrypto (globalThis.crypto.subtle), which is missing.");
  }
  const key = await subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await subtle.sign("HMAC", key, new Uint8Array(body)));
  return `${SIGNATURE_PREFIX}${hex(mac)}`;
}

async function verifyBytesAsync(
  bytes: Uint8Array,
  signature: string,
  secret: string,
): Promise<true> {
  const expected = encoder.encode(await signAsync(bytes, secret));
  if (!constantTimeEqual(expected, encoder.encode(signature))) throw signatureMismatch();
  return true;
}

/** `verifySignature` with WebCrypto — works wherever `crypto.subtle` exists. */
export async function verifySignatureAsync(
  rawBody: RawBodyAsync,
  signature: string,
  secret: string,
): Promise<true> {
  requireSecret(secret);
  if (!signature) throw missingSignature();
  const bytes = snapshot(rawBody);
  return verifyBytesAsync(bytes, signature, secret);
}

export type {
  CertificateTimestamped,
  CertificateWithdrawn,
  CheckCancelled,
  CheckCompleted,
  CheckEvent,
  CheckEventBase,
  CheckFailed,
  ReviewCancelled,
  ReviewCompleted,
  ReviewContinuationCancelled,
  ReviewContinuationCompleted,
  ReviewContinuationEvent,
  ReviewContinuationEventBase,
  ReviewContinuationFailed,
  ReviewEvent,
  ReviewEventBase,
  ReviewFailed,
  WebhookEvent,
  WebhookEventBase,
  WebhookEventKind,
  WebhookEventMap,
} from "./events.js";
import { hasValidFindings } from "./verdicts.js";
export { isEvent } from "./events.js";

function buildEvent(payload: Record<string, unknown>): WebhookEvent {
  const event = String(payload["event"] ?? "");
  const base: WebhookEventBase = {
    event,
    eventId: typeof payload["event_id"] === "string" ? payload["event_id"] : "",
    attempt: Number(payload["attempt"] ?? 1) || 1,
    deliveredAt: String(payload["delivered_at"] ?? ""),
    status: String(payload["status"] ?? ""),
    raw: payload,
  };

  if (event === "certificate.timestamped" || event === "certificate.withdrawn") {
    const coverage = (asObject(payload["coverage"]) ?? {}) as Coverage;
    const certEvent: CertificateTimestamped | CertificateWithdrawn = {
      ...base,
      event,
      coverage,
    };
    if (typeof payload["certificate_id"] === "string") {
      certEvent.certificateId = payload["certificate_id"];
    } else if (typeof coverage.certificate_id === "string") {
      certEvent.certificateId = coverage.certificate_id;
    }
    if (typeof payload["check_id"] === "string") {
      certEvent.checkId = payload["check_id"];
    }
    if (typeof payload["review_id"] === "string") {
      certEvent.reviewId = payload["review_id"];
    }
    return certEvent;
  }

  if (
    event === "review.continuation.completed" ||
    event === "review.continuation.failed" ||
    event === "review.continuation.cancelled"
  ) {
    const review = asObject(payload["review"]);
    const continuation = asObject(payload["continuation"]);
    if (review && continuation && hasValidFindings(review["findings"])) {
      const reviewId = typeof payload["review_id"] === "string" ? payload["review_id"] : "";
      const runId = has(payload, "run_id")
        ? typeof payload["run_id"] === "string"
          ? payload["run_id"]
          : ""
        : typeof continuation["run_id"] === "string"
          ? continuation["run_id"]
          : "";
      return {
        ...base,
        event,
        reviewId,
        runId,
        continuation: continuation as unknown as ReviewContinuation,
        review: review as unknown as ReviewFull,
        raw: payload as ReviewContinuationWebhookPayload & Record<string, unknown>,
      };
    }
  }

  if (event === "review.completed" || event === "review.failed" || event === "review.cancelled") {
    const review = asObject(payload["review"]);
    if (review && hasValidFindings(review["findings"])) {
      return {
        ...base,
        event,
        reviewId: String(payload["review_id"] ?? review["review_id"] ?? ""),
        review: review as unknown as ReviewFull,
      };
    }
  }

  if (event === "check.completed" || event === "check.failed" || event === "check.cancelled") {
    const check = asObject(payload["check"]);
    if (check && hasValidFindings(check["findings"])) {
      return {
        ...base,
        event,
        checkId: String(payload["check_id"] ?? check["check_id"] ?? ""),
        check: check as unknown as CheckResult,
        raw: payload as CheckWebhookPayload & Record<string, unknown>,
      };
    }
  }

  return base;
}

export interface LenzWebhooksOptions {
  secret: string;
  replayWindowSeconds?: number;
}

export class LenzWebhooks {
  private secret: string;
  private replayWindow: number;

  constructor(opts: LenzWebhooksOptions) {
    if (opts === null || typeof opts !== "object" || Array.isArray(opts)) {
      throw argumentError(
        "LenzWebhooks takes an options object: { secret }.",
        "options",
        "invalid_option",
      );
    }
    if (!opts.secret) {
      throw argumentError(
        "LenzWebhooks requires a non-empty secret. Get it from /api-credentials.",
        "secret",
        "invalid_option",
      );
    }
    this.secret = opts.secret;
    this.replayWindow = opts.replayWindowSeconds ?? DEFAULT_REPLAY_WINDOW_SECONDS;
  }

  /** Verify and parse a delivery synchronously with Node's `crypto`. */
  parse(rawBody: RawBody, headers: HeaderBag): WebhookEvent {
    const sig = this.lookupHeader(headers, SIGNATURE_HEADER);
    requireSecret(this.secret);
    if (!sig) throw missingSignature();
    const bytes = snapshot(rawBody);
    verifyBytes(bytes, sig, this.secret);
    return this.finish(bytes);
  }

  /** Verify and parse a delivery with WebCrypto (Workers, Deno, Bun, Node, edge). */
  async parseAsync(rawBody: RawBodyAsync, headers: HeaderBag): Promise<WebhookEvent> {
    const sig = this.lookupHeader(headers, SIGNATURE_HEADER);
    requireSecret(this.secret);
    if (!sig) throw missingSignature();
    const bytes = snapshot(rawBody);
    await verifyBytesAsync(bytes, sig, this.secret);
    return this.finish(bytes);
  }

  /** Verify and parse a delivery from a standard `Request` (WebCrypto). */
  async unwrap(request: Request): Promise<WebhookEvent> {
    if (request === null || typeof request !== "object") {
      throw argumentError("unwrap() takes the incoming Request.", "request");
    }
    if (request.bodyUsed) {
      throw new Error(
        "LenzWebhooks.unwrap(request) found the body already read. Call unwrap before reading " +
          "the body (request.json(), request.text(), a middleware): the signature covers the raw bytes.",
      );
    }
    const rawBody = await request.arrayBuffer();
    return this.parseAsync(rawBody, request.headers);
  }

  private finish(bytes: Uint8Array): WebhookEvent {
    const text = decoder.decode(bytes);
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch (exc) {
      throw new LenzWebhookSignatureError({
        message: "Webhook body is not valid JSON",
        cause: String(exc),
        fix: "The signature verified but the body is malformed. Check your reverse proxy isn't rewriting payloads.",
        docUrl: "https://lenz.io/docs/webhooks",
      });
    }

    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
      throw new LenzWebhookSignatureError({
        message: "Webhook body must be a JSON object",
        cause: `Got ${typeof payload}.`,
        fix: "Confirm the request comes from Lenz; an upstream proxy may be wrapping the body.",
        docUrl: "https://lenz.io/docs/webhooks",
      });
    }

    const obj = payload as Record<string, unknown>;
    this.checkReplay(obj);
    return buildEvent(obj);
  }

  private lookupHeader(headers: HeaderBag, name: string): string {
    if (headers === null || typeof headers !== "object") {
      throw argumentError("Webhook headers must be an object or a Headers.", "headers");
    }
    if (typeof (headers as Headers).get === "function") {
      const v = (headers as Headers).get(name);
      return v ? String(v) : "";
    }
    const h = headers as Record<string, string | string[] | undefined>;
    const v = h[name] ?? h[name.toLowerCase()] ?? h[name.toUpperCase()];
    return (Array.isArray(v) ? v[0] : v) ?? "";
  }

  private checkReplay(payload: Record<string, unknown>): void {
    const raw = payload["delivered_at"];
    if (!raw) return;
    const ts = new Date(String(raw));
    if (Number.isNaN(ts.getTime())) return;
    const ageSec = (Date.now() - ts.getTime()) / 1000;
    if (ageSec > this.replayWindow) {
      throw new LenzWebhookSignatureError({
        message: "Webhook delivered_at is outside the replay window",
        cause: `Payload is ${Math.round(ageSec)}s old; window is ${this.replayWindow}s.`,
        fix: "Confirm your server clock is in sync; raise replayWindowSeconds if you intentionally batch deliveries.",
        docUrl: "https://lenz.io/docs/webhooks",
      });
    }
  }
}

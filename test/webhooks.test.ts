import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  LenzWebhooks,
  LenzWebhookSignatureError,
  isEvent,
  verifySignature,
  type CertificateTimestamped,
  type CertificateWithdrawn,
  type CheckCompleted,
  type ReviewCompleted,
  type ReviewFailed,
  type WebhookEvent,
} from "../src/index.js";

const SECRET = "whsec_test_abc123";

function sign(body: Buffer | string, secret = SECRET): string {
  const buf = typeof body === "string" ? Buffer.from(body) : body;
  return `sha256=${createHmac("sha256", secret).update(buf).digest("hex")}`;
}

function payload(event: string, extra: Record<string, unknown> = {}): Buffer {
  return Buffer.from(
    JSON.stringify({
      event,
      event_id: "evt_abc123",
      attempt: 1,
      delivered_at: new Date().toISOString(),
      ...extra,
    }),
  );
}

function makeReview(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    review_id: "rev_1",
    status: "completed",
    result: "issues_found",
    created_at: "2027-02-01T10:00:00Z",
    completed_at: "2027-02-01T10:01:00Z",
    language: "en",
    credits: { charged: 2 },
    poll_after_seconds: null,
    findings: [
      {
        item_id: "itm_0001",
        index: 0,
        verifier: "fact",
        status: "completed",
        triage: "fix",
        statement: "The Eiffel Tower is in Berlin.",
        positions: [{ start: 0, end: 30, text: "The Eiffel Tower is in Berlin." }],
        verdict: "Contradicted",
        confidence: "high",
        rationale: "The Eiffel Tower is in Paris, France.",
        suggestion: { rewrite: "The Eiffel Tower is in Paris.", edits: [] },
        fact: { sources: [], url: "https://lenz.io/workbench/abc" },
        citation: null,
        failure: null,
      },
    ],
    failure: null,
    ...overrides,
  };
}

describe("verifySignature", () => {
  it("returns true on valid signature and rejects tampered or missing signatures", () => {
    const body = Buffer.from('{"x":1}');
    expect(verifySignature(body, sign(body), SECRET)).toBe(true);
    expect(() => verifySignature(Buffer.from('{"x":1} '), sign(body), SECRET)).toThrow(
      LenzWebhookSignatureError,
    );
    expect(() => verifySignature(Buffer.from("{}"), "", SECRET)).toThrow(LenzWebhookSignatureError);
  });
});

describe("LenzWebhooks", () => {
  const wh = new LenzWebhooks({ secret: SECRET });

  it("constructor requires non-empty secret", () => {
    expect(() => new LenzWebhooks({ secret: "" })).toThrow(/non-empty secret/);
    expect(() => new LenzWebhooks(null as never)).toThrow(/options object/);
  });

  it("rejects tampered body, missing header, replay window expiry, and malformed JSON", () => {
    const body = payload("review.completed", { review_id: "rev_1", review: makeReview() });
    expect(() =>
      wh.parse(Buffer.concat([body, Buffer.from("x")]), { "X-Lenz-Signature": sign(body) }),
    ).toThrow(/mismatch/i);
    expect(() => wh.parse(body, {})).toThrow(LenzWebhookSignatureError);

    const old = new Date(Date.now() - 600_000).toISOString();
    const stale = Buffer.from(
      JSON.stringify({ event: "review.completed", event_id: "evt_old", delivered_at: old }),
    );
    expect(() => wh.parse(stale, { "X-Lenz-Signature": sign(stale) })).toThrow(/replay/i);

    const bad = Buffer.from("not json {");
    expect(() => wh.parse(bad, { "X-Lenz-Signature": sign(bad) })).toThrow(
      LenzWebhookSignatureError,
    );
  });

  it("parses review.completed, review.failed, and review.cancelled", () => {
    const body = payload("review.completed", {
      review_id: "rev_1",
      status: "completed",
      review: makeReview(),
    });
    const evt = wh.parse(body, { "x-lenz-signature": sign(body) });
    expect(isEvent(evt, "review.completed")).toBe(true);
    const r = evt as ReviewCompleted;
    expect(r.eventId).toBe("evt_abc123");
    expect(r.reviewId).toBe("rev_1");
    expect(r.review.result).toBe("issues_found");
    expect(r.review.findings[0]?.verdict).toBe("Contradicted");

    const failedBody = payload("review.failed", {
      review_id: "rev_2",
      status: "failed",
      review: makeReview({
        review_id: "rev_2",
        status: "failed",
        result: "unchecked",
        findings: [],
        failure: {
          code: "no_checkable_claim",
          detail: "No checkable statements found.",
          failure_class: "invalid_input",
          retryable: false,
          hint: "Send text with factual statements.",
          docs_url: "https://lenz.io/docs/errors",
        },
      }),
    });
    const failed = wh.parse(failedBody, { "X-Lenz-Signature": sign(failedBody) }) as ReviewFailed;
    expect(isEvent(failed, "review.failed")).toBe(true);
    expect(failed.review.failure?.code).toBe("no_checkable_claim");

    const cancelledBody = payload("review.cancelled", {
      review_id: "rev_3",
      status: "cancelled",
      review: makeReview({ review_id: "rev_3", status: "cancelled", result: "unchecked" }),
    });
    const cancelled = wh.parse(cancelledBody, { "X-Lenz-Signature": sign(cancelledBody) });
    expect(isEvent(cancelled, "review.cancelled")).toBe(true);
  });

  it("preserves eventId across retries for deduplication", () => {
    const first = payload("review.completed", {
      event_id: "evt_same",
      attempt: 1,
      review_id: "rev_1",
      review: makeReview(),
    });
    const retry = payload("review.completed", {
      event_id: "evt_same",
      attempt: 2,
      review_id: "rev_1",
      review: makeReview(),
    });
    const a = wh.parse(first, { "X-Lenz-Signature": sign(first) }) as ReviewCompleted;
    const b = wh.parse(retry, { "X-Lenz-Signature": sign(retry) }) as ReviewCompleted;
    expect(b.attempt).toBe(2);
    expect(b.eventId).toBe(a.eventId);
  });

  it("parses check.completed and narrows with isEvent", () => {
    const body = payload("check.completed", {
      check_id: "chk_1",
      status: "completed",
      check: {
        check_id: "chk_1",
        verifier: "fact",
        status: "completed",
        result: "clean",
        created_at: "2027-02-01T10:00:00Z",
        completed_at: "2027-02-01T10:00:10Z",
        language: "en",
        poll_after_seconds: null,
        credits: { charged: 1 },
        findings: [],
        failure: null,
      },
    });
    const evt: WebhookEvent = wh.parse(body, { "X-Lenz-Signature": sign(body) });
    expect(isEvent(evt, "check.completed")).toBe(true);
    expect((evt as CheckCompleted).checkId).toBe("chk_1");
  });

  it("parses certificate.timestamped and certificate.withdrawn", () => {
    const tsBody = payload("certificate.timestamped", {
      certificate_id: "cert_9f2c",
      check_id: "chk_1",
      status: "covered",
      coverage: {
        status: "covered",
        reasons: [],
        certificate_id: "cert_9f2c",
        certificate_url: "https://lenz.io/certificate/cert_9f2c",
        as_of: "2027-02-01T10:00:00+00:00",
        currency: "EUR",
        cap: 10000,
        aggregate: 500000,
        terms_version: "v1",
      },
    });
    const ts = wh.parse(tsBody, { "X-Lenz-Signature": sign(tsBody) }) as CertificateTimestamped;
    expect(isEvent(ts, "certificate.timestamped")).toBe(true);
    expect(ts.certificateId).toBe("cert_9f2c");
    expect(ts.checkId).toBe("chk_1");
    expect(ts.coverage.cap).toBe(10000);

    const wdBody = payload("certificate.withdrawn", {
      review_id: "rev_1",
      status: "withdrawn",
      coverage: { status: "withdrawn", certificate_id: "cert_9f2c" },
    });
    const wd = wh.parse(wdBody, { "X-Lenz-Signature": sign(wdBody) }) as CertificateWithdrawn;
    expect(isEvent(wd, "certificate.withdrawn")).toBe(true);
    expect(wd.certificateId).toBe("cert_9f2c");
    expect(wd.reviewId).toBe("rev_1");
  });

  it("handles unknown events and malformed review events gracefully as WebhookEventBase", () => {
    const unknown = payload("future.event", { status: "ok" });
    const evt = wh.parse(unknown, { "X-Lenz-Signature": sign(unknown) });
    expect(evt.event).toBe("future.event");

    const missingReview = payload("review.completed", { review_id: "rev_1" });
    const evt2 = wh.parse(missingReview, { "X-Lenz-Signature": sign(missingReview) });
    expect(isEvent(evt2, "review.completed")).toBe(false);
    expect("review" in evt2).toBe(false);
  });
});

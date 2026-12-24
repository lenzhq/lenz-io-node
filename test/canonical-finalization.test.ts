import { createHmac } from "node:crypto";

import { describe, expect, expectTypeOf, it, vi } from "vitest";

import {
  Lenz,
  LenzInvalidResponseError,
  LenzNotFoundError,
  LenzValidationError,
  LenzWebhooks,
  ReviewFailedError,
  isEvent,
  isFlagged,
  type CertificateListPage,
  type CertificateTimestamped,
  type CertificateWithdrawn,
  type CheckListPage,
  type CheckSummary,
  type Coverage,
  type VerifierKind,
  type WarrantyCertificate,
  type WebhookEvent,
} from "../src/index.js";

interface RecordedCall {
  url: string;
  init: RequestInit;
}

function makeFetch(
  replies: Array<{
    status?: number;
    body?: unknown;
    headers?: Record<string, string>;
  }>,
): { fetch: typeof fetch; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  let idx = 0;
  const mock = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init: init ?? {} });
    const reply = replies[Math.min(idx++, replies.length - 1)] ?? { status: 200, body: {} };
    return new Response(JSON.stringify(reply.body ?? {}), {
      status: reply.status ?? 200,
      headers: {
        "content-type": "application/json",
        "x-request-id": `req-${idx}`,
        ...(reply.headers ?? {}),
      },
    });
  }) as unknown as typeof fetch;
  return { fetch: mock, calls };
}

function sentJson(call: RecordedCall): Record<string, unknown> {
  return JSON.parse(String(call.init.body)) as Record<string, unknown>;
}

const SECRET = "whsec_canonical_test_123";
const hooks = new LenzWebhooks({ secret: SECRET, replayWindowSeconds: 1e12 });

function signAndParse(payload: Record<string, unknown>): WebhookEvent {
  const raw = Buffer.from(JSON.stringify(payload));
  const sig = `sha256=${createHmac("sha256", SECRET).update(raw).digest("hex")}`;
  return hooks.parse(raw, { "X-Lenz-Signature": sig });
}

// ── 1. Top-level suggest_edits & escalate hygiene ─────────────────────────

describe("canonical request serialization: suggest_edits and escalate", () => {
  it("review() sends suggest_edits at top level with no escalate block", async () => {
    const { fetch, calls } = makeFetch([
      { status: 202, body: { review_id: "r1", status: "queued" } },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    await client.review({ text: "Water boils at 90C.", suggestEdits: true, maxChecks: 10 });

    const body = sentJson(calls[0]!);
    expect(body).toEqual({
      text: "Water boils at 90C.",
      visibility: "private",
      max_checks: 10,
      suggest_edits: true,
    });
    expect("escalate" in body).toBe(false);
  });

  it("review() only emits escalate when deprecated escalation params are passed", async () => {
    const { fetch, calls } = makeFetch([
      { status: 202, body: { review_id: "r2", status: "queued" } },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    await client.review({
      text: "Water boils at 90C.",
      suggestEdits: true,
      maxVerifications: 3,
      verdicts: ["False"],
    });

    const body = sentJson(calls[0]!);
    expect(body["suggest_edits"]).toBe(true);
    expect(body["escalate"]).toEqual({
      verdicts: ["False"],
      max_verifications: 3,
    });
  });

  it("reviewFile() sends suggest_edits as top-level form field without escalate", async () => {
    const { fetch, calls } = makeFetch([
      { status: 202, body: { review_id: "rf1", status: "queued" } },
      { status: 202, body: { review_id: "rf2", status: "queued" } },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    await client.reviewFile(new Uint8Array([1, 2, 3]), {
      filename: "draft.docx",
      suggestEdits: true,
      maxChecks: 15,
    });
    await client.reviewFile(new Uint8Array([1, 2, 3]), {
      filename: "draft.docx",
      suggestEdits: false,
    });

    const form1 = calls[0]!.init.body as FormData;
    expect(form1.get("suggest_edits")).toBe("true");
    expect(form1.get("max_checks")).toBe("15");
    expect(form1.get("escalate")).toBeNull();

    const form2 = calls[1]!.init.body as FormData;
    expect(form2.get("suggest_edits")).toBe("false");
    expect(form2.get("escalate")).toBeNull();
  });

  it("reviewFile() keeps explicit deprecated escalate fields in escalate while suggestEdits stays top-level", async () => {
    const { fetch, calls } = makeFetch([
      { status: 202, body: { review_id: "rf3", status: "queued" } },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    await client.reviewFile(new Uint8Array([1, 2, 3]), {
      filename: "draft.pdf",
      suggestEdits: true,
      maxAssessments: 8,
    });

    const form = calls[0]!.init.body as FormData;
    expect(form.get("suggest_edits")).toBe("true");
    expect(JSON.parse(String(form.get("escalate")))).toEqual({ max_assessments: 8 });
  });

  it("reviewFile() gives flat suggestEdits precedence over nested escalate.suggestEdits without conflicting wire keys", async () => {
    const { fetch, calls } = makeFetch([
      { status: 202, body: { review_id: "rf4", status: "queued" } },
      { status: 202, body: { review_id: "rf5", status: "queued" } },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    await client.reviewFile(new Uint8Array([1, 2, 3]), {
      filename: "draft.pdf",
      escalate: { maxAssessments: 5, suggestEdits: true },
      suggestEdits: false,
    });
    const form1 = calls[0]!.init.body as FormData;
    expect(form1.get("suggest_edits")).toBe("false");
    expect(JSON.parse(String(form1.get("escalate")))).toEqual({ max_assessments: 5 });

    await client.reviewFile(new Uint8Array([1, 2, 3]), {
      filename: "draft.pdf",
      escalate: { suggestEdits: true },
      suggestEdits: false,
    });
    const form2 = calls[1]!.init.body as FormData;
    expect(form2.get("suggest_edits")).toBe("false");
    expect(form2.get("escalate")).toBeNull();
  });
});

// ── 2. verifiers option on review / reviewAndWait / reviewFile / reviewFileAndWait ──

describe("verifiers option on review surfaces", () => {
  const STRIPPED_COMPLETED_REVIEW = {
    review_id: "rev_v1",
    view: "full",
    status: "completed",
    result: "clean",
    created_at: "2026-12-15T10:00:00Z",
    completed_at: "2026-12-15T10:00:10Z",
    language: "en",
    poll_after_seconds: null,
    progress: null,
    stats: {
      completed: 1,
      triage: { fix: 0, review: 0, ok: 1, not_checked: 0 },
      failed: 0,
      unchecked: 0,
      sources: 2,
      domains: 2,
    },
    warnings: [],
    credits: { charged: 1 },
    findings: [],
    unchecked: [],
    failure: null,
  };

  it("review() and reviewAndWait() serialize deduplicated verifiers at top level", async () => {
    const { fetch, calls } = makeFetch([
      { status: 202, body: { review_id: "rev_v1", status: "queued" } },
      { status: 202, body: { review_id: "rev_v1", status: "queued" } },
      { status: 200, body: STRIPPED_COMPLETED_REVIEW },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    await client.review({
      text: "Sample draft.",
      verifiers: ["citation", "fact", "citation"],
    });
    expect(sentJson(calls[0]!)["verifiers"]).toEqual(["citation", "fact"]);
    expect(sentJson(calls[0]!)["escalate"]).toBeUndefined();

    const completed = await client.reviewAndWait(
      {
        text: "Sample draft.",
        verifiers: ["fact", "math", "logic", "reference"],
      },
      { timeoutMs: 1000 },
    );
    expect(completed.review_id).toBe("rev_v1");
    expect(sentJson(calls[1]!)["verifiers"]).toEqual(["fact", "math", "logic", "reference"]);
  });

  it("review() and reviewFile() accept verifiers: ['reference']", async () => {
    const { fetch, calls } = makeFetch([
      { status: 202, body: { review_id: "rev_ref1", status: "queued" } },
      { status: 202, body: { review_id: "rev_ref2", status: "queued" } },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    await client.review({
      text: "See Section 4.2 below.",
      verifiers: ["reference"],
    });
    expect(sentJson(calls[0]!)["verifiers"]).toEqual(["reference"]);

    await client.reviewFile(new Uint8Array([1, 2, 3]), {
      filename: "report.docx",
      verifiers: ["reference"],
    });
    const form = calls[1]!.init.body as FormData;
    expect(JSON.parse(String(form.get("verifiers")))).toEqual(["reference"]);
  });

  it("check() rejects review-only verifiers ('visual' and 'reference') client-side", async () => {
    const { fetch, calls } = makeFetch([]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    for (const unsupported of ["visual", "reference"] as const) {
      await expect(
        client.check({ verifier: unsupported, items: ["Sample statement."] }),
      ).rejects.toMatchObject({
        name: "LenzValidationError",
        code: "invalid_argument",
        param: "verifier",
      });
    }
    expect(calls).toHaveLength(0);
  });

  it("reviewFile() and reviewFileAndWait() serialize verifiers as JSON form field", async () => {
    const { fetch, calls } = makeFetch([
      { status: 202, body: { review_id: "rev_v1", status: "queued" } },
      { status: 202, body: { review_id: "rev_v1", status: "queued" } },
      { status: 200, body: STRIPPED_COMPLETED_REVIEW },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    await client.reviewFile(new Uint8Array([1, 2, 3]), {
      filename: "chart.png",
      verifiers: ["visual", "fact"],
    });
    const form1 = calls[0]!.init.body as FormData;
    expect(JSON.parse(String(form1.get("verifiers")))).toEqual(["visual", "fact"]);
    expect(form1.get("escalate")).toBeNull();

    const done = await client.reviewFileAndWait(new Uint8Array([1, 2, 3]), {
      filename: "paper.pdf",
      verifiers: ["citation", "math", "logic"],
      timeoutMs: 1000,
    });
    expect(done.status).toBe("completed");
    const form2 = calls[1]!.init.body as FormData;
    expect(JSON.parse(String(form2.get("verifiers")))).toEqual(["citation", "math", "logic"]);
  });

  it("validates verifiers client-side before making network requests", async () => {
    const { fetch, calls } = makeFetch([]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    const invalidInputs: unknown[] = [[], null, "fact", ["unknown"], ["fact", 42], [""]];
    for (const bad of invalidInputs) {
      await expect(
        client.review({ text: "Hello.", verifiers: bad as VerifierKind[] }),
      ).rejects.toMatchObject({
        code: "invalid_argument",
        param: "verifiers",
      });
      await expect(
        client.reviewFile(new Uint8Array([1]), {
          filename: "a.docx",
          verifiers: bad as VerifierKind[],
        }),
      ).rejects.toMatchObject({
        code: "invalid_argument",
        param: "verifiers",
      });
    }
    expect(calls).toHaveLength(0);
  });
});

// ── 3. listChecks, deleteCheck, listCertificates, getCertificate ──────────

describe("check history and delete methods", () => {
  const CHECK_ITEM: CheckSummary = {
    check_id: "chk_abc123",
    verifier: "fact",
    status: "completed",
    result: "issues_found",
    review_id: "rev_parent",
    created_at: "2026-12-15T10:00:00Z",
    completed_at: "2026-12-15T10:00:25Z",
    language: "en",
    stats: {
      completed: 2,
      checked: 2,
      issues: 1,
      triage: { fix: 1, review: 0, ok: 1, not_checked: 0 },
      failed: 0,
      unchecked: 0,
      sources: 4,
      domains: 3,
    },
    credits: { charged: 2 },
    failure: null,
    purged: false,
  };

  it("listChecks() queries GET /checks with default and filter parameters", async () => {
    const { fetch, calls } = makeFetch([
      { status: 200, body: { items: [CHECK_ITEM], total: 1, page: 1, page_size: 20 } },
      { status: 200, body: { items: [], total: 0, page: 2, page_size: 50 } },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    const page1 = await client.listChecks();
    expectTypeOf(page1).toMatchTypeOf<CheckListPage>();
    expect(page1.items).toHaveLength(1);
    expect(page1.items[0]!.check_id).toBe("chk_abc123");
    expect(page1.httpStatus).toBe(200);
    expect(page1.headers["x-request-id"]).toBe("req-1");
    const u1 = new URL(calls[0]!.url);
    expect(u1.pathname).toBe("/api/v1/checks");
    expect(u1.search).toBe("?page=1");

    await client.listChecks(
      {
        page: 2,
        pageSize: 50,
        verifier: "citation",
        reviewId: "rev_parent",
        status: "completed",
        createdAfter: "2026-12-01T00:00:00Z",
      },
      { headers: { "X-Trace": "t1" } },
    );
    const u2 = new URL(calls[1]!.url);
    expect(u2.searchParams.get("page")).toBe("2");
    expect(u2.searchParams.get("page_size")).toBe("50");
    expect(u2.searchParams.get("verifier")).toBe("citation");
    expect(u2.searchParams.get("review_id")).toBe("rev_parent");
    expect(u2.searchParams.get("status")).toBe("completed");
    expect(u2.searchParams.get("created_after")).toBe("2026-12-01T00:00:00Z");
    const hdrs = calls[1]!.init.headers as Record<string, string>;
    expect(hdrs["X-Trace"]).toBe("t1");
  });

  it("listChecks() normalizes failure blocks under legacyAliases and preserves raw when disabled", async () => {
    const failedItem = {
      ...CHECK_ITEM,
      status: "failed",
      result: "failed",
      failure: {
        code: "no_checkable_claim",
        detail: "Nothing checkable.",
        hint: null,
        failure_class: "invalid_input",
        retryable: false,
        docs_url: "https://lenz.io/docs/errors#no-checkable-claim",
      },
    };
    const { fetch } = makeFetch([
      { status: 200, body: { items: [failedItem], total: 1, page: 1, page_size: 20 } },
      { status: 200, body: { items: [failedItem], total: 1, page: 1, page_size: 20 } },
    ]);

    const aliased = await new Lenz({ apiKey: "lenz_t", fetch, legacyAliases: true }).listChecks();
    expect(aliased.items[0]!.failure?.failure_reason).toBe("no_claim");
    expect(aliased.items[0]!.failure?.code).toBe("no_checkable_claim");

    const plain = await new Lenz({ apiKey: "lenz_t", fetch, legacyAliases: false }).listChecks();
    expect(plain.items[0]!.failure?.code).toBe("no_checkable_claim");
    expect("failure_reason" in (plain.items[0]!.failure ?? {})).toBe(false);
  });

  it("listChecks() rejects invalid arguments before network calls", async () => {
    const { fetch, calls } = makeFetch([]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    await expect(client.listChecks({ page: 0 })).rejects.toMatchObject({
      code: "invalid_page",
      param: "page",
    });
    await expect(client.listChecks({ pageSize: 101 })).rejects.toMatchObject({
      code: "invalid_page_size",
      param: "pageSize",
    });
    await expect(
      client.listChecks({ verifier: "visual" as unknown as "fact" }),
    ).rejects.toMatchObject({
      code: "invalid_argument",
      param: "verifier",
    });
    await expect(
      client.listChecks({ verifier: "reference" as unknown as "fact" }),
    ).rejects.toMatchObject({
      code: "invalid_argument",
      param: "verifier",
    });
    await expect(
      client.listChecks({ status: "bogus" as unknown as "completed" }),
    ).rejects.toMatchObject({
      code: "invalid_argument",
      param: "status",
    });
    await expect(client.listChecks({ reviewId: "   " })).rejects.toMatchObject({
      code: "invalid_argument",
      param: "reviewId",
    });
    await expect(client.listChecks({ createdAfter: "" })).rejects.toMatchObject({
      code: "invalid_argument",
      param: "createdAfter",
    });
    await expect(
      client.listChecks(null as unknown as Record<string, never>),
    ).rejects.toBeInstanceOf(LenzValidationError);
    await expect(
      client.listChecks({}, "bad" as unknown as Record<string, never>),
    ).rejects.toBeInstanceOf(LenzValidationError);
    expect(calls).toHaveLength(0);
  });

  it("deleteCheck() sends DELETE /checks/{id} and is idempotent on 200 and 404", async () => {
    const { fetch, calls } = makeFetch([
      { status: 200, body: { ok: true } },
      { status: 404, body: { code: "not_found", detail: "Check not found." } },
      {
        status: 404,
        body: { code: "not_found", detail: "Not found." },
        headers: { "X-Lenz-API-Version": "2026-05-13" },
      },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch, maxRetries: 0 });

    expect(await client.deleteCheck("chk_1")).toBe(true);
    expect(calls[0]!.init.method).toBe("DELETE");
    expect(new URL(calls[0]!.url).pathname).toBe("/api/v1/checks/chk_1");

    expect(await client.deleteCheck("chk_1")).toBe(true);

    // 404 from a different API version is NOT swallowed as idempotent success.
    await expect(client.deleteCheck("chk_1")).rejects.toMatchObject({
      statusCode: 404,
      servedVersion: "2026-05-13",
    });
    await expect(client.deleteCheck("chk_1")).rejects.toBeInstanceOf(LenzNotFoundError);

    // Invalid path id rejected before network.
    await expect(client.deleteCheck("")).rejects.toBeInstanceOf(LenzValidationError);
    await expect(client.deleteCheck(null as unknown as string)).rejects.toBeInstanceOf(
      LenzValidationError,
    );
  });
});

describe("certificate list and download methods", () => {
  const CERT_SUMMARY = {
    certificate_id: "cert_deadbeef01",
    certificate_url: "https://lenz.io/certificate/cert_deadbeef01",
    status: "covered" as const,
    statement: "Water boils at 100 degrees Celsius at standard atmospheric pressure.",
    verdict: "Accurate",
    as_of: "2026-12-15T09:55:00Z",
    issued_at: "2026-12-15T09:56:00Z",
    timestamped_at: "2026-12-15T10:00:00Z",
    withdrawn_at: null,
    review_id: "rev_1",
    check_id: "chk_1",
    currency: "EUR",
    cap: 10000,
    aggregate: 500000,
    terms_version: "v1",
  };

  const CERT_DOC: WarrantyCertificate = {
    document_version: 1,
    certificate_id: "cert_deadbeef01",
    record_version: "1",
    payload: { statement: CERT_SUMMARY.statement, verdict: "Accurate" },
    leaf: "abc123",
    signature: "sig_xyz",
    key_id: "key_1",
    anchors: { rfc3161: { timestamped_at: "2026-12-15T10:00:00Z" } },
    withdrawn_at: null,
    keys_url: "https://lenz.io/.well-known/lenz-certificate-keys.json",
    verifier_url: "https://lenz.io/verify_certificate.py",
  };

  it("listCertificates() queries GET /certificates with filters and returns CertificateListPage", async () => {
    const { fetch, calls } = makeFetch([
      { status: 200, body: { items: [CERT_SUMMARY], total: 1, page: 1, page_size: 20 } },
      { status: 200, body: { items: [], total: 0, page: 3, page_size: 25 } },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    const page = await client.listCertificates();
    expectTypeOf(page).toMatchTypeOf<CertificateListPage>();
    expect(page.items[0]!.certificate_id).toBe("cert_deadbeef01");
    expect(page.httpStatus).toBe(200);
    expect(new URL(calls[0]!.url).pathname).toBe("/api/v1/certificates");
    expect(new URL(calls[0]!.url).search).toBe("?page=1");

    await client.listCertificates(
      {
        page: 3,
        pageSize: 25,
        status: "withdrawn",
        reviewId: "rev_1",
        checkId: "chk_1",
        createdAfter: "2026-12-01T00:00:00Z",
      },
      { headers: { "X-Custom": "yes" } },
    );
    const u = new URL(calls[1]!.url);
    expect(u.searchParams.get("page")).toBe("3");
    expect(u.searchParams.get("page_size")).toBe("25");
    expect(u.searchParams.get("status")).toBe("withdrawn");
    expect(u.searchParams.get("review_id")).toBe("rev_1");
    expect(u.searchParams.get("check_id")).toBe("chk_1");
    expect(u.searchParams.get("created_after")).toBe("2026-12-01T00:00:00Z");
    expect((calls[1]!.init.headers as Record<string, string>)["X-Custom"]).toBe("yes");
  });

  it("listCertificates() validates filters before making network calls", async () => {
    const { fetch, calls } = makeFetch([]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    await expect(client.listCertificates({ page: -1 })).rejects.toMatchObject({
      code: "invalid_page",
      param: "page",
    });
    await expect(client.listCertificates({ pageSize: 0 })).rejects.toMatchObject({
      code: "invalid_page_size",
      param: "pageSize",
    });
    await expect(
      client.listCertificates({ status: "expired" as unknown as "covered" }),
    ).rejects.toMatchObject({
      code: "invalid_argument",
      param: "status",
    });
    await expect(client.listCertificates({ reviewId: "" })).rejects.toMatchObject({
      code: "invalid_argument",
      param: "reviewId",
    });
    await expect(client.listCertificates({ checkId: "  " })).rejects.toMatchObject({
      code: "invalid_argument",
      param: "checkId",
    });
    await expect(client.listCertificates({ createdAfter: "  " })).rejects.toMatchObject({
      code: "invalid_argument",
      param: "createdAfter",
    });
    expect(calls).toHaveLength(0);
  });

  it("getCertificate() fetches GET /certificates/{certificateId} and preserves canonical 404 code", async () => {
    const { fetch, calls } = makeFetch([
      { status: 200, body: CERT_DOC },
      { status: 404, body: { code: "not_found", detail: "Certificate not found." } },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch, maxRetries: 0 });

    const doc = await client.getCertificate("cert_deadbeef01");
    expect(doc.certificate_id).toBe("cert_deadbeef01");
    expect(doc.document_version).toBe(1);
    expect(doc.httpStatus).toBe(200);
    expect(new URL(calls[0]!.url).pathname).toBe("/api/v1/certificates/cert_deadbeef01");

    await expect(client.getCertificate("cert_missing")).rejects.toMatchObject({
      statusCode: 404,
      code: "not_found",
    });

    await expect(client.getCertificate("")).rejects.toBeInstanceOf(LenzValidationError);
  });

  it("listCertificates() and getCertificate() behave identically with legacyAliases: false", async () => {
    const { fetch } = makeFetch([
      { status: 200, body: { items: [CERT_SUMMARY], total: 1, page: 1, page_size: 20 } },
      { status: 200, body: CERT_DOC },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch, legacyAliases: false });

    const page = await client.listCertificates();
    expect(page.items).toHaveLength(1);
    expect(page.items[0]!.certificate_id).toBe("cert_deadbeef01");

    const doc = await client.getCertificate("cert_deadbeef01");
    expect(doc.certificate_id).toBe("cert_deadbeef01");
    expect(doc.signature).toBe("sig_xyz");
  });
});

// ── 4. certificate.withdrawn webhook event & top-level certificate_id / check_id ──

describe("certificate.withdrawn and certificate.* top-level ids", () => {
  const WITHDRAWN_COVERAGE: Coverage = {
    status: "withdrawn",
    reasons: [],
    certificate_id: "cert_w123",
    certificate_url: "https://lenz.io/certificate/cert_w123",
    as_of: "2026-12-01T10:00:00Z",
    currency: "EUR",
    cap: 10000,
    aggregate: 500000,
    terms_version: "v1",
  };

  it("parses and narrows certificate.withdrawn with top-level certificate_id, check_id, and review_id", () => {
    const event = signAndParse({
      event: "certificate.withdrawn",
      event_id: "evt_wd1",
      certificate_id: "cert_w123",
      check_id: "chk_origin",
      review_id: "rev_origin",
      status: "withdrawn",
      coverage: WITHDRAWN_COVERAGE,
      attempt: 1,
      delivered_at: new Date().toISOString(),
    });

    expect(isEvent(event, "certificate.withdrawn")).toBe(true);
    expect(isEvent(event, "certificate.timestamped")).toBe(false);
    if (isEvent(event, "certificate.withdrawn")) {
      expectTypeOf(event).toEqualTypeOf<CertificateWithdrawn>();
      expect(event.certificateId).toBe("cert_w123");
      expect(event.checkId).toBe("chk_origin");
      expect(event.reviewId).toBe("rev_origin");
      expect(event.coverage.status).toBe("withdrawn");
      expect(event.eventId).toBe("evt_wd1");
    }
  });

  it("falls back to coverage.certificate_id and uses certificate_id for taskId when task_id/review_id/check_id absent", () => {
    const event = signAndParse({
      event: "certificate.withdrawn",
      event_id: "evt_wd2",
      status: "withdrawn",
      coverage: WITHDRAWN_COVERAGE,
      attempt: 1,
      delivered_at: new Date().toISOString(),
    });

    expect(isEvent(event, "certificate.withdrawn")).toBe(true);
    if (isEvent(event, "certificate.withdrawn")) {
      expect(event.certificateId).toBe("cert_w123");
      expect(event.checkId).toBeUndefined();
      expect(event.reviewId).toBeUndefined();
    }

    const withTopIdOnly = signAndParse({
      event: "certificate.withdrawn",
      certificate_id: "cert_only",
      status: "withdrawn",
      coverage: WITHDRAWN_COVERAGE,
      attempt: 1,
      delivered_at: new Date().toISOString(),
    });
    expect(withTopIdOnly.taskId).toBe("cert_only");
  });

  it("never narrows malformed certificate.withdrawn events without an object coverage", () => {
    expect(isEvent(signAndParse({ event: "certificate.withdrawn" }), "certificate.withdrawn")).toBe(
      false,
    );
    expect(
      isEvent(
        signAndParse({ event: "certificate.withdrawn", coverage: "bad" }),
        "certificate.withdrawn",
      ),
    ).toBe(false);
  });

  it("populates certificateId and checkId on certificate.timestamped when sent at top level", () => {
    const event = signAndParse({
      event: "certificate.timestamped",
      event_id: "evt_ts1",
      certificate_id: "cert_ts99",
      check_id: "chk_ts99",
      status: "completed",
      coverage: { ...WITHDRAWN_COVERAGE, status: "covered", certificate_id: "cert_ts99" },
      attempt: 1,
      delivered_at: new Date().toISOString(),
    });

    expect(isEvent(event, "certificate.timestamped")).toBe(true);
    if (isEvent(event, "certificate.timestamped")) {
      expectTypeOf(event).toEqualTypeOf<CertificateTimestamped>();
      expect(event.certificateId).toBe("cert_ts99");
      expect(event.checkId).toBe("chk_ts99");
    }
  });
});

// ── 5. Stripped canonical payloads without deprecated fields ───────────────

describe("canonical response resilience: stripped payloads without deprecated fields", () => {
  const STRIPPED_FINDING = {
    index: 0,
    verifier: "fact",
    status: "completed",
    triage: "fix",
    statement: "Paris is in Germany.",
    positions: [{ start: 0, end: 20, text: "Paris is in Germany." }],
    verdict: "Inaccurate",
    confidence: "high",
    rationale: "Paris is the capital of France.",
    suggestion: {
      rewrite: "Paris is in France.",
      edits: [{ position: 0, start: 12, end: 19, text: "Germany", replacement: "France" }],
    },
    fact: {
      sources: [{ source_name: "Britannica", title: "Paris", url: "https://example.com/paris" }],
      url: "https://lenz.io/v/abc",
    },
    citation: null,
    failure: null,
  };

  const STRIPPED_STATS = {
    completed: 1,
    triage: { fix: 1, review: 0, ok: 0, not_checked: 0 },
    failed: 0,
    unchecked: 0,
    sources: 1,
    domains: 1,
  };

  const STRIPPED_REVIEW_RUNNING = {
    review_id: "rev_c1",
    view: "full",
    status: "running",
    result: null,
    created_at: "2026-12-15T10:00:00Z",
    completed_at: null,
    language: "en",
    poll_after_seconds: 0,
    progress: { message: "Checking facts", completed: 0, total: 1 },
    stats: {
      completed: 0,
      triage: { fix: 0, review: 0, ok: 0, not_checked: 0 },
      failed: 0,
      unchecked: 0,
      sources: 0,
      domains: 0,
    },
    warnings: [],
    credits: { charged: 1 },
    findings: [],
    unchecked: [],
    failure: null,
  };

  const STRIPPED_REVIEW_COMPLETED = {
    review_id: "rev_c1",
    view: "full",
    status: "completed",
    result: "issues_found",
    created_at: "2026-12-15T10:00:00Z",
    completed_at: "2026-12-15T10:00:20Z",
    language: "en",
    poll_after_seconds: null,
    progress: null,
    stats: STRIPPED_STATS,
    warnings: [],
    credits: { charged: 1 },
    findings: [STRIPPED_FINDING],
    unchecked: [],
    failure: null,
  };

  const STRIPPED_CHECK_COMPLETED = {
    check_id: "chk_c1",
    verifier: "fact",
    status: "completed",
    result: "issues_found",
    created_at: "2026-12-15T10:00:00Z",
    completed_at: "2026-12-15T10:00:05Z",
    language: "en",
    poll_after_seconds: null,
    progress: null,
    stats: STRIPPED_STATS,
    warnings: [],
    credits: { charged: 1 },
    findings: [STRIPPED_FINDING],
    failure: null,
  };

  it.each([true, false])(
    "extract() handles stripped canonical payload with statements[] only (legacyAliases=%s)",
    async (legacyAliases) => {
      const strippedExtract = {
        status: "ok",
        language: "en",
        statements: [
          {
            statement: "Paris is in Germany.",
            positions: [{ start: 0, end: 20, text: "Paris is in Germany." }],
          },
        ],
        truncated: false,
        warnings: [],
      };
      const strippedEmpty = {
        status: "no_checkable_claim",
        language: "en",
        statements: [],
        truncated: false,
        warnings: [],
      };
      const { fetch } = makeFetch([
        { status: 200, body: strippedExtract },
        { status: 200, body: strippedEmpty },
      ]);
      const client = new Lenz({ apiKey: "lenz_t", fetch, legacyAliases });

      const out = await client.extract({ text: "Paris is in Germany.", locate: true });
      expect(out.statements).toHaveLength(1);
      expect(out.statements![0]!.statement).toBe("Paris is in Germany.");
      if (legacyAliases) {
        expect(out.claims).toHaveLength(1);
        expect(out.claim).toBe("Paris is in Germany.");
        expect(out.locations).toHaveLength(1);
      } else {
        expect("claims" in out).toBe(false);
      }

      const empty = await client.extract({ text: "Hello there!", locate: true });
      expect(empty.statements).toEqual([]);
      expect(empty.status).toBe(legacyAliases ? "not_a_claim" : "no_checkable_claim");
    },
  );

  it.each([true, false])(
    "review(), getReview(), reviewAndWait(), cancelReview(), and listReviews() handle stripped canonical payloads (legacyAliases=%s)",
    async (legacyAliases) => {
      const { fetch } = makeFetch([
        { status: 202, body: { review_id: "rev_c1", status: "queued" } },
        { status: 200, body: STRIPPED_REVIEW_COMPLETED },
        { status: 202, body: { review_id: "rev_c1", status: "queued" } },
        { status: 200, body: STRIPPED_REVIEW_RUNNING },
        { status: 200, body: STRIPPED_REVIEW_COMPLETED },
        { status: 200, body: { ...STRIPPED_REVIEW_COMPLETED, status: "cancelled" } },
        {
          status: 200,
          body: {
            items: [
              {
                review_id: "rev_c1",
                status: "completed",
                result: "issues_found",
                created_at: "2026-12-15T10:00:00Z",
                completed_at: "2026-12-15T10:00:20Z",
                language: "en",
                stats: STRIPPED_STATS,
                credits: { charged: 1 },
                failure: null,
              },
            ],
            total: 1,
            page: 1,
            page_size: 20,
          },
        },
      ]);
      const client = new Lenz({ apiKey: "lenz_t", fetch, legacyAliases });

      const started = await client.review({ text: "Paris is in Germany." });
      expect(started.review_id).toBe("rev_c1");

      const direct = await client.getReview("rev_c1");
      expect(direct.findings).toHaveLength(1);
      expect(direct.result).toBe("issues_found");

      vi.useFakeTimers();
      try {
        const waitPromise = client.reviewAndWait(
          { text: "Paris is in Germany." },
          { timeoutMs: 30_000 },
        );
        await vi.advanceTimersByTimeAsync(6_000);
        const done = await waitPromise;
        expect(done.review_id).toBe("rev_c1");
        expect(done.result).toBe("issues_found");
        expect(done.findings).toHaveLength(1);
        expect(isFlagged(done.findings[0]!)).toBe(true);
        expect(done.stats?.completed).toBe(1);
        expect(done.stats?.triage?.fix).toBe(1);
        if (legacyAliases) {
          expect(done.findings[0]!.is_issue).toBe(true);
          expect(done.stats?.checked).toBe(1);
          expect(done.stats?.issues).toBe(1);
          expect(done.outcome).toBe("issues_found");
          expect(done.issues).toEqual([]);
          expect(done.failures).toEqual([]);
          expect(done.claims).toEqual([]);
          expect(done.citations).toEqual([]);
          expect(done.summary.issues).toBe(1);
          expect(done.more_claims).toBeNull();
          expect(done.more_citations).toBeNull();
        } else {
          expect("issues" in done).toBe(false);
          expect("claims" in done).toBe(false);
          expect("summary" in done).toBe(false);
          expect("outcome" in done).toBe(false);
          expect("is_issue" in done.findings[0]!).toBe(false);
        }
      } finally {
        vi.useRealTimers();
      }

      const cancelled = await client.cancelReview("rev_c1");
      expect(cancelled.status).toBe("cancelled");

      const list = await client.listReviews();
      expect(list.items).toHaveLength(1);
      expect(list.items[0]!.result).toBe("issues_found");
      expect(list.items[0]!.stats?.completed).toBe(1);
      if (legacyAliases) {
        expect(list.items[0]!.outcome).toBe("issues_found");
        expect(list.items[0]!.stats?.checked).toBe(1);
        expect(list.items[0]!.stats?.issues).toBe(1);
        expect(list.items[0]!.summary.issues).toBe(1);
      }
    },
  );

  it("rejects view: 'issues' responses when a full review is required", async () => {
    const issuesOnlyBody = {
      ...STRIPPED_REVIEW_COMPLETED,
      view: "issues",
    };
    const { fetch } = makeFetch([{ status: 200, body: issuesOnlyBody }]);
    const client = new Lenz({ apiKey: "lenz_t", fetch, maxRetries: 0 });

    await expect(client.cancelReview("rev_c1")).rejects.toBeInstanceOf(LenzInvalidResponseError);

    const issuesWebhook = signAndParse({
      event: "review.completed",
      event_id: "evt_rc_issues",
      review_id: "rev_c1",
      status: "completed",
      review: issuesOnlyBody,
      attempt: 1,
      delivered_at: new Date().toISOString(),
    });
    expect(isEvent(issuesWebhook, "review.completed")).toBe(false);
  });

  it.each([true, false])(
    "ReviewFailedError handles stripped canonical failed review (legacyAliases=%s)",
    async (legacyAliases) => {
      const strippedFailed = {
        ...STRIPPED_REVIEW_COMPLETED,
        status: "failed",
        result: "failed",
        findings: [],
        failure: {
          code: "no_checkable_claim",
          detail: "No checkable factual statement found.",
          hint: "Include a verifiable claim.",
          failure_class: "invalid_input",
          retryable: false,
          docs_url: "https://lenz.io/docs/errors#no-checkable-claim",
        },
      };
      const { fetch } = makeFetch([
        { status: 202, body: { review_id: "rev_c1", status: "queued" } },
        { status: 200, body: strippedFailed },
      ]);
      const client = new Lenz({ apiKey: "lenz_t", fetch, legacyAliases });

      await expect(
        client.reviewAndWait({ text: "Hello." }, { timeoutMs: 1000 }),
      ).rejects.toBeInstanceOf(ReviewFailedError);

      // Direct construction on a raw canonical object without failure_reason also preserves code.
      const directErr = new ReviewFailedError(
        strippedFailed as unknown as ConstructorParameters<typeof ReviewFailedError>[0],
      );
      expect(directErr.errorCode).toBe("no_checkable_claim");
      expect(directErr.failureClass).toBe("invalid_input");
    },
  );

  it.each([true, false])(
    "check(), getCheck(), checkAndWait(), and cancelCheck() handle stripped canonical payloads (legacyAliases=%s)",
    async (legacyAliases) => {
      const strippedQueued = {
        ...STRIPPED_CHECK_COMPLETED,
        status: "queued",
        result: null,
        completed_at: null,
        poll_after_seconds: 0,
        findings: [],
      };
      const { fetch } = makeFetch([
        { status: 200, body: STRIPPED_CHECK_COMPLETED },
        { status: 200, body: STRIPPED_CHECK_COMPLETED },
        { status: 202, body: strippedQueued },
        { status: 200, body: STRIPPED_CHECK_COMPLETED },
        { status: 200, body: { ...STRIPPED_CHECK_COMPLETED, status: "cancelled" } },
      ]);
      const client = new Lenz({ apiKey: "lenz_t", fetch, legacyAliases });

      const directSubmit = await client.check({
        verifier: "fact",
        items: ["Paris is in Germany."],
      });
      expect(directSubmit.findings).toHaveLength(1);

      const directGet = await client.getCheck("chk_c1");
      expect(directGet.result).toBe("issues_found");

      const done = await client.checkAndWait(
        { verifier: "fact", items: ["Paris is in Germany."] },
        { timeoutMs: 2000, pollIntervalMs: 1 },
      );
      expect(done.check_id).toBe("chk_c1");
      expect(done.result).toBe("issues_found");
      expect(done.findings).toHaveLength(1);
      expect(isFlagged(done.findings[0]!)).toBe(true);
      if (legacyAliases) {
        expect(done.outcome).toBe("issues_found");
        expect(done.findings[0]!.is_issue).toBe(true);
        expect(done.stats?.checked).toBe(1);
        expect(done.stats?.issues).toBe(1);
      } else {
        expect("outcome" in done).toBe(false);
        expect("is_issue" in done.findings[0]!).toBe(false);
        expect("checked" in (done.stats ?? {})).toBe(false);
      }

      const cancelled = await client.cancelCheck("chk_c1");
      expect(cancelled.status).toBe("cancelled");
    },
  );

  it.each([true, false])(
    "usage() handles stripped canonical payload without cost_options (legacyAliases=%s)",
    async (legacyAliases) => {
      const strippedUsage = {
        tier: "pro",
        credits: {
          used: 10,
          total: 100,
          remaining: 90,
          extra: 0,
          resets_at: "2027-01-01T00:00:00Z",
        },
        costs: { check: 1 },
        extract: { used_today: 2, daily_limit: 1000, remaining_today: 998 },
      };
      const { fetch } = makeFetch([{ status: 200, body: strippedUsage }]);
      const client = new Lenz({ apiKey: "lenz_t", fetch, legacyAliases });

      const u = await client.usage();
      expect(u.credits.remaining).toBe(90);
      if (legacyAliases) {
        expect(u.cost_options).toEqual({});
      } else {
        expect("cost_options" in u).toBe(false);
      }
    },
  );

  it("review.* webhooks narrow with isEvent() on stripped canonical review bodies", () => {
    const evt = signAndParse({
      event: "review.completed",
      event_id: "evt_rc1",
      review_id: "rev_c1",
      status: "completed",
      review: STRIPPED_REVIEW_COMPLETED,
      attempt: 1,
      delivered_at: new Date().toISOString(),
    });
    expect(isEvent(evt, "review.completed")).toBe(true);
    if (isEvent(evt, "review.completed")) {
      expect(evt.review.findings).toHaveLength(1);
      expect(evt.review.findings[0]!.is_issue).toBe(true);
      expect(evt.review.result).toBe("issues_found");
      expect(evt.review.outcome).toBe("issues_found");
      expect(evt.review.issues).toEqual([]);
      expect(evt.review.failures).toEqual([]);
      expect(evt.review.claims).toEqual([]);
      expect(evt.review.citations).toEqual([]);
      expect(evt.review.summary.issues).toBe(1);
    }

    // Corrupt list type still fails to narrow even when findings[] is present.
    const corrupt = signAndParse({
      event: "review.completed",
      event_id: "evt_rc2",
      review_id: "rev_c1",
      status: "completed",
      review: { ...STRIPPED_REVIEW_COMPLETED, claims: "not-an-array" },
      attempt: 1,
      delivered_at: new Date().toISOString(),
    });
    expect(isEvent(corrupt, "review.completed")).toBe(false);
  });
});

// ── 6. check() suggestEdits + deprecated suggestRewrite alias ──────────────

describe("check() and checkAndWait() suggestEdits serialization", () => {
  const SYNC_CHECK = {
    check_id: "chk_se1",
    verifier: "fact",
    status: "completed",
    result: "clean",
    created_at: "2026-12-15T10:00:00Z",
    completed_at: "2026-12-15T10:00:02Z",
    language: "en",
    poll_after_seconds: null,
    progress: null,
    stats: {
      completed: 1,
      triage: { fix: 0, review: 0, ok: 1, not_checked: 0 },
      failed: 0,
      unchecked: 0,
      sources: 2,
      domains: 2,
    },
    warnings: [],
    credits: { charged: 1 },
    findings: [],
    failure: null,
  };

  it("sends suggest_edits (never suggest_rewrite) for suggestEdits, suggest_edits, suggestRewrite, and suggest_rewrite, and omits when unset/null", async () => {
    const { fetch, calls } = makeFetch([
      { status: 200, body: SYNC_CHECK },
      { status: 200, body: SYNC_CHECK },
      { status: 200, body: SYNC_CHECK },
      { status: 200, body: SYNC_CHECK },
      { status: 200, body: SYNC_CHECK },
      { status: 200, body: SYNC_CHECK },
      { status: 200, body: SYNC_CHECK },
      { status: 200, body: SYNC_CHECK },
      { status: 200, body: SYNC_CHECK },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    await client.check({ verifier: "fact", items: ["Water boils at 100C."], suggestEdits: true });
    await client.check({ verifier: "fact", items: ["Water boils at 100C."], suggest_edits: true });
    await client.check({ verifier: "fact", items: ["Water boils at 100C."], suggestRewrite: true });
    await client.check({
      verifier: "fact",
      items: ["Water boils at 100C."],
      suggest_rewrite: true,
    });
    await client.checkAndWait({
      verifier: "fact",
      items: ["Water boils at 100C."],
      suggestEdits: true,
      suggestRewrite: true,
    });
    await client.check({ verifier: "fact", items: ["Water boils at 100C."], suggestEdits: false });
    await client.check({
      verifier: "fact",
      items: ["Water boils at 100C."],
      suggestRewrite: false,
    });
    await client.check({ verifier: "fact", items: ["Water boils at 100C."] });
    await client.check({
      verifier: "fact",
      items: ["Water boils at 100C."],
      suggestEdits: null as unknown as boolean,
      suggestRewrite: null as unknown as boolean,
    });

    for (let i = 0; i < 5; i++) {
      const body = sentJson(calls[i]!);
      expect(body["suggest_edits"]).toBe(true);
      expect("suggest_rewrite" in body).toBe(false);
    }

    for (let i = 5; i < 7; i++) {
      const falseBody = sentJson(calls[i]!);
      expect(falseBody["suggest_edits"]).toBe(false);
      expect("suggest_rewrite" in falseBody).toBe(false);
    }

    for (let i = 7; i < 9; i++) {
      const omittedBody = sentJson(calls[i]!);
      expect("suggest_edits" in omittedBody).toBe(false);
      expect("suggest_rewrite" in omittedBody).toBe(false);
    }
  });

  it("rejects conflicting or non-boolean suggestEdits / suggestRewrite before making network requests", async () => {
    const { fetch, calls } = makeFetch([]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    await expect(
      client.check({
        verifier: "fact",
        items: ["A."],
        suggestEdits: true,
        suggestRewrite: false,
      }),
    ).rejects.toMatchObject({ code: "conflicting_input", param: "suggestEdits" });

    await expect(
      client.checkAndWait({
        verifier: "fact",
        items: ["A."],
        suggestEdits: false,
        suggestRewrite: true,
      }),
    ).rejects.toMatchObject({ code: "conflicting_input", param: "suggestEdits" });

    await expect(
      client.check({
        verifier: "fact",
        items: ["A."],
        suggestEdits: true,
        suggest_edits: false,
      }),
    ).rejects.toBeInstanceOf(LenzValidationError);

    await expect(
      client.check({
        verifier: "fact",
        items: ["A."],
        suggestRewrite: true,
        suggest_rewrite: false,
      }),
    ).rejects.toBeInstanceOf(LenzValidationError);

    await expect(
      client.check({
        verifier: "fact",
        items: ["A."],
        suggestEdits: "yes" as unknown as boolean,
      }),
    ).rejects.toMatchObject({ code: "invalid_argument", param: "suggestEdits" });

    await expect(
      client.check({
        verifier: "fact",
        items: ["A."],
        suggestRewrite: 1 as unknown as boolean,
      }),
    ).rejects.toMatchObject({ code: "invalid_argument", param: "suggestRewrite" });

    expect(calls).toHaveLength(0);
  });
});

// ── 7. listReviews() and listAllReviews() status + createdAfter filters ──

describe("listReviews() and listAllReviews() filters", () => {
  const REVIEW_ITEM = {
    review_id: "rev_f1",
    status: "completed",
    result: "clean",
    created_at: "2026-12-15T10:00:00Z",
    completed_at: "2026-12-15T10:01:00Z",
    language: "en",
    stats: {
      completed: 1,
      triage: { fix: 0, review: 0, ok: 1, not_checked: 0 },
      failed: 0,
      unchecked: 0,
      sources: 2,
      domains: 2,
    },
    credits: { charged: 1 },
    failure: null,
  };

  it("sends status and created_after query parameters on listReviews() and listAllReviews()", async () => {
    const { fetch, calls } = makeFetch([
      { status: 200, body: { items: [REVIEW_ITEM], total: 1, page: 1, page_size: 20 } },
      { status: 200, body: { items: [REVIEW_ITEM], total: 2, page: 1, page_size: 1 } },
      {
        status: 200,
        body: { items: [{ ...REVIEW_ITEM, review_id: "rev_f2" }], total: 2, page: 2, page_size: 1 },
      },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    const page = await client.listReviews({
      page: 1,
      pageSize: 20,
      status: "completed",
      createdAfter: "2026-12-01T00:00:00Z",
    });
    expect(page.items).toHaveLength(1);
    const u1 = new URL(calls[0]!.url);
    expect(u1.pathname).toBe("/api/v1/reviews");
    expect(u1.searchParams.get("status")).toBe("completed");
    expect(u1.searchParams.get("created_after")).toBe("2026-12-01T00:00:00Z");

    const seen: string[] = [];
    for await (const item of client.listAllReviews({
      pageSize: 1,
      status: "completed",
      createdAfter: "2026-12-01T00:00:00Z",
    })) {
      seen.push(item.review_id);
    }
    expect(seen).toEqual(["rev_f1", "rev_f2"]);
    for (const c of calls.slice(1)) {
      const u = new URL(c.url);
      expect(u.searchParams.get("status")).toBe("completed");
      expect(u.searchParams.get("created_after")).toBe("2026-12-01T00:00:00Z");
    }
  });

  it("validates status and createdAfter eagerly on listReviews() and listAllReviews()", async () => {
    const { fetch, calls } = makeFetch([]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    await expect(
      client.listReviews({ status: "bogus" as unknown as "completed" }),
    ).rejects.toMatchObject({
      code: "invalid_argument",
      param: "status",
    });
    await expect(client.listReviews({ createdAfter: "   " })).rejects.toMatchObject({
      code: "invalid_argument",
      param: "createdAfter",
    });
    expect(() => client.listAllReviews({ status: "bogus" as unknown as "completed" })).toThrowError(
      LenzValidationError,
    );
    expect(() => client.listAllReviews({ createdAfter: "" })).toThrowError(LenzValidationError);
    expect(calls).toHaveLength(0);
  });
});

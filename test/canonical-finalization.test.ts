/**
 * Canonical `2027-02-01` checks history, certificate endpoints, certificate webhooks,
 * and clean review verifiers/suggestEdits serialization.
 */

import { createHmac } from "node:crypto";

import { describe, expect, expectTypeOf, it } from "vitest";

import {
  Lenz,
  LenzNotFoundError,
  LenzValidationError,
  LenzWebhooks,
  isEvent,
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
        "x-lenz-api-version": "2027-02-01",
        "x-request-id": `req-${idx}`,
        ...(reply.headers ?? {}),
      },
    });
  }) as unknown as typeof fetch;
  return { fetch: mock, calls };
}

const SECRET = "whsec_canonical_test_123";
const hooks = new LenzWebhooks({ secret: SECRET, replayWindowSeconds: 1e12 });

function signAndParse(payload: Record<string, unknown>): WebhookEvent {
  const raw = Buffer.from(JSON.stringify(payload));
  const sig = `sha256=${createHmac("sha256", SECRET).update(raw).digest("hex")}`;
  return hooks.parse(raw, { "X-Lenz-Signature": sig });
}

describe("check history and delete methods", () => {
  it("listChecks() sends canonical query params and validates filters", async () => {
    const summary: CheckSummary = {
      check_id: "chk_1",
      verifier: "fact",
      status: "completed",
      result: "clean",
      created_at: "2027-02-01T10:00:00Z",
      completed_at: "2027-02-01T10:00:10Z",
      language: "en",
      stats: {
        triage: { fix: 0, review: 0, ok: 1, not_checked: 0 },
        completed: 1,
        failed: 0,
        unchecked: 0,
        sources: 3,
        domains: 2,
      },
      credits: { charged: 1 },
      failure: null,
      purged: false,
    };
    const pageBody: CheckListPage = { items: [summary], total: 1, page: 2, page_size: 10 };
    const { fetch, calls } = makeFetch([{ status: 200, body: pageBody }]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    const page = await client.listChecks({
      page: 2,
      pageSize: 10,
      verifier: "fact",
      status: "completed",
      createdAfter: "2027-02-01T00:00:00Z",
    });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]!.check_id).toBe("chk_1");
    const u = new URL(calls[0]!.url);
    expect(u.pathname).toBe("/api/v1/checks");
    expect(u.searchParams.get("page")).toBe("2");
    expect(u.searchParams.get("page_size")).toBe("10");
    expect(u.searchParams.get("verifier")).toBe("fact");
    expect(u.searchParams.get("status")).toBe("completed");
    expect(u.searchParams.get("created_after")).toBe("2027-02-01T00:00:00Z");

    await expect(
      client.listChecks({ verifier: "math" as unknown as "fact" }),
    ).rejects.toMatchObject({ code: "invalid_argument", param: "verifier" });
    await expect(client.listChecks({ page: 0 })).rejects.toMatchObject({
      code: "invalid_page",
      param: "page",
    });
    await expect(client.listChecks({ pageSize: 101 })).rejects.toMatchObject({
      code: "invalid_page_size",
      param: "pageSize",
    });
    await expect(
      client.listChecks({ status: "verifying" as unknown as "running" }),
    ).rejects.toMatchObject({ code: "invalid_argument", param: "status" });
  });

  it("deleteCheck() is idempotent on 200 and 404, and throws on version-mismatched 404", async () => {
    const { fetch, calls } = makeFetch([
      { status: 200, body: { ok: true } },
      { status: 404, body: { code: "not_found", detail: "Not found." } },
      {
        status: 404,
        body: { code: "not_found", detail: "Not found." },
        headers: { "x-lenz-api-version": "2026-10-11" },
      },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    expect(await client.deleteCheck("chk_1")).toBe(true);
    expect(await client.deleteCheck("chk_1")).toBe(true);
    expect(calls[0]!.init.method).toBe("DELETE");
    await expect(client.deleteCheck("chk_1")).rejects.toBeInstanceOf(LenzNotFoundError);
    await expect(client.deleteCheck("..")).rejects.toBeInstanceOf(LenzValidationError);
  });
});

describe("certificate list, download, and webhooks", () => {
  it("listCertificates() and getCertificate() work with unified Verdict", async () => {
    const listPage: CertificateListPage = {
      items: [
        {
          certificate_id: "cert_1",
          certificate_url: "https://lenz.io/certificate/cert_1",
          status: "covered",
          statement: "Water boils at 100°C at sea level.",
          verdict: "Supported",
          as_of: "2027-02-01T10:00:00Z",
          issued_at: "2027-02-01T10:00:05Z",
          timestamped_at: "2027-02-01T10:00:08Z",
          withdrawn_at: null,
          review_id: "rev_1",
          check_id: null,
          currency: "EUR",
          cap: 10000,
          aggregate: 500000,
          terms_version: "2026-11",
        },
      ],
      total: 1,
      page: 1,
      page_size: 20,
    };
    const certDoc: WarrantyCertificate = {
      document_version: 1,
      certificate_id: "cert_1",
      record_version: "1",
      payload: { verdict: "Supported" },
      leaf: "abc",
      signature: "sig",
      key_id: "k1",
    };

    const { fetch, calls } = makeFetch([
      { status: 200, body: listPage },
      { status: 200, body: certDoc },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    const page = await client.listCertificates({
      status: "covered",
      reviewId: "rev_1",
      checkId: "chk_1",
      createdAfter: "2027-02-01T00:00:00Z",
    });
    expect(page.items[0]!.verdict).toBe("Supported");
    const u = new URL(calls[0]!.url);
    expect(u.pathname).toBe("/api/v1/certificates");
    expect(u.searchParams.get("status")).toBe("covered");
    expect(u.searchParams.get("review_id")).toBe("rev_1");
    expect(u.searchParams.get("check_id")).toBe("chk_1");

    const cert = await client.getCertificate("cert_1");
    expect(cert.certificate_id).toBe("cert_1");
    expect(new URL(calls[1]!.url).pathname).toBe("/api/v1/certificates/cert_1");

    await expect(
      client.listCertificates({ status: "invalid" as unknown as "covered" }),
    ).rejects.toMatchObject({ code: "invalid_argument", param: "status" });
  });

  it("narrows certificate.timestamped and certificate.withdrawn with top-level ids", () => {
    const cov: Coverage = { status: "covered", certificate_id: "cert_9" };
    const ts = signAndParse({
      event: "certificate.timestamped",
      event_id: "evt_ts",
      certificate_id: "cert_9",
      check_id: "chk_9",
      review_id: "rev_9",
      status: "covered",
      attempt: 1,
      delivered_at: "2027-02-01T10:00:00Z",
      coverage: cov,
    });
    expect(isEvent(ts, "certificate.timestamped")).toBe(true);
    if (isEvent(ts, "certificate.timestamped")) {
      const typed: CertificateTimestamped = ts;
      expect(typed.certificateId).toBe("cert_9");
      expect(typed.checkId).toBe("chk_9");
      expect(typed.reviewId).toBe("rev_9");
    }

    const wd = signAndParse({
      event: "certificate.withdrawn",
      event_id: "evt_wd",
      status: "withdrawn",
      attempt: 1,
      delivered_at: "2027-02-01T10:05:00Z",
      coverage: { status: "withdrawn", certificate_id: "cert_9" },
    });
    expect(isEvent(wd, "certificate.withdrawn")).toBe(true);
    if (isEvent(wd, "certificate.withdrawn")) {
      const typed: CertificateWithdrawn = wd;
      expect(typed.certificateId).toBe("cert_9");
    }
  });

  it("VerifierKind spans all six verifiers", () => {
    expectTypeOf<VerifierKind>().toEqualTypeOf<
      "fact" | "citation" | "math" | "visual" | "logic" | "reference"
    >();
  });
});

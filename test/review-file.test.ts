import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import {
  Lenz,
  LenzError,
  LenzGoneError,
  LenzInvalidResponseError,
  LenzNotFoundError,
  LenzValidationError,
  ReviewTimeoutError,
} from "../src/index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

function fixture<T = Record<string, unknown>>(name: string): T {
  return JSON.parse(readFileSync(join(__dirname, "fixtures", "contract", name), "utf-8")) as T;
}

const COMPLETED = fixture("review_completed.json");
const VERIFYING = fixture("review_verifying.json");

interface FetchCall {
  url: string;
  init: RequestInit;
}

interface MockResponse {
  status?: number;
  body?: unknown;
  bytes?: Uint8Array;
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
    if (next.bytes !== undefined) {
      if (!headers.has("content-type")) {
        headers.set(
          "content-type",
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        );
      }
      return new Response(next.bytes, {
        status: next.status ?? 200,
        headers,
      });
    }
    if (!headers.has("content-type")) headers.set("content-type", "application/json");
    return new Response(next.body === undefined ? null : JSON.stringify(next.body), {
      status: next.status ?? 200,
      headers,
    });
  });
  return { fetch: impl as unknown as typeof fetch, calls };
}

describe("reviewFile()", () => {
  it("rejects non-binary input with LenzValidationError", async () => {
    const { fetch } = makeFetch([]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });
    await expect(
      client.reviewFile("not a binary" as unknown as Uint8Array, { filename: "test.docx" }),
    ).rejects.toThrow(LenzValidationError);
  });

  it("rejects SharedArrayBuffer with LenzValidationError", async () => {
    if (typeof SharedArrayBuffer === "undefined") return;
    const { fetch } = makeFetch([]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });
    const sab = new SharedArrayBuffer(16);
    await expect(
      client.reviewFile(sab as unknown as ArrayBuffer, { filename: "test.docx" }),
    ).rejects.toThrow(LenzValidationError);
  });

  it("rejects 0-byte empty file with LenzValidationError", async () => {
    const { fetch } = makeFetch([]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });
    const err = await client
      .reviewFile(new Uint8Array(0), { filename: "test.docx" })
      .catch((e) => e);
    expect(err).toBeInstanceOf(LenzValidationError);
    expect(err.code).toBe("invalid_option");
    expect(err.param).toBe("file");
    expect(err.message).toContain("file must not be empty.");
  });

  it("rejects missing filename for Uint8Array with LenzValidationError", async () => {
    const { fetch } = makeFetch([]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });
    await expect(client.reviewFile(new Uint8Array([1, 2, 3]))).rejects.toThrow(LenzValidationError);
  });

  it("rejects unsupported file extensions with the updated error message", async () => {
    const { fetch } = makeFetch([]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });
    const err = await client
      .reviewFile(new Uint8Array([1, 2, 3]), { filename: "notes.txt" })
      .catch((e) => e);
    expect(err).toBeInstanceOf(LenzValidationError);
    expect(err.code).toBe("invalid_argument");
    expect(err.param).toBe("filename");
    expect(err.message).toBe(
      "Unsupported file format for review: notes.txt. Only Word (.docx), PDF (.pdf), image (.png, .jpg, .webp), and audio (.mp3, .m4a, .wav, .ogg, .webm) files are supported.",
    );
  });

  it("accepts supported image formats (.png, .jpg, .jpeg, .webp) with correct mime types", async () => {
    const cases = [
      { filename: "chart.png", mime: "image/png" },
      { filename: "photo.jpg", mime: "image/jpeg" },
      { filename: "photo.jpeg", mime: "image/jpeg" },
      { filename: "graphic.webp", mime: "image/webp" },
      { filename: "DOCUMENT.PDF", mime: "application/pdf" },
      {
        filename: "REPORT.DOCX",
        mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      },
    ];

    for (const { filename, mime } of cases) {
      const { fetch, calls } = makeFetch([
        { status: 202, body: { review_id: "r-img", status: "queued" } },
      ]);
      const client = new Lenz({ apiKey: "lenz_t", fetch });
      const res = await client.reviewFile(new Uint8Array([1, 2, 3]), { filename });
      expect(res).toEqual({ review_id: "r-img", status: "queued" });
      expect(calls).toHaveLength(1);
      const body = calls[0]!.init.body as FormData;
      const file = body.get("file") as Blob;
      expect(file).toBeDefined();
      expect(file.type).toBe(mime);
    }
  });

  it("accepts supported audio formats (.mp3, .m4a, .wav, .ogg, .webm) with correct mime types", async () => {
    const cases = [
      { filename: "podcast.mp3", mime: "audio/mpeg" },
      { filename: "PODCAST.MP3", mime: "audio/mpeg" },
      { filename: "voice.m4a", mime: "audio/mp4" },
      { filename: "VOICE.M4A", mime: "audio/mp4" },
      { filename: "audio.wav", mime: "audio/wav" },
      { filename: "AUDIO.WAV", mime: "audio/wav" },
      { filename: "recording.ogg", mime: "audio/ogg" },
      { filename: "RECORDING.OGG", mime: "audio/ogg" },
      { filename: "clip.webm", mime: "audio/webm" },
      { filename: "CLIP.WEBM", mime: "audio/webm" },
    ];

    for (const { filename, mime } of cases) {
      const { fetch, calls } = makeFetch([
        { status: 202, body: { review_id: "r-audio", status: "queued" } },
      ]);
      const client = new Lenz({ apiKey: "lenz_t", fetch });
      const res = await client.reviewFile(new Uint8Array([1, 2, 3]), { filename });
      expect(res).toEqual({ review_id: "r-audio", status: "queued" });
      expect(calls).toHaveLength(1);
      const body = calls[0]!.init.body as FormData;
      const file = body.get("file") as Blob;
      expect(file).toBeDefined();
      expect(file.type).toBe(mime);
    }
  });

  it("submits multipart/form-data with file and filename", async () => {
    const { fetch, calls } = makeFetch([
      { status: 202, body: { review_id: "r123", status: "queued" } },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });
    const res = await client.reviewFile(new Uint8Array([1, 2, 3]), {
      filename: "test.docx",
      language: "en",
      visibility: "private",
      webhookUrl: "https://example.com/hook",
      escalate: {
        verdicts: ["False", "Mixed"],
        confidence: ["high"],
        maxAssessments: 5,
        suggestEdits: true,
      },
      suppliedSources: [{ text: "https://example.com/source", title: "Source" }],
    });

    expect(res).toEqual({ review_id: "r123", status: "queued" });
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.url).toContain("/review");
    expect(call.init.method).toBe("POST");

    const body = call.init.body as FormData;
    expect(body).toBeInstanceOf(FormData);
    expect(body.get("file")).toBeDefined();
    expect(body.get("language")).toBe("en");
    expect(body.get("visibility")).toBe("private");
    expect(body.get("webhook_url")).toBe("https://example.com/hook");
    expect(JSON.parse(String(body.get("escalate")))).toEqual({
      verdicts: ["False", "Mixed"],
      confidence: ["high"],
      max_assessments: 5,
      suggest_edits: true,
    });
    expect(JSON.parse(String(body.get("supplied_sources")))).toEqual([
      { text: "https://example.com/source", title: "Source" },
    ]);
  });

  it("accepts deprecated depth (top-level and escalate.depth) as a silent no-op without sending it on the wire", async () => {
    const { fetch, calls } = makeFetch([
      { status: 202, body: { review_id: "r1", status: "queued" } },
      { status: 202, body: { review_id: "r2", status: "queued" } },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });
    await client.reviewFile(new Uint8Array([1, 2, 3]), {
      filename: "test.docx",
      depth: "low",
    });
    await client.reviewFile(new Uint8Array([1, 2, 3]), {
      filename: "test.docx",
      escalate: { maxAssessments: 5, depth: "low" },
    });

    const firstBody = calls[0]!.init.body as FormData;
    expect(firstBody.get("escalate")).toBeNull();

    const secondBody = calls[1]!.init.body as FormData;
    expect(JSON.parse(String(secondBody.get("escalate")))).toEqual({
      max_assessments: 5,
    });
  });

  it("sends top-level multipart max_checks via maxChecks or max_checks and validates range/conflicts", async () => {
    const { fetch, calls } = makeFetch([
      { status: 202, body: { review_id: "r1", status: "queued" } },
      { status: 202, body: { review_id: "r2", status: "queued" } },
      { status: 202, body: { review_id: "r3", status: "queued" } },
      { status: 202, body: { review_id: "r4", status: "queued" } },
      { status: 202, body: { review_id: "r5", status: "queued" } },
      {
        status: 200,
        body: {
          review_id: "r5",
          view: "full",
          status: "completed",
          outcome: "clean",
          created_at: "2026-10-11T00:00:00Z",
          completed_at: "2026-10-11T00:00:10Z",
          language: "en",
          policy: {
            verdicts: [],
            confidence: [],
            max_verifications: 5,
            max_assessments: 30,
            max_checks: 45,
            max_citations: 0,
            suggest_edits: false,
          },
          summary: {
            claims_selected: 0,
            claims_found: 0,
            claim_limit: 45,
            claim_limit_exceeded: false,
            claim_limit_reached: false,
            input_truncated: false,
            assessments: { completed: 0, failed: 0 },
            verifications: { planned: 0, completed: 0, failed: 0 },
            issues: 0,
            citations_found: 0,
            citations_selected: 0,
            citation_limit: 0,
            citation_limit_exceeded: false,
            citation_limit_reached: false,
            citation_checks: { checked: 0, unchecked: 0, failed: 0 },
            citation_issues: 0,
            citations_skipped: null,
          },
          credits: { charged: 0 },
          poll_after_seconds: null,
          findings: [],
          issues: [],
          failures: [],
          claims: [],
          citations: [],
          citation_issues: [],
          citation_failures: [],
          more_claims: [],
          more_claim_locations: [],
          more_citations: [],
          failure: null,
        },
      },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });
    await client.reviewFile(new Uint8Array([1, 2, 3]), { filename: "a.docx", maxChecks: 80 });
    await client.reviewFile(new Uint8Array([1, 2, 3]), { filename: "b.docx", max_checks: 0 });
    await client.reviewFile(new Uint8Array([1, 2, 3]), {
      filename: "c.docx",
      maxChecks: 100,
      max_checks: 100,
    });
    await client.reviewFile(new Uint8Array([1, 2, 3]), { filename: "d.docx", maxChecks: 200 });
    await client.reviewFileAndWait(new Uint8Array([1, 2, 3]), {
      filename: "e.docx",
      maxChecks: 45,
    });

    expect((calls[0]!.init.body as FormData).get("max_checks")).toBe("80");
    expect((calls[1]!.init.body as FormData).get("max_checks")).toBe("0");
    expect((calls[2]!.init.body as FormData).get("max_checks")).toBe("100");
    expect((calls[3]!.init.body as FormData).get("max_checks")).toBe("200");
    expect((calls[4]!.init.body as FormData).get("max_checks")).toBe("45");

    await expect(
      client.reviewFile(new Uint8Array([1, 2, 3]), {
        filename: "e.docx",
        maxChecks: 10,
        max_checks: 20,
      }),
    ).rejects.toMatchObject({
      name: "LenzValidationError",
      code: "conflicting_input",
      param: "maxChecks",
    });

    for (const bad of [-1, 2.5, Number.NaN, null as unknown as number]) {
      await expect(
        client.reviewFile(new Uint8Array([1, 2, 3]), { filename: "f.docx", maxChecks: bad }),
      ).rejects.toMatchObject({
        name: "LenzValidationError",
        code: "invalid_argument",
        param: "maxChecks",
      });
    }
  });

  it("handles 409 conflict receipts cleanly", async () => {
    const { fetch } = makeFetch([
      {
        status: 409,
        body: {
          detail: "A review with this Idempotency-Key is still being created. Retry shortly.",
          code: "idempotency_conflict",
          review_id: "r-conflict",
        },
      },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });
    const res = await client.reviewFile(new Uint8Array([1, 2, 3]), {
      filename: "test.docx",
      idempotencyKey: "k",
    });
    expect(res).toEqual({ review_id: "r-conflict", status: "queued" });
  });

  it("throws LenzError if 409 lacks review_id", async () => {
    const conflict = {
      status: 409,
      body: {
        detail: "Still being created.",
        code: "idempotency_conflict",
        review_id: null,
      },
    };
    const { fetch } = makeFetch([conflict, conflict, conflict, conflict]);
    vi.useFakeTimers();
    try {
      const client = new Lenz({ apiKey: "lenz_t", fetch });
      const pending = client
        .reviewFile(new Uint8Array([1, 2, 3]), { filename: "test.docx", idempotencyKey: "k" })
        .catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(20_000);
      const err = await pending;
      expect(err).toBeInstanceOf(LenzError);
      expect((err as LenzError).statusCode).toBe(409);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends start_page and end_page on reviewFile and reviewFileAndWait for PDFs and rejects invalid ranges", async () => {
    const { fetch, calls } = makeFetch([
      { status: 202, body: { review_id: "442b6aa9", status: "queued" } },
      { status: 200, body: COMPLETED },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });
    const res = await client.reviewFileAndWait(new Uint8Array([1, 2, 3]), {
      filename: "paper.pdf",
      startPage: 3,
      endPage: 9,
    });
    expect(res.review_id).toBe("442b6aa9");
    const form = calls[0]!.init.body as FormData;
    expect(form.get("start_page")).toBe("3");
    expect(form.get("end_page")).toBe("9");

    const errDocx = await client
      .reviewFile(new Uint8Array([1, 2, 3]), { filename: "report.docx", startPage: 1 })
      .catch((e) => e);
    expect(errDocx).toBeInstanceOf(LenzValidationError);
    expect(errDocx.param).toBe("startPage");

    const errDocxEnd = await client
      .reviewFile(new Uint8Array([1, 2, 3]), { filename: "report.docx", endPage: 2 })
      .catch((e) => e);
    expect(errDocxEnd).toBeInstanceOf(LenzValidationError);
    expect(errDocxEnd.param).toBe("endPage");

    const errRange = await client
      .reviewFile(new Uint8Array([1, 2, 3]), { filename: "paper.pdf", startPage: 9, endPage: 3 })
      .catch((e) => e);
    expect(errRange).toBeInstanceOf(LenzValidationError);
    expect(errRange.param).toBe("startPage");
  });

  it("serializes excludeSources / exclude_sources as JSON form field and validates before network", async () => {
    const { fetch, calls } = makeFetch([
      { status: 202, body: { review_id: "r1", status: "queued" } },
      { status: 202, body: { review_id: "r2", status: "queued" } },
      { status: 202, body: { review_id: "r3", status: "queued" } },
      { status: 202, body: { review_id: "r4", status: "queued" } },
      { status: 202, body: { review_id: "r5", status: "queued" } },
      { status: 202, body: { review_id: "r6", status: "queued" } },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });
    const bytes = new Uint8Array([1, 2, 3]);

    await client.reviewFile(bytes, {
      filename: "report.docx",
      excludeSources: ["example.com", "10.1000/xyz"],
    });
    await client.reviewFile(bytes, {
      filename: "report.docx",
      exclude_sources: ["acme.com"],
    });
    await client.reviewFile(bytes, {
      filename: "report.docx",
      excludeSources: ["same.com"],
      exclude_sources: ["same.com"],
    });
    await client.reviewFile(bytes, {
      filename: "report.docx",
      excludeSources: [],
    });
    await client.reviewFile(bytes, {
      filename: "report.docx",
      excludeSources: null,
    });
    await client.reviewFile(bytes, { filename: "report.docx" });

    expect((calls[0]!.init.body as FormData).get("exclude_sources")).toBe(
      JSON.stringify(["example.com", "10.1000/xyz"]),
    );
    expect((calls[1]!.init.body as FormData).get("exclude_sources")).toBe(
      JSON.stringify(["acme.com"]),
    );
    expect((calls[2]!.init.body as FormData).get("exclude_sources")).toBe(
      JSON.stringify(["same.com"]),
    );
    expect((calls[3]!.init.body as FormData).get("exclude_sources")).toBe("[]");
    expect((calls[4]!.init.body as FormData).has("exclude_sources")).toBe(false);
    expect((calls[5]!.init.body as FormData).has("exclude_sources")).toBe(false);

    const beforeBadCalls = calls.length;
    await expect(
      client.reviewFile(bytes, {
        filename: "report.docx",
        excludeSources: ["a.com"],
        exclude_sources: ["b.com"],
      }),
    ).rejects.toMatchObject({
      name: "LenzValidationError",
      code: "conflicting_input",
      param: "excludeSources",
    });
    await expect(
      client.reviewFile(bytes, {
        filename: "report.docx",
        excludeSources: "a.com" as unknown as string[],
      }),
    ).rejects.toMatchObject({
      name: "LenzValidationError",
      code: "invalid_argument",
      param: "excludeSources",
    });
    await expect(
      client.reviewFile(bytes, {
        filename: "report.docx",
        excludeSources: ["a.com", 99 as unknown as string],
      }),
    ).rejects.toMatchObject({
      name: "LenzValidationError",
      code: "invalid_argument",
      param: "excludeSources[1]",
    });
    await expect(
      client.reviewFile(bytes, {
        filename: "report.docx",
        excludeSources: Array.from({ length: 21 }, (_, i) => `s${i}.com`),
      }),
    ).rejects.toMatchObject({
      name: "LenzValidationError",
      code: "invalid_argument",
      param: "excludeSources",
    });
    expect(calls.length).toBe(beforeBadCalls);
  });

  it("forwards both excludeSources and exclude_sources through reviewFileAndWait", async () => {
    const { fetch, calls } = makeFetch([
      { status: 202, body: { review_id: "442b6aa9", status: "queued" } },
      { status: 200, body: COMPLETED },
      { status: 202, body: { review_id: "442b6aa9", status: "queued" } },
      { status: 200, body: COMPLETED },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });
    const bytes = new Uint8Array([1, 2, 3]);

    await client.reviewFileAndWait(bytes, {
      filename: "report.docx",
      excludeSources: ["camel.example.com"],
    });
    await client.reviewFileAndWait(bytes, {
      filename: "report.docx",
      exclude_sources: ["snake.example.com"],
    });

    expect((calls[0]!.init.body as FormData).get("exclude_sources")).toBe(
      JSON.stringify(["camel.example.com"]),
    );
    expect((calls[2]!.init.body as FormData).get("exclude_sources")).toBe(
      JSON.stringify(["snake.example.com"]),
    );

    await expect(
      client.reviewFileAndWait(bytes, {
        filename: "report.docx",
        excludeSources: ["a.com"],
        exclude_sources: ["b.com"],
      }),
    ).rejects.toMatchObject({
      name: "LenzValidationError",
      code: "conflicting_input",
      param: "excludeSources",
    });
  });
});

describe("reviewFileAndWait()", () => {
  it("submits file and polls to completion", async () => {
    vi.useFakeTimers();
    try {
      const { fetch, calls } = makeFetch([
        { status: 202, body: { review_id: "442b6aa9", status: "queued" } },
        { status: 200, body: COMPLETED },
      ]);
      const client = new Lenz({ apiKey: "lenz_t", fetch });
      const onProgress = vi.fn();
      const pending = client.reviewFileAndWait(new Uint8Array([1, 2, 3]), {
        filename: "test.docx",
        onProgress,
      });
      await vi.advanceTimersByTimeAsync(10_000);
      const result = await pending;

      expect(result.review_id).toBe("442b6aa9");
      expect(result.status).toBe("completed");
      expect(onProgress).toHaveBeenCalled();
      expect(calls).toHaveLength(2);
      expect(calls[1]!.url).toContain("/reviews/442b6aa9");
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels review on timeout when cancelOnTimeout: true", async () => {
    vi.useFakeTimers();
    try {
      const { fetch, calls } = makeFetch([
        { status: 202, body: { review_id: "442b6aa9", status: "queued" } },
        { status: 200, body: VERIFYING },
        { status: 200, body: { review_id: "442b6aa9", status: "cancelled" } },
      ]);
      const client = new Lenz({ apiKey: "lenz_t", fetch });
      const pending = client
        .reviewFileAndWait(new Uint8Array([1, 2, 3]), {
          filename: "test.docx",
          timeoutMs: 1_000,
          cancelOnTimeout: true,
        })
        .catch((e) => e);

      await vi.advanceTimersByTimeAsync(2_000);
      const err = await pending;
      expect(err).toBeInstanceOf(ReviewTimeoutError);

      const cancelCall = calls.find((c) => c.url.includes("/cancel"));
      expect(cancelCall).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not forward wait-only options (cancelOnAbort, timeoutMs) to reviewFile", async () => {
    vi.useFakeTimers();
    try {
      const { fetch, calls } = makeFetch([
        { status: 202, body: { review_id: "442b6aa9", status: "queued" } },
        { status: 200, body: COMPLETED },
      ]);
      const client = new Lenz({ apiKey: "lenz_t", fetch });
      const pending = client.reviewFileAndWait(new Uint8Array([1, 2, 3]), {
        filename: "test.docx",
        cancelOnAbort: true,
        timeoutMs: 5000,
      });
      await vi.advanceTimersByTimeAsync(10_000);
      const res = await pending;
      expect(res.review_id).toBe("442b6aa9");
      expect(calls).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("waitForReview()", () => {
  it("polls an existing review to completion", async () => {
    vi.useFakeTimers();
    try {
      const { fetch, calls } = makeFetch([
        { status: 200, body: { ...VERIFYING, poll_after_seconds: 5 } },
        { status: 200, body: COMPLETED },
      ]);
      const client = new Lenz({ apiKey: "lenz_t", fetch });
      const updates: string[] = [];
      const pending = client.waitForReview("442b6aa9", {
        timeoutMs: 30_000,
        onUpdate: (r) => updates.push(r.status),
      });
      await vi.advanceTimersByTimeAsync(10_000);
      const res = await pending;
      expect(res.status).toBe("completed");
      expect(calls).toHaveLength(2);
      expect(updates).toContain("completed");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("exportReview()", () => {
  it("rejects empty reviewId with LenzValidationError", async () => {
    const { fetch } = makeFetch([]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });
    await expect(client.exportReview("")).rejects.toThrow(LenzValidationError);
  });

  it("rejects invalid format with LenzValidationError", async () => {
    const { fetch } = makeFetch([]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });
    await expect(client.exportReview("r123", { format: "" })).rejects.toThrow(LenzValidationError);
    await expect(client.exportReview("r123", { format: "   " })).rejects.toThrow(
      LenzValidationError,
    );
    await expect(client.exportReview("r123", { format: 123 as any })).rejects.toThrow(
      LenzValidationError,
    );
  });

  it("returns binary ReviewExport and parses content-disposition header", async () => {
    const fakeBytes = new Uint8Array([80, 75, 3, 4, 1, 2]);
    const { fetch, calls } = makeFetch([
      {
        status: 200,
        bytes: fakeBytes,
        headers: {
          "content-disposition": "attachment; filename=review_r123.docx",
          "content-type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          "x-lenz-export-source": "rebuilt",
        },
      },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });
    const exported = await client.exportReview("r123");

    expect(exported.data).toEqual(fakeBytes);
    expect(exported.filename).toBe("review_r123.docx");
    expect(exported.format).toBe("docx");
    expect(exported.content_type).toBe(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
    expect(exported.source).toBe("rebuilt");
    expect(exported.httpStatus).toBe(200);

    const call = calls[0]!;
    expect(call.url).toContain("/reviews/r123/export?format=docx");
    expect(call.init.method).toBe("GET");
    const reqHeaders = call.init.headers as Record<string, string>;
    expect(reqHeaders["Accept"]).toContain(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
  });

  it("parses RFC 5987 filename* in Content-Disposition and handles custom format", async () => {
    const fakeBytes = new Uint8Array([1, 2, 3, 4]);
    const { fetch, calls } = makeFetch([
      {
        status: 200,
        bytes: fakeBytes,
        headers: {
          "content-disposition":
            "attachment; filename*=UTF-8''my%20report%20%28final%29.pdf; filename=fallback.pdf",
          "content-type": "application/pdf",
          "x-lenz-export-source": "original",
        },
      },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });
    const exported = await client.exportReview("r123", { format: "pdf" });

    expect(exported.filename).toBe("my report (final).pdf");
    expect(exported.source).toBe("original");
    expect(exported.format).toBe("pdf");
    expect(exported.content_type).toBe("application/pdf");
    expect(calls[0]!.url).toContain("/reviews/r123/export?format=pdf");
  });

  it("maps 404 to LenzNotFoundError", async () => {
    const { fetch } = makeFetch([
      {
        status: 404,
        body: { code: "not_found", message: "Review not found" },
      },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });
    await expect(client.exportReview("r-missing")).rejects.toThrow(LenzNotFoundError);
  });

  it("maps 410 to LenzGoneError when code is purged, gone, or review_expired", async () => {
    for (const code of ["purged", "gone", "review_expired"]) {
      const { fetch } = makeFetch([
        {
          status: 410,
          body: { code, message: `Review ${code}` },
        },
      ]);
      const client = new Lenz({ apiKey: "lenz_t", fetch });
      await expect(client.exportReview("r-expired")).rejects.toThrow(LenzGoneError);
    }
  });

  it("maps server error codes from 400/409/422 responses cleanly", async () => {
    const errorCodes = [
      { status: 400, code: "unsupported_file_type" },
      { status: 400, code: "invalid_file" },
      { status: 422, code: "encrypted_file" },
      { status: 422, code: "empty_file" },
      { status: 422, code: "no_readable_text" },
      { status: 422, code: "image_animated" },
      { status: 413, code: "file_too_large" },
      { status: 400, code: "unsupported_format" },
      { status: 409, code: "not_exportable" },
      { status: 500, code: "export_failed" },
      { status: 429, code: "export_limit" },
    ];

    for (const { status, code } of errorCodes) {
      const { fetch } = makeFetch([
        {
          status,
          body: { code, message: `Error with code ${code}` },
        },
      ]);
      const client = new Lenz({ apiKey: "lenz_t", fetch, maxRetries: 0 });
      const err = await client.exportReview("r-err").catch((e) => e);
      expect(err.code).toBe(code);
    }
  });

  it("throws LenzInvalidResponseError when docx payload lacks PK zip signature", async () => {
    const invalidBytes = new Uint8Array([1, 2, 3, 4, 5]);
    const { fetch } = makeFetch([
      {
        status: 200,
        bytes: invalidBytes,
        headers: {
          "content-disposition": "attachment; filename=corrupt.docx",
        },
      },
    ]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });
    await expect(client.exportReview("r-corrupt")).rejects.toThrow(LenzInvalidResponseError);
  });

  it("sanitizes path traversal in Content-Disposition filenames", async () => {
    const fakeBytes = new Uint8Array([80, 75, 3, 4]);
    const testCases = [
      { header: 'attachment; filename="../../evil.docx"', expected: "evil.docx" },
      { header: 'attachment; filename="/etc/passwd"', expected: "passwd" },
      { header: 'attachment; filename=".."', expected: "lenz-check-r-trav.docx" },
      { header: 'attachment; filename="."', expected: "lenz-check-r-trav.docx" },
      {
        header: "attachment; filename*=UTF-8''bad%00file.docx",
        expected: "lenz-check-r-trav.docx",
      },
      {
        header: "attachment; filename*=UTF-8''bad%1Ffile.docx",
        expected: "lenz-check-r-trav.docx",
      },
      {
        header: "attachment; filename*=UTF-8''bad%7Ffile.docx",
        expected: "lenz-check-r-trav.docx",
      },
    ];

    for (const tc of testCases) {
      const { fetch } = makeFetch([
        {
          status: 200,
          bytes: fakeBytes,
          headers: {
            "content-disposition": tc.header,
          },
        },
      ]);
      const client = new Lenz({ apiKey: "lenz_t", fetch });
      const res = await client.exportReview("r-trav");
      expect(res.filename).toBe(tc.expected);
    }
  });
});

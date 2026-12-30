/**
 * The browser entry re-exports the same TYPES as the Node one, the webhook
 * event shapes included (the runtime `LenzWebhooks` stays Node-only).
 * A missing re-export fails `tsc --noEmit`, which runs this file.
 */

import { describe, expect, it } from "vitest";

import type {
  CancelReviewOptions,
  CertificateListPage,
  CertificateStatus,
  CertificateSummary,
  CertificateTimestamped,
  CertificateWithdrawn,
  CheckCancelled,
  CheckListPage,
  CheckSummary,
  ContinueReviewAndWaitOptions,
  ContinueReviewInput,
  ContinueReviewOptions,
  ExtractFileOptions,
  ListCertificatesInput,
  ListChecksInput,
  ReviewCancelled,
  ReviewCompleted,
  ReviewContinuation,
  ReviewContinuationCancelled,
  ReviewContinuationCompleted,
  ReviewContinuationEvent,
  ReviewContinuationEventBase,
  ReviewContinuationFailed,
  ReviewContinuationProgress,
  ReviewContinuationStatus,
  ReviewContinuationWebhookPayload,
  ReviewContinueAccepted,
  ReviewContinueResult,
  ReviewEvent,
  ReviewEventBase,
  ReviewFailed,
  RunProgress,
  RunWarning,
  Stats,
  Verdict,
  WarrantyCertificate,
} from "../src/index.browser.js";

describe("index.browser type re-exports", () => {
  it("names canonical webhook events", () => {
    const names: Array<
      | CertificateTimestamped["event"]
      | CertificateWithdrawn["event"]
      | ReviewCompleted["event"]
      | ReviewFailed["event"]
      | ReviewCancelled["event"]
      | ReviewEvent["event"]
      | ReviewEventBase["event"]
      | CheckCancelled["event"]
    > = [
      "certificate.timestamped",
      "certificate.withdrawn",
      "review.completed",
      "review.failed",
      "review.cancelled",
      "check.cancelled",
    ];
    expect(names).toHaveLength(6);
  });

  it("names canonical check list, certificate, and verdict types", () => {
    const checkInput: ListChecksInput = { page: 1, verifier: "fact", status: "completed" };
    const certInput: ListCertificatesInput = { page: 1, status: "covered" };
    const status: CertificateStatus = "withdrawn";
    const verdict: Verdict = "Partly contradicted";
    const certDoc: WarrantyCertificate = { document_version: 1, certificate_id: "cert_1" };
    const checkSummary: Partial<CheckSummary> = { check_id: "chk_1" };
    const checkPage: Partial<CheckListPage> = { total: 0 };
    const certSummary: Partial<CertificateSummary> = { certificate_id: "cert_1" };
    const certPage: Partial<CertificateListPage> = { total: 0 };
    expect([
      checkInput.verifier,
      certInput.status,
      status,
      verdict,
      certDoc.certificate_id,
      checkSummary.check_id,
      checkPage.total,
      certSummary.certificate_id,
      certPage.total,
    ]).toHaveLength(9);
  });

  it("names review continuation types and webhook events", () => {
    const status: ReviewContinuationStatus = "completed";
    const progress: ReviewContinuationProgress = {
      total: 4,
      completed: 4,
      failed: 0,
      remaining: 0,
    };
    const cont: ReviewContinuation = {
      run_id: "run_1",
      status,
      progress,
      credits: { charged: 4 },
      failure: null,
    };
    const accepted: ReviewContinueAccepted = {
      review_id: "rev_1",
      continuation: cont,
      poll_after_seconds: 5,
    };
    const result: ReviewContinueResult = accepted;
    const opts: ContinueReviewOptions = { itemIds: ["itm_1"], maxChecks: 5 };
    const input: ContinueReviewInput = opts;
    const waitOpts: ContinueReviewAndWaitOptions = { ...input, timeoutMs: 60_000 };
    const cancelOpts: CancelReviewOptions = { runId: "run_1" };
    const names: Array<
      | ReviewContinuationCompleted["event"]
      | ReviewContinuationFailed["event"]
      | ReviewContinuationCancelled["event"]
      | ReviewContinuationEvent["event"]
      | ReviewContinuationEventBase["event"]
      | ReviewContinuationWebhookPayload["event"]
    > = [
      "review.continuation.completed",
      "review.continuation.failed",
      "review.continuation.cancelled",
    ];
    expect([result.review_id, waitOpts.timeoutMs, cancelOpts.runId, names.length]).toHaveLength(4);
  });

  it("names ExtractFileOptions, RunProgress, Stats, and RunWarning", () => {
    const opts: ExtractFileOptions = { filename: "doc.pdf", focus: "sales", locate: true };
    const progress: RunProgress = { message: "Checking facts", completed: 2, total: 5 };
    const stats: Stats = {
      completed: 5,
      failed: 0,
      unchecked: 2,
      sources: 12,
      domains: null,
    };
    const warning: RunWarning = {
      code: "input_truncated",
      verifier: null,
      message: "Draft was truncated at 50,000 characters.",
    };
    expect(opts.filename).toBe("doc.pdf");
    expect(progress.completed).toBe(2);
    expect(stats.domains).toBeNull();
    expect(warning.verifier).toBeNull();
  });
});

describe("index.browser runtime exports", () => {
  it("exports every error class the Node entry exports, as working constructors", async () => {
    const { build } = await import("esbuild");
    const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join, dirname } = await import("node:path");
    const { fileURLToPath, pathToFileURL } = await import("node:url");
    const root = join(dirname(fileURLToPath(import.meta.url)), "..");
    const pkg = JSON.parse(
      (await import("node:fs")).readFileSync(join(root, "package.json"), "utf-8"),
    ) as { exports: { ".": { browser: { default: string } } } };

    const dir = mkdtempSync(join(tmpdir(), "lenz-browser-"));
    try {
      const out = join(dir, "bundle.mjs");
      await build({
        stdin: { contents: 'export * from "lenz-io";', resolveDir: root, loader: "ts" },
        bundle: true,
        platform: "browser",
        format: "esm",
        write: true,
        outfile: out,
        logLevel: "silent",
        plugins: [
          {
            name: "browser-condition",
            setup(b) {
              b.onResolve({ filter: /^lenz-io$/ }, () => ({
                path: join(
                  root,
                  "src",
                  pkg.exports["."].browser.default
                    .replace(/^\.\/dist\//, "")
                    .replace(/\.js$/, ".ts"),
                ),
              }));
            },
          },
        ],
      });
      writeFileSync(join(dir, "package.json"), "{}");
      const browser = (await import(pathToFileURL(out).href)) as Record<string, unknown>;
      const node = (await import("../src/index.js")) as Record<string, unknown>;
      const errorNames = (mod: Record<string, unknown>) =>
        Object.keys(mod)
          .filter((k) => typeof mod[k] === "function" && /^[A-Z].*Error$/.test(k))
          .sort();
      expect(errorNames(browser)).toEqual(errorNames(node));
      expect(errorNames(browser)).toContain("LenzUpstreamUnavailableError");
      const Base = browser["LenzError"] as new (ctx?: object) => Error;
      for (const name of errorNames(browser)) {
        if (name === "LenzError") continue;
        const Ctor = browser[name] as { prototype: object };
        if (name === "LenzAbortError") {
          expect(Ctor.prototype instanceof Base, name).toBe(false);
          expect(Ctor.prototype instanceof Error, name).toBe(true);
          continue;
        }
        expect(Ctor.prototype instanceof Base, name).toBe(true);
      }
      const isEvent = browser["isEvent"] as (e: unknown, k: string) => boolean;
      expect(typeof isEvent).toBe("function");
      expect(isEvent({ event: "review.completed", raw: {} }, "review.completed")).toBe(false);
      expect(
        isEvent(
          {
            event: "review.completed",
            eventId: "evt_1",
            reviewId: "rev_1",
            review: {
              review_id: "rev_1",
              status: "completed",
              findings: [],
              credits: { charged: 1 },
            },
            raw: {},
          },
          "review.completed",
        ),
      ).toBe(true);
      const verdictTriage = browser["VERDICT_TRIAGE"] as Record<string, string>;
      const triageForVerdict = browser["triageForVerdict"] as (v: string) => string | null;
      const isInsufficientEvidence = browser["isInsufficientEvidence"] as (v: {
        verdict?: string;
      }) => boolean;
      const isFlagged = browser["isFlagged"] as (v: { triage?: string }) => boolean;
      expect(verdictTriage).toEqual(node["VERDICT_TRIAGE"]);
      expect(triageForVerdict("Insufficient evidence")).toBe("review");
      expect(isInsufficientEvidence({ verdict: "Insufficient evidence" })).toBe(true);
      expect(isFlagged({ triage: "fix" })).toBe(true);
      const text = (await import("node:fs")).readFileSync(out, "utf-8");
      expect(text).not.toMatch(/from\s+["']node:/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});

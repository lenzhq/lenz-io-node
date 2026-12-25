/**
 * The browser entry re-exports the same TYPES as the Node one, the webhook
 * event shapes included (the runtime `LenzWebhooks` stays Node-only).
 * A missing re-export fails `tsc --noEmit`, which runs this file.
 */

import { describe, expect, it } from "vitest";

import type {
  CancelResult,
  CancelReviewOptions,
  CertificateListPage,
  CertificateStatus,
  CertificateSummary,
  CertificateTimestamped,
  CertificateWithdrawn,
  CheckListPage,
  CheckSummary,
  CitecheckCancelled,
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
  VerificationCancelled,
  VerifyBatchItem,
  WarrantyCertificate,
} from "../src/index.browser.js";

describe("index.browser type re-exports", () => {
  it("names the review webhook events and CertificateTimestamped", () => {
    const names: Array<
      | CertificateTimestamped["event"]
      | CertificateWithdrawn["event"]
      | ReviewCompleted["event"]
      | ReviewFailed["event"]
      | ReviewEvent["event"]
      | ReviewEventBase["event"]
    > = ["certificate.timestamped", "certificate.withdrawn", "review.completed", "review.failed"];
    expect(names).toHaveLength(4);
  });

  it("names canonical check list and certificate types", () => {
    const checkInput: ListChecksInput = { page: 1, verifier: "fact", status: "completed" };
    const certInput: ListCertificatesInput = { page: 1, status: "covered" };
    const status: CertificateStatus = "withdrawn";
    const certDoc: WarrantyCertificate = { document_version: 1, certificate_id: "cert_1" };
    const checkSummary: Partial<CheckSummary> = { check_id: "chk_1" };
    const checkPage: Partial<CheckListPage> = { total: 0 };
    const certSummary: Partial<CertificateSummary> = { certificate_id: "cert_1" };
    const certPage: Partial<CertificateListPage> = { total: 0 };
    expect([
      checkInput.verifier,
      certInput.status,
      status,
      certDoc.certificate_id,
      checkSummary.check_id,
      checkPage.total,
      certSummary.certificate_id,
      certPage.total,
    ]).toHaveLength(8);
  });

  it("names the cancelled events", () => {
    const names: Array<
      VerificationCancelled["event"] | ReviewCancelled["event"] | CitecheckCancelled["event"]
    > = ["verification.cancelled", "review.cancelled", "citecheck.cancelled"];
    expect(names).toHaveLength(3);
  });

  it("names CancelResult", () => {
    const result: CancelResult = { task_id: "t", cancelled: false, status: "completed" };
    expect(result.cancelled).toBe(false);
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

  it("names VerifyBatchItem", () => {
    const item: VerifyBatchItem = { claim: "a", sourceUrl: "https://s.example/p" };
    expect(item.claim).toBe("a");
  });

  it("names ExtractFileOptions", () => {
    const opts: ExtractFileOptions = { filename: "doc.pdf", focus: "sales", locate: true };
    expect(opts.filename).toBe("doc.pdf");
  });

  it("names RunProgress, Stats, and RunWarning", () => {
    const progress: RunProgress = { message: "Checking facts", completed: 2, total: 5 };
    const stats: Stats = {
      checked: 5,
      issues: 1,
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
    expect(progress.completed).toBe(2);
    expect(stats.domains).toBeNull();
    expect(warning.verifier).toBeNull();
  });
});

describe("index.browser runtime exports", () => {
  /**
   * Bundles the package the way a browser bundler does (esbuild with
   * `platform: "browser"`, resolving `lenz-io` through package.json's
   * `browser` export condition), then imports the bundle and compares every
   * error class it exports with the Node entry's.
   */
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
        // `lenz-io` resolves through package.json's `browser` condition, to
        // the source of the file it names (dist is built after the tests).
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
        // A caller's abort is not an API answer: deliberately not a LenzError.
        if (name === "LenzAbortError") {
          expect(Ctor.prototype instanceof Base, name).toBe(false);
          expect(Ctor.prototype instanceof Error, name).toBe(true);
          continue;
        }
        expect(Ctor.prototype instanceof Base, name).toBe(true);
      }
      // isEvent, which needs no crypto, is in the browser entry too.
      const isEvent = browser["isEvent"] as (e: unknown, k: string) => boolean;
      expect(typeof isEvent).toBe("function");
      expect(isEvent({ event: "review.completed", raw: {} }, "review.completed")).toBe(false);
      expect(
        isEvent(
          {
            event: "verification.failed",
            taskId: "t",
            raw: { verification: { status: "failed", task_id: "t" } },
            verification: { status: "failed", task_id: "t" },
          },
          "verification.failed",
        ),
      ).toBe(true);
      // The bundle carries no Node-only import.
      const text = (await import("node:fs")).readFileSync(out, "utf-8");
      expect(text).not.toMatch(/from\s+["']node:/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});

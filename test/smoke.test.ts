/**
 * Opt-in smoke tests against a real Lenz environment.
 *
 * Skipped unless LENZ_E2E_KEY is set; the release workflow runs this
 * file via `npm run test:smoke`.
 *
 * Exercises `/extract` (`statements[]`), `/check` (`findings[]`),
 * `cancelCheck`, webhook signing, and `/me/usage`.
 */

import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  Lenz,
  LenzAbortError,
  LenzWebhooks,
  VERDICT_TRIAGE,
  isEvent,
  triageForVerdict,
  verifySignature,
} from "../src/index.js";

const LENZ_E2E_KEY = process.env["LENZ_E2E_KEY"] ?? "";
const LENZ_BASE_URL = process.env["LENZ_BASE_URL"] ?? "";

const maybe = LENZ_E2E_KEY ? describe : describe.skip;

maybe("smoke", () => {
  function makeClient() {
    return new Lenz({
      apiKey: LENZ_E2E_KEY,
      ...(LENZ_BASE_URL ? { baseUrl: LENZ_BASE_URL } : {}),
    });
  }

  it("quickstart statement checks", async () => {
    const client = makeClient();
    const res = await client.checkAndWait(
      {
        verifier: "fact",
        items: [{ statement: "Sharks don't get cancer" }],
      },
      { timeoutMs: 180_000 },
    );
    expect(res.findings.length).toBeGreaterThan(0);
    const first = res.findings[0]!;
    expect(first.verdict).toBeTruthy();
    expect(triageForVerdict(first.verdict)).toBe(first.triage);
    expect(Object.keys(VERDICT_TRIAGE)).toContain(first.verdict);
  }, 190_000);

  it("cancelCheck stops a run, or reports the status it had already reached", async () => {
    const client = makeClient();
    const accepted = await client.check({
      verifier: "fact",
      items: [{ statement: "The Great Wall of China is visible from the Moon with the naked eye" }],
    });
    expect(accepted.check_id).toBeTruthy();
    if (accepted.status === "completed") {
      expect(Object.keys(VERDICT_TRIAGE)).toContain(accepted.findings[0]?.verdict);
      return;
    }
    const out = await client.cancelCheck(accepted.check_id);
    expect(out.check_id).toBe(accepted.check_id);
    if (out.status === "cancelled") {
      const again = await client.cancelCheck(accepted.check_id);
      expect(again.check_id).toBe(accepted.check_id);
      expect(again.status).toBe("cancelled");
    } else {
      expect(["completed", "failed"]).toContain(out.status);
    }
  }, 60_000);

  it("check returns typed findings", async () => {
    const client = makeClient();
    const out = await client.checkAndWait({
      verifier: "fact",
      items: [{ statement: "Sharks don't get cancer" }],
    });
    expect(out.findings.length).toBeGreaterThan(0);
    const first = out.findings[0]!;
    expect(typeof first.statement).toBe("string");
    expect(Object.keys(VERDICT_TRIAGE)).toContain(first.verdict);
    expect(first.triage).toBe(triageForVerdict(first.verdict));
    expect(["high", "medium", "low"]).toContain(first.confidence);
  }, 25_000);

  it("check takes a per-call timeout", async () => {
    const client = makeClient();
    const out = await client.check(
      {
        verifier: "fact",
        items: [{ statement: "Sharks don't get cancer" }],
      },
      { timeoutMs: 100_000 },
    );
    expect(out.check_id).toBeTruthy();
  }, 110_000);

  it("an aborted checkAndWait carries its check id; the root client cancels it", async () => {
    const client = makeClient();
    const controller = new AbortController();
    const err = await client
      .checkAndWait(
        {
          verifier: "fact",
          items: [{ statement: "Honey found in ancient Egyptian tombs was still edible" }],
        },
        { signal: controller.signal, onProgress: () => controller.abort() },
      )
      .catch((e: unknown) => e);
    if (!(err instanceof LenzAbortError)) {
      expect(
        (err as { findings?: Array<{ verdict?: unknown }> }).findings?.[0]?.verdict,
      ).toBeTruthy();
      return;
    }
    expect(err.checkId).toBeTruthy();
    expect(err.idempotencyKey).toBeTruthy();
    const out = await client.cancelCheck(err.checkId!);
    expect(out.check_id).toBe(err.checkId);
  }, 60_000);

  it("webhook signature roundtrip", () => {
    const secret = "whsec_smoke_fixed";
    const now = new Date().toISOString();
    const body = Buffer.from(
      JSON.stringify({
        event: "check.completed",
        event_id: "evt_smoke",
        check_id: "chk_smoke",
        status: "completed",
        attempt: 1,
        delivered_at: now,
        check: {
          check_id: "chk_smoke",
          verifier: "fact",
          status: "completed",
          result: "clean",
          created_at: now,
          completed_at: now,
          language: "en",
          poll_after_seconds: null,
          stats: {
            triage: { fix: 0, review: 0, ok: 1, not_checked: 0 },
            completed: 1,
            failed: 0,
            unchecked: 0,
            sources: 1,
            domains: 1,
          },
          credits: { charged: 1 },
          findings: [],
          failure: null,
        },
      }),
    );
    const sig = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
    expect(verifySignature(body, sig, secret)).toBe(true);
    const wh = new LenzWebhooks({ secret });
    const event = wh.parse(body, { "X-Lenz-Signature": sig });
    expect(isEvent(event, "check.completed")).toBe(true);
  });

  it("/me/usage returns populated structure", async () => {
    const client = makeClient();
    const u = await client.usage();
    expect(typeof u.plan).toBe("string");
    expect(typeof u.credits.remaining).toBe("number");
    expect(typeof u.credits.extra).toBe("number");
    expect(typeof u.costs["fact"]).toBe("number");
    expect(typeof u.extract.daily_limit).toBe("number");
  });

  it("extract returns parseable statements", async () => {
    const brief =
      "Albert Einstein won the 1921 Nobel Prize in Physics for his theory " +
      "of general relativity. He developed the special theory of relativity " +
      "in 1905 while working as a patent clerk in Bern. Born in Ulm in " +
      "1879, he emigrated to the US in 1933 and joined the Institute for " +
      "Advanced Study.";
    const client = makeClient();
    const out = await client.extract({ text: brief });
    const statements = out.statements ?? [];
    expect(statements.length).toBeGreaterThan(0);
    expect(statements.every((s) => s.statement.trim().length > 0)).toBe(true);
  });
});

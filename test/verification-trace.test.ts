import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  isEvent,
  Lenz,
  LenzWebhooks,
  type ReviewVerification,
  type TraceSource,
  type Verification,
  type VerificationTrace,
} from "../src/index.js";
import type {
  TraceSource as BrowserTraceSource,
  VerificationTrace as BrowserVerificationTrace,
} from "../src/index.browser.js";

const SAMPLE_TRACE: VerificationTrace = {
  sources_researched: 14,
  evidence_count: 6,
  key_sources: [
    {
      title: "World Population Prospects 2024",
      url: "https://population.un.org/wpp/",
      source_name: "United Nations",
    },
    {
      title: "Global Demographics Overview",
      url: "https://data.worldbank.org/indicator/SP.POP.TOTL",
      source_name: "World Bank",
    },
  ],
  panel_verdicts: ["True", "True", "Mostly True"],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("VerificationTrace on Verification and ReviewVerification", () => {
  it("re-exports TraceSource and VerificationTrace from both Node and browser entries", () => {
    const src: BrowserTraceSource = SAMPLE_TRACE.key_sources[0]!;
    const trace: BrowserVerificationTrace = SAMPLE_TRACE;
    const nodeSrc: TraceSource = src;
    expect(nodeSrc.source_name).toBe("United Nations");
    expect(trace.panel_verdicts).toEqual(["True", "True", "Mostly True"]);
  });

  it("preserves trace on Verification from verifications.get", async () => {
    const body = {
      verification_id: "v_trace_1",
      claim: "Global population exceeded 8 billion in 2022.",
      verdict: "True",
      confidence: "high",
      lenz_score: 9,
      trace: SAMPLE_TRACE,
    };
    const client = new Lenz({
      apiKey: "lenz_test",
      fetch: async () => jsonResponse(body),
    });

    const v: Verification = await client.verifications.get("v_trace_1");
    expect(v.trace).toEqual(SAMPLE_TRACE);
    expect(v.trace?.sources_researched).toBe(14);
    expect(v.trace?.evidence_count).toBe(6);
    expect(v.trace?.key_sources[0]?.url).toBe("https://population.un.org/wpp/");
    expect(v.trace?.panel_verdicts).toEqual(["True", "True", "Mostly True"]);
    expect(v.trace?.raw).toEqual(SAMPLE_TRACE);
  });

  it("handles null and omitted trace on Verification", async () => {
    const clientNull = new Lenz({
      apiKey: "lenz_test",
      fetch: async () =>
        jsonResponse({
          verification_id: "v_trace_null",
          claim: "Water boils at 100 degrees Celsius at sea level.",
          verdict: "True",
          confidence: "high",
          lenz_score: 10,
          trace: null,
        }),
    });
    const vNull = await clientNull.verifications.get("v_trace_null");
    expect(vNull.trace).toBeNull();

    const clientOmitted = new Lenz({
      apiKey: "lenz_test",
      fetch: async () =>
        jsonResponse({
          verification_id: "v_trace_omitted",
          claim: "Water boils at 100 degrees Celsius at sea level.",
          verdict: "True",
          confidence: "high",
          lenz_score: 10,
        }),
    });
    const vOmitted = await clientOmitted.verifications.get("v_trace_omitted");
    expect(vOmitted.trace).toBeUndefined();
  });

  it("preserves trace on ReviewVerification from getReview", async () => {
    const body = {
      review_id: "rev_trace_1",
      status: "completed",
      claims: [
        {
          claim: "Global population exceeded 8 billion in 2022.",
          verification: {
            status: "completed",
            content_status: "available",
            verification_id: "v_rv_1",
            task_id: "t_1",
            claim: "Global population exceeded 8 billion in 2022.",
            language: "en",
            visibility: "private",
            depth: "standard",
            verdict: "True",
            confidence: "high",
            lenz_score: 9,
            key_finding: "UN data confirms global population passed 8 billion in 2022.",
            executive_summary: "Confirmed by UN and World Bank.",
            suggested_rewrite: null,
            warnings: [],
            created_at: "2026-11-30T10:00:00Z",
            modified_at: null,
            verification_url: "/api/v1/verifications/v_rv_1",
            url: null,
            failure: null,
            trace: SAMPLE_TRACE,
          },
        },
        {
          claim: "Another claim without trace.",
          verification: {
            status: "processing",
            content_status: "available",
            verification_id: null,
            task_id: "t_2",
            claim: null,
            language: null,
            visibility: null,
            depth: null,
            verdict: null,
            confidence: null,
            lenz_score: null,
            key_finding: null,
            executive_summary: null,
            suggested_rewrite: null,
            warnings: [],
            created_at: null,
            modified_at: null,
            verification_url: null,
            url: null,
            failure: null,
            trace: null,
          },
        },
      ],
    };
    const client = new Lenz({
      apiKey: "lenz_test",
      fetch: async () => jsonResponse(body),
    });

    const review = await client.getReview("rev_trace_1", { view: "full" });
    const rv1: ReviewVerification | null = review.claims[0]!.verification;
    const rv2: ReviewVerification | null = review.claims[1]!.verification;
    expect(rv1?.trace).toEqual(SAMPLE_TRACE);
    expect(rv1?.trace?.key_sources[1]?.source_name).toBe("World Bank");
    expect(rv2?.trace).toBeNull();
  });

  it("carries trace on verification.completed webhook result", () => {
    const secret = "whsec_test_trace";
    const payload = {
      event: "verification.completed",
      task_id: "t_wh_1",
      attempt: 1,
      delivered_at: new Date().toISOString(),
      result: {
        verification_id: "v_wh_1",
        claim: "Global population exceeded 8 billion in 2022.",
        verdict: "True",
        confidence: "high",
        lenz_score: 9,
        trace: SAMPLE_TRACE,
      },
    };
    const rawBody = Buffer.from(JSON.stringify(payload), "utf-8");
    const sig = "sha256=" + createHmac("sha256", secret).update(rawBody).digest("hex");

    const event = new LenzWebhooks({ secret }).parse(rawBody, { "x-lenz-signature": sig });
    expect(isEvent(event, "verification.completed")).toBe(true);
    if (isEvent(event, "verification.completed")) {
      expect(event.verification.result?.trace).toEqual(SAMPLE_TRACE);
      expect(event.verification.result?.trace?.panel_verdicts).toEqual([
        "True",
        "True",
        "Mostly True",
      ]);
    }
  });
});

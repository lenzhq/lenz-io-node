/**
 * Unit tests for user-supplied sources in /review, /review/file, and /check.
 */

import { describe, expect, it, vi } from "vitest";

import { Lenz } from "../src/index.js";
import type { CheckOptions, ReviewOptions, SuppliedSource } from "../src/index.js";

interface FetchCall {
  url: string;
  init: RequestInit;
}

function makeFetch(responses: Array<{ status?: number; body?: unknown }>) {
  const queue = [...responses];
  const calls: FetchCall[] = [];
  const impl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = queue.shift();
    if (!next) throw new Error("No more mocked responses");
    return new Response(next.body === undefined ? null : JSON.stringify(next.body), {
      status: next.status ?? 200,
      headers: { "content-type": "application/json", "x-lenz-api-version": "2027-02-01" },
    });
  });
  return { fn: impl, calls };
}

describe("supplied_sources", () => {
  it("exports canonical review and check option aliases", () => {
    const reviewOpts: ReviewOptions = { text: "test draft" };
    const checkOpts: CheckOptions = { verifier: "fact", items: ["test statement"] };
    expect(reviewOpts.text).toBe("test draft");
    expect(checkOpts.verifier).toBe("fact");
  });

  describe("review() wire formatting", () => {
    it("omits supplied_sources when undefined", async () => {
      const { fn: fetchFn, calls } = makeFetch([
        { status: 202, body: { review_id: "rev_1", status: "queued" } },
      ]);
      const client = new Lenz({ apiKey: "lenz_test", fetch: fetchFn as unknown as typeof fetch });
      await client.review({ text: "Review draft text." });

      expect(calls).toHaveLength(1);
      const body = JSON.parse(String(calls[0]!.init.body));
      expect(body.supplied_sources).toBeUndefined();
    });

    it("forwards supplied_sources with camelCase publishedDate normalized", async () => {
      const { fn: fetchFn, calls } = makeFetch([
        { status: 202, body: { review_id: "rev_1", status: "queued" } },
      ]);
      const client = new Lenz({ apiKey: "lenz_test", fetch: fetchFn as unknown as typeof fetch });
      const sources: SuppliedSource[] = [
        {
          text: "Supplied review reference.",
          title: "Policy Memo",
          publishedDate: "2027-01-10",
        },
      ];
      await client.review({ text: "Review draft text.", suppliedSources: sources });

      expect(calls).toHaveLength(1);
      const body = JSON.parse(String(calls[0]!.init.body));
      expect(body.supplied_sources).toEqual([
        {
          text: "Supplied review reference.",
          title: "Policy Memo",
          published_date: "2027-01-10",
        },
      ]);
    });

    it("accepts identical suppliedSources and supplied_sources with distinct object references", async () => {
      const { fn: fetchFn, calls } = makeFetch([
        { status: 202, body: { review_id: "rev_1", status: "queued" } },
      ]);
      const client = new Lenz({ apiKey: "lenz_test", fetch: fetchFn as unknown as typeof fetch });
      await client.review({
        text: "Review draft text.",
        suppliedSources: [{ text: "A", publishedDate: "2027-01-01" }],
        supplied_sources: [{ text: "A", published_date: "2027-01-01" }],
      });
      expect(calls).toHaveLength(1);
      const body = JSON.parse(String(calls[0]!.init.body));
      expect(body.supplied_sources).toEqual([{ text: "A", published_date: "2027-01-01" }]);
    });

    it("rejects conflicting suppliedSources / supplied_sources or publishedDate / published_date", async () => {
      const client = new Lenz({ apiKey: "lenz_test" });
      await expect(
        client.review({
          text: "Draft.",
          suppliedSources: [{ text: "A" }],
          supplied_sources: [{ text: "B" }],
        }),
      ).rejects.toThrow(/suppliedSources and supplied_sources differ/);

      await expect(
        client.review({
          text: "Draft.",
          suppliedSources: [
            { text: "A", publishedDate: "2027-01-01", published_date: "2027-01-02" },
          ],
        }),
      ).rejects.toThrow(/publishedDate and published_date differ/);
    });
  });

  describe("check() wire formatting", () => {
    it("forwards top-level supplied_sources and per-item citation sourceText / publishedDate", async () => {
      const { fn: fetchFn, calls } = makeFetch([
        {
          status: 202,
          body: {
            check_id: "chk_1",
            verifier: "citation",
            status: "queued",
            result: null,
            created_at: "2027-02-01T00:00:00Z",
            completed_at: null,
            language: "en",
            poll_after_seconds: 5,
            credits: { charged: 0 },
            findings: [],
            failure: null,
          },
        },
      ]);
      const client = new Lenz({ apiKey: "lenz_test", fetch: fetchFn as unknown as typeof fetch });
      await client.check({
        verifier: "citation",
        items: [
          {
            statement: "Statement 1",
            url: "https://example.com/one",
            sourceText: "Direct source text",
            publishedDate: "2027-01-15",
          },
        ],
        suppliedSources: [{ text: "Reference doc", doi: "10.1038/s41586-020-2649-2" }],
      });

      const body = JSON.parse(String(calls[0]!.init.body));
      expect(body.items).toEqual([
        {
          statement: "Statement 1",
          url: "https://example.com/one",
          source_text: "Direct source text",
          published_date: "2027-01-15",
        },
      ]);
      expect(body.supplied_sources).toEqual([
        { text: "Reference doc", doi: "10.1038/s41586-020-2649-2" },
      ]);
    });

    it("throws on conflicting camelCase and snake_case citation item aliases", async () => {
      const client = new Lenz({ apiKey: "lenz_test" });
      await expect(
        client.check({
          verifier: "citation",
          items: [{ statement: "Conflict", sourceText: "A", source_text: "B" }],
        }),
      ).rejects.toThrow(/sourceText and source_text differ/);
    });
  });
});

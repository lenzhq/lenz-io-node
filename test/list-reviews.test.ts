import { describe, expect, it, vi } from "vitest";

import {
  Lenz,
  LenzAbortError,
  LenzValidationError,
  type ListReviewsOptions,
  type ReviewList,
  type ReviewListItem,
  type Stats,
} from "../src/index.js";

function makeReviewItem(
  id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    review_id: id,
    status: "completed",
    result: "issues_found",
    created_at: "2027-02-01T19:00:39.962779Z",
    completed_at: "2027-02-01T19:01:57.678147Z",
    language: "en",
    policy: {
      max_checks: 20,
      verifiers: ["fact", "citation", "math", "visual", "logic", "reference"],
      suggest_edits: false,
    },
    stats: {
      triage: { fix: 2, review: 0, ok: 2, not_checked: 0 },
      completed: 4,
      failed: 0,
      unchecked: 0,
      sources: 12,
      domains: 8,
    },
    credits: { charged: 4 },
    failure: null,
    ...overrides,
  };
}

function mockFetchPages(
  ...pagesData: Array<{
    items: Array<Record<string, unknown>>;
    page: number;
    page_size: number;
    total?: number;
  }>
) {
  const urls: string[] = [];
  const headersList: Array<Headers> = [];
  const queue = [...pagesData];

  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    urls.push(String(url));
    headersList.push(new Headers(init?.headers));
    const next = queue.shift();
    if (!next) throw new Error("Fetched past the end of mocked responses");
    const body: ReviewList = {
      items: next.items as unknown as ReviewListItem[],
      total: next.total ?? 99,
      page: next.page,
      page_size: next.page_size,
    };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: {
        "content-type": "application/json",
        "x-request-id": `req-${next.page}`,
        "x-lenz-api-version": "2027-02-01",
      },
    });
  }) as unknown as typeof globalThis.fetch;

  return { fetch: fetchImpl, urls, headersList };
}

async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of it) out.push(x);
  return out;
}

const reviewIds = (rows: ReviewListItem[]) => rows.map((r) => r.review_id);

describe("listReviews()", () => {
  it("queries GET /reviews?page=1 by default", async () => {
    const item1 = makeReviewItem("rev_1");
    const { fetch, urls } = mockFetchPages({ items: [item1], page: 1, page_size: 20, total: 1 });
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    const res = await client.listReviews();
    expect(res.items).toHaveLength(1);
    expect(res.items[0]!.review_id).toBe("rev_1");
    expect(res.total).toBe(1);
    expect(res.page).toBe(1);
    expect(res.page_size).toBe(20);

    expect(urls).toHaveLength(1);
    const parsedUrl = new URL(urls[0]!);
    expect(parsedUrl.pathname).toBe("/api/v1/reviews");
    expect(parsedUrl.search).toBe("?page=1");
  });

  it("sends explicit page, pageSize, status, and createdAfter as query parameters", async () => {
    const item1 = makeReviewItem("rev_a");
    const { fetch, urls } = mockFetchPages({ items: [item1], page: 2, page_size: 50, total: 100 });
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    const res = await client.listReviews({
      page: 2,
      pageSize: 50,
      status: "completed",
      createdAfter: "2027-02-01T00:00:00Z",
    });
    expect(res.items[0]!.review_id).toBe("rev_a");
    expect(urls).toHaveLength(1);
    const parsedUrl = new URL(urls[0]!);
    expect(parsedUrl.searchParams.get("page")).toBe("2");
    expect(parsedUrl.searchParams.get("page_size")).toBe("50");
    expect(parsedUrl.searchParams.get("status")).toBe("completed");
    expect(parsedUrl.searchParams.get("created_after")).toBe("2027-02-01T00:00:00Z");
  });

  it("eagerly refuses invalid pageSize and status before making any request", async () => {
    const { fetch, urls } = mockFetchPages();
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    for (const bad of [0, -1, 101, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const p = client.listReviews({ pageSize: bad });
      await expect(p).rejects.toBeInstanceOf(LenzValidationError);
      const err = await p.catch((e) => e);
      expect(err.code).toBe("invalid_page_size");
      expect(err.param).toBe("pageSize");
    }

    await expect(
      client.listReviews({ status: "assessing" as unknown as ListReviewsOptions["status"] }),
    ).rejects.toMatchObject({ code: "invalid_argument", param: "status" });

    expect(urls).toHaveLength(0);
  });

  it("eagerly refuses options that are not an object", async () => {
    const { fetch, urls } = mockFetchPages();
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    for (const bad of [null, "str", 42, [1, 2]]) {
      const p = client.listReviews(bad as unknown as ListReviewsOptions);
      await expect(p).rejects.toBeInstanceOf(LenzValidationError);
      const err = await p.catch((e) => e);
      expect(err.code).toBe("invalid_option");
      expect(err.param).toBe("options");
    }

    expect(urls).toHaveLength(0);
  });

  it("preserves response metadata (.raw, .httpStatus, .headers) and item .raw and stats", async () => {
    const item1 = makeReviewItem("rev_raw", {
      stats: {
        triage: { fix: 1, review: 1, ok: 2, not_checked: 0 },
        completed: 4,
        failed: 0,
        unchecked: 1,
        sources: 14,
        domains: null,
      },
    });
    const { fetch } = mockFetchPages({ items: [item1], page: 1, page_size: 20, total: 1 });
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    const res = await client.listReviews();
    expect(res.httpStatus).toBe(200);
    expect(res.headers["x-request-id"]).toBe("req-1");
    expect(res.raw).toEqual({
      items: [item1],
      total: 1,
      page: 1,
      page_size: 20,
    });
    const row = res.items[0]!;
    expect(row.raw).toEqual(item1);
    const stats: Stats | null | undefined = row.stats;
    expect(stats?.domains).toBeNull();
    expect(stats?.completed).toBe(4);
  });
});

describe("listAllReviews()", () => {
  it("walks every page and stops on a short page, empty page, or total", async () => {
    const { fetch, urls } = mockFetchPages(
      { items: [makeReviewItem("r1"), makeReviewItem("r2")], page: 1, page_size: 2 },
      { items: [makeReviewItem("r3"), makeReviewItem("r4")], page: 2, page_size: 2 },
      { items: [makeReviewItem("r5")], page: 3, page_size: 2 },
    );
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    const rows = await collect(client.listAllReviews());
    expect(reviewIds(rows)).toEqual(["r1", "r2", "r3", "r4", "r5"]);
    expect(urls.map((u) => new URL(u).searchParams.get("page"))).toEqual(["1", "2", "3"]);
  });

  it("stops on an empty page and when page * page_size >= total", async () => {
    const { fetch, urls } = mockFetchPages(
      { items: [makeReviewItem("r1"), makeReviewItem("r2")], page: 1, page_size: 2, total: 4 },
      { items: [makeReviewItem("r3"), makeReviewItem("r4")], page: 2, page_size: 2, total: 4 },
    );
    const client = new Lenz({ apiKey: "lenz_t", fetch });
    expect(reviewIds(await collect(client.listAllReviews()))).toEqual(["r1", "r2", "r3", "r4"]);
    expect(urls).toHaveLength(2);
  });

  it("eagerly refuses invalid start page or pageSize when called", () => {
    const { fetch, urls } = mockFetchPages();
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    for (const bad of [0, -1, 1.5, Number.NaN]) {
      expect(() => client.listAllReviews({ page: bad })).toThrowError(LenzValidationError);
    }
    for (const bad of [0, -1, 101, 1.5, Number.NaN]) {
      expect(() => client.listAllReviews({ pageSize: bad })).toThrowError(LenzValidationError);
    }
    expect(urls).toHaveLength(0);
  });

  it("stops and throws LenzAbortError when signal fires", async () => {
    const controller = new AbortController();
    const { fetch, urls } = mockFetchPages(
      { items: [makeReviewItem("r1"), makeReviewItem("r2")], page: 1, page_size: 2 },
      { items: [makeReviewItem("r3")], page: 2, page_size: 2 },
    );
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    const out: ReviewListItem[] = [];
    await expect(async () => {
      for await (const row of client.listAllReviews({ signal: controller.signal })) {
        out.push(row);
        controller.abort();
      }
    }).rejects.toBeInstanceOf(LenzAbortError);
    expect(out).toHaveLength(1);
    expect(urls).toHaveLength(1);
  });

  it("propagates withOptions headers", async () => {
    const { fetch, headersList } = mockFetchPages(
      { items: [makeReviewItem("r1")], page: 1, page_size: 20 },
      { items: [makeReviewItem("r2")], page: 1, page_size: 20 },
    );
    const client = new Lenz({ apiKey: "lenz_t", fetch });
    const scoped = client.withOptions({ headers: { "X-Custom-Scope": "unit-test" } });

    await scoped.listReviews();
    expect(headersList[0]!.get("x-custom-scope")).toBe("unit-test");
    await collect(scoped.listAllReviews());
    expect(headersList[1]!.get("x-custom-scope")).toBe("unit-test");
  });
});

describe("deleteReview() and keyless getReview()", () => {
  it("deleteReview returns true on 200 and idempotently on 404", async () => {
    const statuses = [200, 404];
    const urls: string[] = [];
    const methods: string[] = [];
    const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      urls.push(String(url));
      methods.push(init?.method ?? "GET");
      const status = statuses.shift() ?? 200;
      const body = status === 200 ? { ok: true } : { detail: "Not found." };
      return new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json", "x-lenz-api-version": "2027-02-01" },
      });
    }) as unknown as typeof globalThis.fetch;

    const client = new Lenz({ apiKey: "lenz_t", fetch });
    expect(await client.deleteReview("rev_123")).toBe(true);
    expect(await client.deleteReview("rev_123")).toBe(true);
    expect(methods).toEqual(["DELETE", "DELETE"]);
    expect(new URL(urls[0]!).pathname).toBe("/api/v1/reviews/rev_123");
  });

  it("deleteReview refuses empty or dot-segment IDs before making a request", async () => {
    const fetch = vi.fn() as unknown as typeof globalThis.fetch;
    const client = new Lenz({ apiKey: "lenz_t", fetch });
    for (const bad of ["", ".", ".."]) {
      await expect(client.deleteReview(bad)).rejects.toBeInstanceOf(LenzValidationError);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("getReview works without an API key and sends Authorization when configured", async () => {
    const prevKey = process.env["LENZ_API_KEY"];
    delete process.env["LENZ_API_KEY"];
    try {
      const headersSeen: Headers[] = [];
      const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        headersSeen.push(new Headers(init?.headers));
        return new Response(
          JSON.stringify({
            ...makeReviewItem("rev_unlisted"),
            poll_after_seconds: null,
            findings: [],
          }),
          {
            status: 200,
            headers: { "content-type": "application/json", "x-lenz-api-version": "2027-02-01" },
          },
        );
      }) as unknown as typeof globalThis.fetch;

      const unauth = new Lenz({ fetch });
      const res1 = await unauth.getReview("rev_unlisted");
      expect(res1.review_id).toBe("rev_unlisted");
      expect(headersSeen[0]!.has("authorization")).toBe(false);

      await expect(unauth.waitForReview("rev_unlisted")).rejects.toThrow(/API key/i);

      const authed = new Lenz({ apiKey: "lenz_secret", fetch });
      const res2 = await authed.getReview("rev_unlisted");
      expect(res2.review_id).toBe("rev_unlisted");
      expect(headersSeen[1]!.get("authorization")).toBe("Bearer lenz_secret");
    } finally {
      if (prevKey !== undefined) process.env["LENZ_API_KEY"] = prevKey;
    }
  });
});

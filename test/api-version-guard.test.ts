/**
 * lenz-io v4 reads only the 2027-02-01 response shape. It sends that version
 * on every request, and refuses a success response that names another one.
 */

import { describe, expect, it } from "vitest";

import {
  API_VERSION,
  Lenz,
  LenzApiVersionError,
  LenzError,
  LenzNotFoundError,
  LenzValidationError,
} from "../src/index.js";
import * as browser from "../src/index.browser.js";

const SERVED = "X-Lenz-API-Version";

function recorder(respond: () => Response): {
  fetch: typeof fetch;
  sent: Array<Record<string, string>>;
} {
  const sent: Array<Record<string, string>> = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    sent.push(Object.fromEntries(new Headers(init.headers).entries()));
    return respond();
  }) as unknown as typeof fetch;
  return { fetch: fetchImpl, sent };
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

async function thrown(call: () => Promise<unknown>): Promise<LenzError> {
  try {
    await call();
  } catch (exc) {
    return exc as LenzError;
  }
  throw new Error("expected an error");
}

describe("the version header is the SDK's, on every request", () => {
  it("sends X-Lenz-API-Version: 2027-02-01 on every request", async () => {
    expect(API_VERSION).toBe("2027-02-01");
    const { fetch, sent } = recorder(() => json({ items: [], total: 0, page: 1, page_size: 20 }));
    const client = new Lenz({ apiKey: "lenz_t", fetch });
    await client.usage();
    await client.listReviews();
    await client.listChecks();
    expect(sent).toHaveLength(3);
    for (const headers of sent) expect(headers["x-lenz-api-version"]).toBe("2027-02-01");
  });

  it("replaces a stale value a call carries in its own headers, whatever the casing", async () => {
    const { fetch, sent } = recorder(() => json({}));
    const client = new Lenz({ apiKey: "lenz_t", fetch });
    await client.request({
      method: "GET",
      path: "/me/usage",
      headers: { "x-lenz-api-version": "2026-10-11", "X-LENZ-API-VERSION": "2026-05-13" },
    });
    expect(sent[0]!["x-lenz-api-version"]).toBe("2027-02-01");
  });
});

describe("a response from another API version is refused", () => {
  it("throws LenzApiVersionError on a success body served in 2026-10-11", async () => {
    const older = { review_id: "rev_1", status: "queued" };
    const { fetch } = recorder(() => json(older, 202, { [SERVED]: "2026-10-11" }));
    const client = new Lenz({ apiKey: "lenz_t", fetch, maxRetries: 0 });
    const err = await thrown(() => client.review({ text: "The sky is blue." }));
    expect(err).toBeInstanceOf(LenzApiVersionError);
    expect(err).toBeInstanceOf(LenzError);
    expect(err.message).toBe("The API answered 2026-10-11; this SDK reads 2027-02-01 only.");
    expect((err as LenzApiVersionError).apiVersion).toBe("2026-10-11");
    expect((err as LenzApiVersionError).servedVersion).toBe("2026-10-11");
    expect((err as LenzApiVersionError).expectedVersion).toBe("2027-02-01");
    expect(err.statusCode).toBe(202);
    expect(err.body).toEqual(older);
  });

  it("an error response is the error itself, with the version in servedVersion", async () => {
    const older = { detail: [{ loc: ["body", "text"], msg: "Field required", type: "missing" }] };
    const { fetch } = recorder(() => json(older, 422, { [SERVED]: "2026-10-11" }));
    const client = new Lenz({ apiKey: "lenz_t", fetch, maxRetries: 0 });
    const err = await thrown(() => client.review({ text: "x" }));
    expect(err).not.toBeInstanceOf(LenzApiVersionError);
    expect(err).toBeInstanceOf(LenzValidationError);
    expect(err.statusCode).toBe(422);
    expect(err.servedVersion).toBe("2026-10-11");
    expect(err.body).toEqual(older);
  });

  it("an error response is retried as this version's would be", async () => {
    let calls = 0;
    const { fetch } = recorder(() => {
      calls += 1;
      return json({ detail: "x" }, 502, { [SERVED]: "2026-10-11", "Retry-After": "0" });
    });
    const client = new Lenz({ apiKey: "lenz_t", fetch, maxRetries: 2 });
    const err = await thrown(() => client.usage());
    expect(err).not.toBeInstanceOf(LenzApiVersionError);
    expect(err.statusCode).toBe(502);
    expect(calls).toBe(3);
  });

  it("throws the version error even when the body cannot be read", async () => {
    const broken = new ReadableStream({
      start(controller) {
        controller.error(new TypeError("terminated"));
      },
    });
    const { fetch } = recorder(
      () => new Response(broken, { status: 200, headers: { [SERVED]: "2026-10-11" } }),
    );
    const client = new Lenz({ apiKey: "lenz_t", fetch, maxRetries: 0 });
    const err = await thrown(() => client.usage());
    expect(err).toBeInstanceOf(LenzApiVersionError);
    expect(err.body).toBeNull();
  });

  it("is not read as 'already deleted' on a 404 delete: the 404 is thrown", async () => {
    const { fetch } = recorder(() =>
      json({ detail: "Not found." }, 404, { [SERVED]: "2026-10-11" }),
    );
    const client = new Lenz({ apiKey: "lenz_t", fetch, maxRetries: 0 });
    const err = await thrown(() => client.deleteReview("rev_1"));
    expect(err).toBeInstanceOf(LenzNotFoundError);
    expect(err.servedVersion).toBe("2026-10-11");
  });

  it("ends a wait at once instead of polling to the deadline", async () => {
    let calls = 0;
    const { fetch } = recorder(() => {
      calls += 1;
      return json({ review_id: "rev_1", status: "running", findings: [] }, 200, {
        [SERVED]: "2026-10-11",
      });
    });
    const client = new Lenz({ apiKey: "lenz_t", fetch, maxRetries: 0 });
    const err = await thrown(() => client.waitForReview("rev_1", { timeoutMs: 5_000 }));
    expect(err).toBeInstanceOf(LenzApiVersionError);
    expect(calls).toBe(1);
  });

  it("passes a response that names 2027-02-01 or omits the header", async () => {
    const { fetch: f1 } = recorder(() => json({ ok: true }, 200, { [SERVED]: API_VERSION }));
    await expect(
      new Lenz({ apiKey: "lenz_t", fetch: f1 }).request({ method: "GET", path: "/me/usage" }),
    ).resolves.toEqual({ ok: true });

    const { fetch: f2 } = recorder(() => json({ ok: true }));
    await expect(
      new Lenz({ apiKey: "lenz_t", fetch: f2 }).request({ method: "GET", path: "/me/usage" }),
    ).resolves.toEqual({ ok: true });
  });

  it("is exported from the browser entry as well", () => {
    expect(browser.LenzApiVersionError).toBe(LenzApiVersionError);
  });
});

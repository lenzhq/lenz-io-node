import { describe, expect, it, vi } from "vitest";

import { Lenz } from "../src/index.js";

interface FetchCall {
  url: string;
  init: RequestInit;
}

function makeFetch(responses: Array<{ status?: number; body?: unknown }>) {
  const queue = Array.from(responses);
  const calls: FetchCall[] = [];
  const impl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = queue.shift();
    if (!next) throw new Error("No more mocked responses");
    return new Response(JSON.stringify(next.body ?? {}), {
      status: next.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  });
  return { fetch: impl as unknown as typeof fetch, calls };
}

function sentBody(call: FetchCall): Record<string, unknown> {
  return JSON.parse(String(call.init.body)) as Record<string, unknown>;
}

const EXTRACT_OK = {
  status: "ready",
  statements: [{ statement: "Ada won in 2024.", positions: null }],
  language: "en",
};

describe("extract() context", () => {
  it("trims and sends context, omits when null/undefined, and validates code points and bare URLs", async () => {
    const emoji1500 = "🔥".repeat(1500);
    const { fetch, calls } = makeFetch(Array.from({ length: 9 }, () => ({ body: EXTRACT_OK })));
    const client = new Lenz({ apiKey: "lenz_t", fetch });

    await client.extract({ text: "She won in 2024.", context: "  Preceding paragraph.  " });
    await client.extract({ text: "She won in 2024.", context: null });
    await client.extract({ text: "She won in 2024.", context: undefined });
    await client.extract({ text: "She won in 2024." });
    await client.extract({ text: "She won in 2024.", context: emoji1500 });
    await client.extract({ text: "She won in 2024.", context: `  ${"a".repeat(1500)}  ` });
    await client.extract({ text: "She won in 2024.", context: "\u0085Trimmed.\u001f" });
    await client.extract({ text: "She won in 2024.", context: "\uFEFFPreserved BOM" });
    await client.extract({
      text: "See https://example.com for details.",
      context: "Prose with URL",
    });

    expect(sentBody(calls[0]!)).toEqual({
      text: "She won in 2024.",
      context: "Preceding paragraph.",
    });
    expect("context" in sentBody(calls[1]!)).toBe(false);
    expect("context" in sentBody(calls[2]!)).toBe(false);
    expect("context" in sentBody(calls[3]!)).toBe(false);
    expect(sentBody(calls[4]!)["context"]).toBe(emoji1500);
    expect(sentBody(calls[5]!)["context"]).toBe("a".repeat(1500));
    expect(sentBody(calls[6]!)["context"]).toBe("Trimmed.");
    expect(sentBody(calls[7]!)["context"]).toBe("\uFEFFPreserved BOM");
    expect(sentBody(calls[8]!)["context"]).toBe("Prose with URL");

    const beforeBadCalls = calls.length;
    for (const bad of [
      "",
      "   \t\n ",
      "\u0085",
      "\u001c\u001f",
      "a".repeat(1501),
      "🔥".repeat(1501),
      123 as unknown as string,
      true as unknown as string,
      {} as unknown as string,
    ]) {
      await expect(client.extract({ text: "Excerpt.", context: bad })).rejects.toMatchObject({
        name: "LenzValidationError",
        code: "invalid_argument",
        param: "context",
        message: expect.stringMatching(/^extract\(\):/),
      });
    }

    for (const urlInput of [
      "https://example.com/article",
      "  http://example.com/page  ",
      "HTTPS://example.com",
      "HTTP://Example.COM/page",
    ]) {
      await expect(client.extract({ text: urlInput, context: "Background" })).rejects.toMatchObject(
        {
          name: "LenzValidationError",
          code: "conflicting_input",
          param: "context",
          message: expect.stringMatching(/^extract\(\):/),
        },
      );
    }

    expect(calls.length).toBe(beforeBadCalls);
  });

  it("handles a 20,000-space document in linear time without regex backtracking", async () => {
    const { fetch, calls } = makeFetch([{ body: EXTRACT_OK }]);
    const client = new Lenz({ apiKey: "lenz_t", fetch });
    const hugeWhitespaceDoc = `Start.${" ".repeat(20_000)}End.`;
    const t0 = performance.now();
    await client.extract({
      text: hugeWhitespaceDoc,
      context: `${" ".repeat(20_000)}Background.${" ".repeat(20_000)}`,
    });
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(200);
    expect(sentBody(calls[0]!)["context"]).toBe("Background.");
  });
});

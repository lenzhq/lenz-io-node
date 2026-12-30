/**
 * Example invariants and deprecation ratchet:
 *
 * 1. Examples never send a claim they do not have (`claim: x.claim ?? ""`).
 * 2. All examples compile cleanly under `tsconfig.examples.json`.
 * 3. Every example under `examples/`, canonical `README.md` code blocks,
 *    `skills/lenz-api/SKILL.md`, and `context7.json` use zero deprecated
 *    endpoints, deprecated properties, or pre-2027-02-01 verdict labels.
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { describe, expect, it } from "vitest";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const EXAMPLES_DIR = join(REPO_ROOT, "examples");
const CORE_EXAMPLES_DIR = join(EXAMPLES_DIR, "core");
const README_PATH = join(REPO_ROOT, "README.md");
const SKILL_PATH = join(REPO_ROOT, "skills", "lenz-api", "SKILL.md");
const CONTEXT7_PATH = join(REPO_ROOT, "context7.json");

const DEPRECATED_ENDPOINTS = new Set<string>([
  "assess",
  "verify",
  "verifyAndWait",
  "verifyBatch",
  "verifyBatchAndWait",
  "citecheck",
  "citecheckAndWait",
  "getCitecheck",
  "cancelCitecheck",
]);

const DEPRECATED_NAMESPACES = new Set<string>(["verifications"]);

const DEPRECATED_PROPERTIES = new Set<string>([
  "outcome",
  "is_issue",
  "summary",
  "maxCitations",
  "max_citations",
  "maxAssessments",
  "maxVerifications",
  "escalate",
  "more_claims",
  "more_claim_locations",
  "more_citations",
  "suggestRewrite",
  "suggest_rewrite",
  "review_index",
  "reviewIndex",
  "claims",
  "citations",
  "citation_issues",
  "citation_failures",
  "allow_without_supplied",
  "allowWithoutSupplied",
  "view",
]);

const LEGACY_VERDICT_PATTERNS: readonly RegExp[] = [
  /\bNo Public Record\b/,
  /\bMostly accurate\b/,
  /\bMostly inaccurate\b/,
  /`Inaccurate`|["']Inaccurate["']/,
  /`Unsupported`|["']Unsupported["']/,
  /`No evidence`|["']No evidence["']/,
];

const CANONICAL_README_SECTIONS = new Set<string>([
  "First call",
  "Review a draft",
  "Extract statements and check with a verifier",
  "Check citations",
  "Quickstart — the canonical integration",
  "Quickstart demo",
]);

function walkTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      results.push(full);
    }
  }
  return results.sort();
}

function toPosixRelative(baseDir: string, fullPath: string): string {
  return relative(baseDir, fullPath).split(sep).join("/");
}

function getPropertyNameText(name: ts.PropertyName): string | null {
  if (
    ts.isIdentifier(name) ||
    ts.isStringLiteral(name) ||
    ts.isNoSubstitutionTemplateLiteral(name)
  ) {
    return name.text;
  }
  return null;
}

function findDeprecatedUsages(sourceText: string, fileName: string): string[] {
  const sf = ts.createSourceFile(
    fileName,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const violations: string[] = [];

  function report(node: ts.Node, message: string): void {
    const { line, character } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    violations.push(`${fileName}:${line + 1}:${character + 1} ${message}`);
  }

  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node)) {
      const expr = node.expression;
      let methodName: string | null = null;
      if (ts.isPropertyAccessExpression(expr)) {
        methodName = expr.name.text;
      } else if (
        ts.isElementAccessExpression(expr) &&
        (ts.isStringLiteral(expr.argumentExpression) ||
          ts.isNoSubstitutionTemplateLiteral(expr.argumentExpression))
      ) {
        methodName = expr.argumentExpression.text;
      }
      if (methodName && DEPRECATED_ENDPOINTS.has(methodName)) {
        report(expr, `uses deprecated endpoint method "${methodName}()"`);
      }
    }

    if (ts.isPropertyAccessExpression(node) && DEPRECATED_NAMESPACES.has(node.name.text)) {
      report(node.name, `accesses deprecated endpoint namespace ".${node.name.text}"`);
    }

    if (ts.isPropertyAccessExpression(node) && DEPRECATED_PROPERTIES.has(node.name.text)) {
      report(node.name, `accesses deprecated property ".${node.name.text}"`);
    }

    if (
      ts.isElementAccessExpression(node) &&
      (ts.isStringLiteral(node.argumentExpression) ||
        ts.isNoSubstitutionTemplateLiteral(node.argumentExpression)) &&
      DEPRECATED_PROPERTIES.has(node.argumentExpression.text)
    ) {
      report(
        node.argumentExpression,
        `accesses deprecated property '["${node.argumentExpression.text}"]'`,
      );
    }

    if (ts.isPropertyAssignment(node)) {
      const propName = getPropertyNameText(node.name);
      if (propName && DEPRECATED_PROPERTIES.has(propName)) {
        report(node.name, `sets deprecated property "${propName}"`);
      }
    }

    if (ts.isShorthandPropertyAssignment(node) && DEPRECATED_PROPERTIES.has(node.name.text)) {
      report(node.name, `sets deprecated property "${node.name.text}"`);
    }

    if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      const propName = node.propertyName
        ? getPropertyNameText(node.propertyName)
        : ts.isIdentifier(node.name)
          ? node.name.text
          : null;
      if (propName && DEPRECATED_PROPERTIES.has(propName)) {
        report(node, `destructures deprecated property "${propName}"`);
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sf);
  return violations;
}

function extractCanonicalReadmeTsBlocks(
  markdown: string,
): Array<{ section: string; code: string }> {
  const blocks: Array<{ section: string; code: string }> = [];
  const lines = markdown.split(/\r?\n/);
  let currentH2: string | null = null;
  let currentH3: string | null = null;
  let inTsFence = false;
  let fenceLines: string[] = [];

  for (const line of lines) {
    if (!inTsFence) {
      const h2 = /^##\s+(.+?)\s*$/.exec(line);
      if (h2) {
        currentH2 = h2[1] ?? null;
        currentH3 = null;
        continue;
      }
      const h3 = /^###\s+(.+?)\s*$/.exec(line);
      if (h3) {
        currentH3 = h3[1] ?? null;
        continue;
      }
      if (/^```ts\s*$/.test(line)) {
        const isLegacySubsection = currentH3 !== null && /legacy/i.test(currentH3);
        if (currentH2 && CANONICAL_README_SECTIONS.has(currentH2) && !isLegacySubsection) {
          inTsFence = true;
          fenceLines = [];
        }
      }
    } else if (/^```\s*$/.test(line)) {
      blocks.push({ section: currentH2 ?? "unknown", code: fenceLines.join("\n") });
      inTsFence = false;
      fenceLines = [];
    } else {
      fenceLines.push(line);
    }
  }

  return blocks;
}

const ALL_EXAMPLE_FILES = walkTsFiles(EXAMPLES_DIR);

it.each(readdirSync(CORE_EXAMPLES_DIR).filter((f) => f.endsWith(".ts")))(
  "%s never sends an empty claim",
  (file) => {
    const text = readFileSync(join(CORE_EXAMPLES_DIR, file), "utf-8");
    expect(text).not.toMatch(/claim:\s*[\w.]+\.claim\s*\?\?\s*""/);
  },
);

describe("canonical examples deprecation ratchet", () => {
  it("compiles all examples cleanly under tsconfig.examples.json", () => {
    const configPath = join(REPO_ROOT, "tsconfig.examples.json");
    const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
    expect(configFile.error).toBeUndefined();

    const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, REPO_ROOT);
    expect(parsed.errors).toEqual([]);

    const program = ts.createProgram(parsed.fileNames, parsed.options);
    const diagnostics = ts.getPreEmitDiagnostics(program);
    const formatted = diagnostics.map((d) => {
      const msg = ts.flattenDiagnosticMessageText(d.messageText, "\n");
      if (d.file && d.start !== undefined) {
        const { line, character } = d.file.getLineAndCharacterOfPosition(d.start);
        return `${relative(REPO_ROOT, d.file.fileName)}:${line + 1}:${character + 1} TS${d.code}: ${msg}`;
      }
      return `TS${d.code}: ${msg}`;
    });
    expect(formatted).toEqual([]);
  }, 30_000);

  it.each(ALL_EXAMPLE_FILES.map((file) => [toPosixRelative(EXAMPLES_DIR, file), file]))(
    "examples/%s uses zero deprecated endpoints, properties, or legacy verdicts",
    (relPath, fullPath) => {
      const sourceText = readFileSync(fullPath, "utf-8");
      expect(findDeprecatedUsages(sourceText, `examples/${relPath}`)).toEqual([]);
      for (const re of LEGACY_VERDICT_PATTERNS) {
        expect(sourceText, `examples/${relPath} matched legacy verdict ${re}`).not.toMatch(re);
      }
    },
  );

  it("canonical README.md code blocks use zero deprecated endpoints or properties", () => {
    const readme = readFileSync(README_PATH, "utf-8");
    const blocks = extractCanonicalReadmeTsBlocks(readme);
    const matchedSections = new Set(blocks.map((b) => b.section));
    for (const section of CANONICAL_README_SECTIONS) {
      expect(
        matchedSections.has(section),
        `canonical README section missing ts block: ${section}`,
      ).toBe(true);
    }

    const violations = blocks.flatMap((block, idx) =>
      findDeprecatedUsages(block.code, `README.md[${block.section}#${idx + 1}]`),
    );
    expect(violations).toEqual([]);
  });

  it("README.md, SKILL.md, and context7.json use zero legacy verdict labels or deprecated fields", () => {
    const docs: Array<[string, string]> = [
      ["README.md", readFileSync(README_PATH, "utf-8")],
      ["skills/lenz-api/SKILL.md", readFileSync(SKILL_PATH, "utf-8")],
      ["context7.json", readFileSync(CONTEXT7_PATH, "utf-8")],
    ];
    for (const [name, content] of docs) {
      for (const re of LEGACY_VERDICT_PATTERNS) {
        expect(content, `${name} matched legacy verdict ${re}`).not.toMatch(re);
      }
      expect(content, `${name} references is_issue`).not.toMatch(/\bis_issue\b/);
      expect(content, `${name} references review_index`).not.toMatch(/\breview_index\b/);
      expect(content, `${name} references max_citations`).not.toMatch(/\bmax_citations\b/);
      expect(content, `${name} references 2026-10-11`).not.toContain("2026-10-11");
    }
  });
});

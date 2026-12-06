/**
 * Multi-language output — answer in the language of the submitted text.
 *
 *   export LENZ_API_KEY=lenz_...
 *   npx tsx examples/core/verify-auto.ts
 *
 * Pass `language: "auto"` on `review`, `extract`, or `check` (as well as legacy
 * `assess` and `verify`) and free-form prose comes back in the language of the
 * submitted text, with the resolved ISO 639-1 code returned on `language`. An
 * explicit code such as `"es"` always wins; omit `language` for English.
 * Legacy `verifyBatch` and `citecheck` do not accept `"auto"`.
 */

import { Lenz } from "lenz-io";

async function main(): Promise<void> {
  const client = new Lenz();

  const checked = await client.checkAndWait({
    statement: "Die Erde ist flach",
    language: "auto",
  });

  const finding = checked.findings[0];
  console.log(`verdict: ${finding?.verdict}`); // 'Inaccurate' (English enum)
  console.log(`language: ${checked.language}`); // 'de'
  console.log(`rationale: ${finding?.rationale}`); // German prose
}

void main();

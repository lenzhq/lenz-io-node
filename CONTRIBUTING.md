# Contributing

Thanks for thinking about contributing to `lenz-io` (Node SDK).

## Reporting issues

[Open an issue](https://github.com/lenzhq/lenz-io-node/issues) and include:

- SDK version (`npm ls lenz-io`)
- Node version (`node --version`)
- Minimal reproducer
- Expected vs. actual behavior
- The `X-Request-ID` from any error message (helps us trace the request)

## Setting up locally

```bash
git clone https://github.com/lenzhq/lenz-io-node
cd lenz-io-node
npm install
npm test
```

## Running tests

```bash
npm test            # all unit tests (no network)
npm run test:watch  # watch mode
npm run test:smoke  # opt-in staging smoke (needs LENZ_E2E_KEY)
```

The unit suite mocks `fetch` via vitest. Smoke tests run against `lenz.io`
(or a staging URL via `LENZ_BASE_URL`). A release publishes only after they
pass: `release.yml` runs them through `smoke.yml`, which fails when
`LENZ_E2E_KEY` is not set. Run them by hand from Actions > Smoke.

## Build

```bash
npm run build       # tsup → dist/index.{js,cjs,d.ts,d.cts}
npm run type        # tsc --noEmit, then the examples (tsconfig.examples.json)
npm run lint        # eslint + prettier
```

## OpenAPI snapshot

This SDK is **hand-written**, not generated. The committed `openapi.json`
is a documentation snapshot — useful for inspecting the typed API
surface, but no code is generated from it. Refresh it after any
server-side schema change:

```bash
LENZ_REPO=/path/to/Lenz npm run regen
git diff openapi.json   # confirm additive
```

**Cross-SDK invariant**: the Node SDK and the Python SDK both keep a
local copy of `openapi.json`. When you refresh one, regen the sibling
SDK in the same commit / PR so the two snapshots stay byte-identical
(both are copies of the same upstream Ninja-emitted spec). Drift
between the two will silently confuse customers comparing typed
shapes across languages.

## Compatibility promise

[SemVer](https://semver.org/). Breaking changes to the public surface
(anything exported from `src/index.ts`) require a major version bump.
The `X-Lenz-API-Version` header (`API_VERSION` in `src/client.ts`) is pinned
per SDK release (`2027-02-01` in v5.x) so every SDK release targets a
well-defined API protocol, and refuses responses carrying a mismatched
`X-Lenz-API-Version` with `LenzApiVersionError`.

## License

MIT. By contributing you agree your contribution will be licensed under
the project's MIT license.

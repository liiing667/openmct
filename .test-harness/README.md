# Condition plugin verification harness

This directory contains a self-contained [Vitest](https://vitest.dev/) harness
used to verify the condition rule runtime and editing lifecycle. It exists
because the full Open MCT test toolchain (Karma + headless Chrome) cannot be
installed in the restricted offline environment in which this fix was produced.

The tests exercise the actual plugin sources under `src/plugins/condition` via
the `@` -> `src` alias in `vitest.config.js`; nothing in `src/` is stubbed.

## Install (offline)

```sh
# store-dir points at a pnpm content-addressable store that already contains
# vitest, vite, eventemitter3, uuid and lodash
pnpm install --offline \
  --store-dir <path-to-pnpm-store>/v11 \
  --config.node-linker=hoisted
```

## Run

```sh
./node_modules/.bin/vitest run
```

## Coverage

- `evaluator.vitest.js` — tri-state (`true` / `false` / `undefined`) semantics
  for `any`, `all`, `not` and `xor`, including the regression where a `not`
  condition with no telemetry used to evaluate to `true` immediately.
- `telemetryCriterion.vitest.js` / `allTelemetryCriterion.vitest.js` —
  unknown vs. stale vs. definite results, LAD requests with no data, and
  timer/subscription teardown.
- `condition.vitest.js` — criterion edit lifecycle, including the regression
  where editing an existing criterion called a non-existent `unsubscribe()`.
- `conditionManager.vitest.js` / `lifecycle.vitest.js` — transactional rule
  updates with snapshot/rollback (a failed apply keeps the last usable rule),
  immediate re-evaluation of edited rules and applied test-data previews,
  staleness criterion editing with failure recovery, and save/reload
  consistency.

The canonical Jasmine specs next to the source (`*Spec.js`) were updated to
assert the same tri-state semantics and should be run with `npm test` once the
standard toolchain is available.

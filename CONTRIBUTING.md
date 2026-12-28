# Contributing

1. `npm install` (also points git at `.githooks/`, so the pre-commit hook runs gitleaks and the sensitive-data scanner).
   Install [gitleaks](https://github.com/gitleaks/gitleaks) 8.x, or set `GITLEAKS_BIN` to its path.
2. Make the change with a test. No test may call the network except a server it starts itself on 127.0.0.1, and no test may run a real model, `claude`, `gemini` or `security`.
3. `npm run verify` runs typecheck, lint, tests with the coverage gates, and the scan.
4. Use conventional commits (`feat:`, `fix:`, `test:`, `docs:`, `chore:`).

**Changing the policy engine:** add the attack to `tests/redteam/` first and watch it fail. `src/policy/` must stay at 95% coverage or more.

**Adding a tool:** add its argument schema to `src/policy/actions.ts`, its decision to `src/policy/engine.ts` (through `decision()`, never a literal verdict), and its confirmation preview to `src/core/session.ts`.

**Adding a runtime dependency:** record why in `docs/DECISIONS.md`. The runtime has one dependency (zod) on purpose.

**Changing the detectors:** change `scripts/scan-sensitive.ts` and `src/router/detectors.ts` together; a test fails if they drift.

**Sample data must stay synthetic.** Private terms for the scanner go in `SCAN_DENYLIST` or a gitignored `.scan-denylist` file.

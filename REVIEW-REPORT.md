# Review Report: aegis-terminal-operator

## Status

| Review | Status |
|---|---|
| Self-review during the build (Claude Code) | Done, below |
| Independent review | Separate Claude session on commit `f20d25d`, 2026-12-27. Findings: 5, all fixed or recorded (see "Independent review findings"). |
| Owner review (Joey Al) | Not yet recorded |
| Gemini review | Not done: the CLI's free sign-in no longer supports this client. Not claimed anywhere |

The README's "How this was built" line is: "Built with Claude Code. Independently reviewed in a separate Claude session. Details in REVIEW-REPORT.md." The owner review is added to it, and to this table, once Joey Al confirms he has read the README on GitHub.

## Phase 5 results (fresh clone, commit `47e9911`)

| Check | Result |
|---|---|
| `npm ci`, `npm audit` | OK, 0 vulnerabilities |
| typecheck (strict), lint | OK |
| tests | 144 passed, 3 skipped (the golden test, which needs the sibling repos), in 15 files; three runs, no failures |
| coverage, all of `src/` | 96.82% statements / 90.79% branches; gates on `src/policy`, `src/router`, `src/core` met |
| `npm run test:redteam` | 23 passed |
| `npm run demo`, and with an empty environment | OK |
| canary, gitleaks (git history), scanner with denylist, greps | CLEAN |

In the working copy, with the sibling repos next to it: 147 passed, including golden parity (12 deals, 10 leads, 3 briefs).

## "Done when", phase by phase (from the blueprint)

| Phase | Criterion | Result |
|---|---|---|
| A | `doctor` reports macOS, CPU, RAM, AVX2, disk, runtime and model | Tested with a fake runner, and run once on the build machine: every hardware line was reported; runtime and model reported missing (nothing downloaded); config reported missing |
| A | `aegis ask "hello"` answers with networking limited to 127.0.0.1, asserted by a test | Asserted against a local stub server that speaks llama-server's API. **Not run against a real model** |
| A | An audit line is written | Tested |
| A | CI is green | Runs on the first push (see below) |
| B | Every red-team fixture is blocked | 14 of 14, plus 9 more cases |
| B | Every write can be undone | Write, new file and trash each undone in tests |
| B | T4 has no code path to "allow" | `verdictFor` enumerated over all inputs; every verdict built through it |
| C | Sensitive fixtures never reach a cloud provider (zero recorded calls) | Tested, including re-routing in the middle of a cloud task |
| C | Every delegation shows its exact command and needs a "y" | Tested with a fake spawn. **Delegates not run live** |
| D | Skill output matches `expected-results.json` exactly | 12/12 deals, 10/10 leads, 3/3 briefs, running the real sibling CLIs; one documented name mapping (`LONG` = `LONG_SHOT`, as in re-deal-intelligence's own golden test) |
| D | `handoff` refuses to write if the scanner finds anything | Tested |
| E | Voice | Not built (skipped by plan) |

## Self-review findings

| ID | Finding | Fix | Status |
|---|---|---|---|
| R-01 | `score-deals` called `rdi` without the `score` subcommand. Found by the golden test. | Added. | Fixed |
| R-02 | Buyer matches were attached to the wrong deals: `rdi score` ranks rows by score, while `match --row N` uses input order. Found by the golden test. | Matches are keyed by the address on the first line of `match` output; with buyers, deals come back in input order. | Fixed |
| R-03 | Confirmation screens and the readline prompt went to stdout, which broke `--format json`. | Both go to stderr. | Fixed |
| R-04 | `aegis memory` listed two memories saved in the same second in the wrong order (`…-2.md` sorts before `….md`). | Sorted by id, not file name. | Fixed |
| R-05 | `doctor` said Aegis starts llama-server when needed before that was built. | Built the launcher (`src/providers/server.ts`) with tests: start on use, 127.0.0.1 only, pid recorded, stopped on exit. | Fixed |
| R-06 | The `captions` skill wrote its output inside the sibling repository. | `--out`, defaulting to `./aegis-captions` in your current folder, jail-checked like any argument. | Fixed |
| R-07 | The process-group cancel test was flaky under load, and the gate script didn't fail on a failed repeat run. | The test polls for the process to exit; the gate now fails on any failed repeat. | Fixed |
| R-08 | The README's demo excerpt was condensed, and the child-environment claim was broader than the test. | The excerpt is copied verbatim from the committed transcript; the claim now says what Aegis passes. | Fixed |
| R-09 | Captions run on the mock provider only, not the local model the design asked for. | Recorded as ADR-007 and in the roadmap. | Accepted |
| R-10 | **Another flaky process test.** The fix-pass gate failed once: 1 test failed in the coverage run in a fresh clone, then passed in both repeat runs and in six more runs (three of them concurrent). The gate didn't print the test's name. The one timing race found: the grandchild-cleanup test waited only for the pid file to exist, not for its contents. An empty file gives `Number('') = 0`, and `process.kill(0, 0)` checks the test's own process group, which is always alive. The wait was also capped at 5 s. | The test waits up to 15 s for a complete, positive pid. `gate.sh` now prints the failing tests' names when the coverage run fails. Because the original failure wasn't named, this is the likely cause, not a proven one. | `tests/unit/tools.test.ts`: "cancel stops the child and its own children" |

## Open items

- The owner review (Joey Al), not yet recorded.
- Live runs: a real llama-server and model, the Gemini API, and the delegates. None was run during the build (ADR-008, ADR-009).
- Before a model is downloaded: record its license in `docs/MODELS.md`.

## Fix pass (2026-12-27)

One pass of fixes before the owner's review, pushed as one push.

- Dependabot: the `actions/checkout` and `actions/setup-node` updates were merged after CI passed on each; the TypeScript 7 group PR was closed, and TypeScript major updates are now ignored in `.github/dependabot.yml` (see `docs/DECISIONS.md`).
- R-10 (above): flaky-test fix. The gate result for the pushed commit is below.
- Gate run three times in a fresh clone at `603f4c2`: canary caught by all three tools, gitleaks on full history clean, scanner with the private denylist 0 findings, 144 passed and 3 skipped (golden; no sibling repos in the clone) in every coverage and repeat run (9 runs), demo green with a normal and an empty environment. This line was added after the gate, in a docs-only commit.

## Independent review findings

From the separate Claude session's review of commit `f20d25d` (2026-12-27).

| ID | Severity | Finding | Fix |
|---|---|---|---|
| CR-01 | High | A later rg glob could re-include `.env` (the last glob wins). | rg file-selection flags denied. SECURITY-AUDIT F-11; red team 15, 15b. |
| CR-02 | High | A received repository's git config could make T0 `git log` / `git diff` run programs (signature checking, filter drivers). | git and gitleaks refused where the local config defines programs; extra `-c` layer for read commands. F-12; red team 16, 17 (real git). |
| CR-03 | Medium | npm confirmations showed the script name, not what runs; a project `.npmrc` could set `script-shell` or `node-options`. | Preview shows pre/main/post bodies; risky `.npmrc` refused. F-13; red team 18, 19. |
| CR-04 | Medium | Secret-file patterns and protected folders were too narrow. | Shared case-insensitive secret list; more protected folders; broad workspace roots rejected. F-14; red team 20; config tests. |
| CR-06 | Low | Loopback fetch reached any local port. | Only the model's port and `policy.json` `loopbackPorts`. F-15; red team 21. |

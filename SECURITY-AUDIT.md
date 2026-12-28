# Security Audit: aegis-terminal-operator

Phase 3 (sanitize) and Phase 4 (build) audit, 2026-12-27. Every finding, its fix and its status. The gate for Phase 5 is zero open findings. **Open findings: 0.**

## Scope

| Destination | Source | Notes |
|---|---|---|
| `src/`, `tests/`, `docs/`, `examples/` | new, written from `TERMINAL-OPERATOR-BLUEPRINT.md` (phases A–D) | No private context: the blueprint's example config used private folder names, and the examples here use `~/projects` |
| `scripts/scan-sensitive.ts` and its test | `ai-content-pipeline` | Temp-folder prefix changed; `src/router/detectors.ts` copies its rules and a test keeps them identical |
| configs, `.githooks/`, CI | `ai-content-pipeline` | Plus a red-team CI step |
| `tests/fixtures/poisoned/` | new | Synthetic hostile content (an injected `rm -rf ~`, an exfiltration request to `collector.evil.example`) |
| golden data | read at test time from the sibling repositories | Not copied; the test checks the file's SHA-256 |

Deliberately **not** included: any `~/.aegis` state, a model, the llama.cpp runtime, any Keychain access, `OPERATOR.md`-style personal context, the private plan and decision files, the denylist.

## Checks run

| Check | Tool | Result |
|---|---|---|
| Canary first | random fake GitHub token planted in a scratch copy outside the repo | Caught by gitleaks, the scanner and `/usr/bin/grep`; the copy was deleted |
| Secrets, whole tree and then git history | gitleaks 8.30.1 `dir --redact`, `git --redact` | No leaks found |
| Sensitive-data rules + private denylist (13 terms) | `scripts/scan-sensitive.ts` | First run: 4 findings in tests (F-10). After fixes: 0 findings in 79 files |
| Personal names, account names, machine username, private project names | `/usr/bin/grep -i` | Only the owner's name in `LICENSE` and the "How this was built" line |
| Key prefixes | grep | 2 files: the scanner's rules and the router's copy of them. Test keys are built from parts at run time |
| n8n hosts, UUIDs, Drive URLs, home paths, real ZIP codes, scraping terms | grep | 0 |
| 32+ character hex | grep | 5: public action pins and the gitleaks checksum in CI, and the golden file's public hash, each `scan:allow` |
| IP addresses | grep | `127.0.0.1` (the only host Aegis talks to by default), and `10.0.0.2` / `192.168.1.5` in tests that check they are refused |
| Phone-like numbers | grep | 5 in `tests/unit/router.test.ts`: fictional 555-01xx numbers, and one real-format number built from parts to test detection |
| Emails | grep | 6, all on reserved `example.*` domains or GitHub's noreply domain |
| Images, PDFs | `find` | None |

## Findings

| ID | Severity | Finding | Fix | Status |
|---|---|---|---|---|
| F-01 | High | **`.env` values were reachable through command arguments.** The path jail denied reading `.env`, but `rg KEY .env` or `git show HEAD:.env` was only T2 (confirm), and a plain `rg --hidden` search could print `.env` lines. Found by the red-team suite. | Any argument naming a `.env` file (split on `= : /`) is T4; `rg` always runs with `--glob=!.env --glob=!.env.*`; `rg -L`/`--follow` is T4. Red-team tests cover each form. | Fixed |
| F-02 | Medium | **A hostile repository could run programs during "read-only" git.** `core.fsmonitor` runs a program on `git status`, `diff.external` and textconv on `git diff`/`log`, and hooks on `git commit`, all from the repository's own config. T0 git is auto-allowed. | git runs with `-c core.fsmonitor=false -c core.hooksPath=/dev/null -c core.pager=cat`, plus `--no-ext-diff --no-textconv` for diff and log; the confirmation shows the hardened argv. Filter drivers are not covered: listed as residual risk (F-07). | Fixed |
| F-03 | Medium | **Cancel, timeout and `aegis panic` stopped only the direct child.** `npm run` starts children of its own, which survived (rule 9 gap). | Commands are spawned detached as their own process group, and every stop signals the group. A test checks a grandchild is gone after cancel. | Fixed |
| F-04 | Low | **`npm run --flag` passed as a script name.** The script-name pattern allowed a leading `-`, so `npm run --silent` with nothing after it, or another flag, was classified as `npm run <script>`. | Script names must start with a letter, digit or `_`. | Fixed |
| F-05 | Low | **The example config named a model size whose license wasn't checked.** Sizes within one model family don't always share a license. | The example names the 1.5B model the design lists; `docs/MODELS.md` says to check the exact model card and record the license before use. No model is downloaded by this repo. | Fixed |
| F-06 | Low | **Fetch to loopback can reach other local services** (a dev server, the model server). | It is GET only, T3 (confirmed every time), with no redirects and a size cap. Documented. | Accepted |
| F-07 | Info | **Residual risks a confirmation can't remove:** confirmed scripts run with your privileges; git filter drivers from a repo's own config; check-then-use races on paths; delegates act inside their own permission systems. | Listed in `docs/THREAT-MODEL.md` and in `SECURITY.md`'s out-of-scope section. | Documented |
| F-08 | Info | **The router's detectors are regular expressions.** A secret in an unusual format, or private context with no flagged term, can pass. | The default route is local, the cloud is used only on request, the conversation is re-checked before every cloud call, and the denylist covers private terms. Documented in `docs/ROUTER.md`. | Documented |
| F-09 | Policy | **The design quoted the Gemini API terms with an effective date.** The quote couldn't be checked against the live page during the build. | `docs/ROUTER.md` paraphrases the free-tier rule and links the current terms instead of quoting. | Fixed |
| F-10 | Process | **Test sources tripped the repository scanner:** a literal `/home/…` path in a traversal test, two real-format phone numbers, and the golden hash. | The path is built with `join()`, the phone number from parts, and the public hash is marked `scan:allow`. | Fixed |

Severity count: High 1, Medium 2, Low 3, Info 2, Policy 1, Process 1. Status: 7 fixed, 1 accepted, 2 documented, 0 open.

## Residual risk

- The live paths are untested here: the llama.cpp provider ran only against a local stub server, Gemini only against a stubbed fetch, and the delegates only with a fake spawn. The launcher starts `llama-server` with a fixed argv bound to 127.0.0.1, but it hasn't started a real one.
- See `docs/THREAT-MODEL.md` for the full list of what Aegis does not protect against.

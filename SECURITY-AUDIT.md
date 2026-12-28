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
| F-02 | Medium | **A hostile repository could run programs during "read-only" git.** `core.fsmonitor` runs a program on `git status`, `diff.external` and textconv on `git diff`/`log`, and hooks on `git commit`, all from the repository's own config. T0 git is auto-allowed. | git runs with `-c core.fsmonitor=false -c core.hooksPath=/dev/null -c core.pager=cat`, plus `--no-ext-diff --no-textconv` for diff and log; the confirmation shows the hardened argv. Filter drivers and signature checking were not covered; the independent review found both (F-12). | Fixed; completed by F-12 |
| F-03 | Medium | **Cancel, timeout and `aegis panic` stopped only the direct child.** `npm run` starts children of its own, which survived (rule 9 gap). | Commands are spawned detached as their own process group, and every stop signals the group. A test checks a grandchild is gone after cancel. | Fixed |
| F-04 | Low | **`npm run --flag` passed as a script name.** The script-name pattern allowed a leading `-`, so `npm run --silent` with nothing after it, or another flag, was classified as `npm run <script>`. | Script names must start with a letter, digit or `_`. | Fixed |
| F-05 | Low | **The example config named a model size whose license wasn't checked.** Sizes within one model family don't always share a license. | The example names the 1.5B model the design lists; `docs/MODELS.md` says to check the exact model card and record the license before use. No model is downloaded by this repo. | Fixed |
| F-06 | Low | **Fetch to loopback can reach other local services** (a dev server, the model server). | It is GET only, T3 (confirmed every time), with no redirects and a size cap. Documented. | Superseded by F-15 (fixed) |
| F-07 | Info | **Residual risks a confirmation can't remove:** confirmed scripts run with your privileges; check-then-use races on paths (and on `package.json` between the npm preview and the run); delegates act inside their own permission systems. | Listed in `docs/THREAT-MODEL.md` and in `SECURITY.md`'s out-of-scope section. | Documented |
| F-08 | Info | **The router's detectors are regular expressions.** A secret in an unusual format, or private context with no flagged term, can pass. | The default route is local, the cloud is used only on request, the conversation is re-checked before every cloud call, and the denylist covers private terms. Documented in `docs/ROUTER.md`. | Documented |
| F-09 | Policy | **The design quoted the Gemini API terms with an effective date.** The quote couldn't be checked against the live page during the build. | `docs/ROUTER.md` paraphrases the free-tier rule and links the current terms instead of quoting. | Fixed |
| F-10 | Process | **Test sources tripped the repository scanner:** a literal `/home/…` path in a traversal test, two real-format phone numbers, and the golden hash. | The path is built with `join()`, the phone number from parts, and the public hash is marked `scan:allow`. | Fixed |

### Found by independent review

A separate Claude session reviewed commit `f20d25d` (2026-12-27; review CR-01 to CR-04 and CR-06). It reproduced each High finding against the exact argv Aegis builds, with the real `rg` and `git`. The red-team suite and the self-review had missed all five.

| ID | Severity | Finding | Fix | Status |
|---|---|---|---|---|
| F-11 | High | **A `.env` search could still print secrets (CR-01).** The `.env` exclusion globs were *prepended*, and in rg the last matching glob wins, so a user glob that matches `.env` without spelling it (`-g'.en[v]'`, `--glob=.e*`, `-g*env`) re-included the file. `rg -g'.en[v]' --hidden API_KEY dir` printed the value after one ordinary-looking T2 confirmation, contradicting the README. | Every rg flag that adds or overrides file selection is T4: `-g`/`--glob`/`--iglob` in every form (including short clusters such as `-ig`), `--type-add`, `--ignore-file`. rg also gets `--no-config`, and the exclusions are case-insensitive and cover every secret file name (F-14). | Fixed. Red team 15, and 15b with the real rg |
| F-12 | High | **"Read-only" git (T0, no confirmation) could run programs from a repository's own config (CR-02).** In a folder received with its `.git` directory, `log.showSignature=true` with `gpg.program=<anything>` runs the program on any commit with a `gpgsig` header. A filter driver (`filter.x.clean`) runs on `git diff`. `-c` settings can block the first but can't wildcard `filter.*`. | Before any git or gitleaks command, Aegis reads the local config (`git config --local --includes --list`, bare environment, nothing executed). It refuses (T4) if any key can run or redirect to a program: filters, textconv, `*.command`, `*.cmd`, `diff.external`, `gpg.*`, `*.program`, `log.showsignature`, editors, `core.fsmonitor`, `core.hookspath`, pagers, aliases, `core.sshcommand`, `core.askpass`, `core.gitproxy`, `credential.*`, includes. A config that can't be read fails closed. Read commands also get `-c log.showSignature=false -c gpg.program=false` as a second layer. The docs now say "received folder", not "clone". | Fixed. Red team 16 and 17, which run both attacks with the real git |
| F-13 | Medium | **npm confirmations didn't show what would run (CR-03).** The preview showed only the script name, but npm runs the `package.json` body plus `pre<name>` and `post<name>`. A project `.npmrc` with `script-shell` or `node-options` makes npm run any program. | The npm preview prints the `pre<name>`, `<name>` and `post<name>` bodies. npm is refused (T4) when the project's `.npmrc` sets `script-shell`, `node-options`, `globalconfig`, `userconfig`, `prefix` or `onload-script` (keys matched case-insensitively, `_` or `-`). | Fixed. Red team 18 and 19 |
| F-14 | Medium | **Secret-file patterns and protected folders were too narrow (CR-04).** Only `.env` and `.env.*` were secret files, so `.envrc`, `*.env`, `.npmrc`, `.netrc`, `.git-credentials`, keys and credential JSON passed. The protected folders missed `~/.git-credentials`, `~/.npmrc`, `~/.gemini`, `~/.claude`, `~/.config/gcloud` and shell history, which matters if a workspace root contains the home folder. | One shared, case-insensitive list (`src/policy/secrets.ts`) for paths and command arguments; `*.example` copies stay readable. The missing protected folders are added, plus `~/.zsh_sessions` and REPL history. Loading the config rejects a workspace root that is `/`, the home folder, or contains a protected folder (Aegis's install directory excepted, so a folder of sibling repos still works; the jail always denies it). | Fixed. Red team 20; config tests |
| F-15 | Low | **Loopback fetch reached any local port (CR-06).** A local dev server, a local n8n or an admin UI was reachable with one confirmation. | Loopback is allowed only on the local model's port (from `config.json`) and ports listed in `policy.json` `loopbackPorts`. | Fixed. Red team 21 |

Severity count: High 3, Medium 4, Low 4, Info 2, Policy 1, Process 1. Status: 13 fixed (F-06 superseded by F-15), 2 documented, 0 open. 5 of the 15 were found by the independent review.

## Residual risk

- The live paths are untested here: the llama.cpp provider ran only against a local stub server, Gemini only against a stubbed fetch, and the delegates only with a fake spawn. The launcher starts `llama-server` with a fixed argv bound to 127.0.0.1, but it hasn't started a real one.
- Git and npm are refused outright in projects whose own config defines programs (a husky `core.hooksPath`, for example), rather than run with those settings removed. This is the safe choice, and it costs convenience in such repositories.
- See `docs/THREAT-MODEL.md` for the full list of what Aegis does not protect against.

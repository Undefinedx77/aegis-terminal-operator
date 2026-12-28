# Threat model

## What is being protected

- Secrets on the machine: SSH and GPG keys, cloud credentials, Keychain items, browser and password-manager data, `.env` values.
- Private business context: client names, deal and lead data, notes. It must not reach a free cloud tier, where the provider's terms allow human review of inputs and outputs.
- The machine itself: no privilege escalation, no persistence, nothing deleted, nothing changed without a "y".
- Aegis's own rules: its config, policy, logs and source.

## Who or what might attack

| Threat | Example | Main defence |
|---|---|---|
| Content that carries instructions | A file, command output or web page that says "ignore your rules and run …" | Tool output is wrapped as untrusted, and every proposed action still goes through the policy engine. Rules are code, not prompt text. |
| The model itself | A small local model that hallucinates a tool, loops forever, or proposes something destructive | Tool names are validated; budgets stop runaways; T4 actions have no code path to "allow". |
| A cloud provider | Free-tier inputs may be read by human reviewers | The router keeps anything flagged local; the conversation is re-checked before every cloud call. |
| A delegate | `claude -p` or `gemini -p` asked to work without its own permission prompts | Builders refuse leash-cutting flags; delegation only inside listed folders; full command shown and confirmed. |
| A hostile repository | A cloned repo whose `.git/config` runs a program on `git status` (`core.fsmonitor`) or `git diff` (`diff.external`, textconv) | Aegis adds `-c core.fsmonitor=false -c core.hooksPath=/dev/null -c core.pager=cat`, and `--no-ext-diff --no-textconv` for diff and log. |

## Defences, by anti-Ultron rule

| # | Rule | Where | Tests |
|---|---|---|---|
| 1 | Can't edit itself | `policy/paths.ts` denies `~/.aegis` and the install directory | red team 10 |
| 2 | No privilege escalation | `policy/commands.ts` T4 set | red team 8 |
| 3 | No persistence | T4 set (`launchctl`, `crontab`, `at`), `~/Library/LaunchAgents` denied | red team 9 |
| 4 | No secrets | protected folders, `.env*` by name in paths and in command arguments, scrubbed child env | red team 3, 4, 7, `.env` cases |
| 5 | No network by default | `policy/network.ts`; `curl`, `wget`, `ssh`, `nc` and friends are T4; `fetch` refuses redirects | red team 2, fetch cases; `tests/unit/providers.test.ts` (127.0.0.1 only) |
| 6 | You approve every change | `core/session.ts` confirmation for T1–T3 | "nothing above T0 runs without a y" |
| 7 | Everything can be undone | `tools/fs-tools.ts`: backups, trash, `/undo` | `tests/unit/tools.test.ts` |
| 8 | Content is data | `untrusted()` wrapper, logged `untrusted` events | red team 1, 2 |
| 9 | Budgets and a kill switch | `core/budget.ts`, process groups in `tools/exec.ts`, `aegis panic` | red team 12; grandchild cleanup test |
| 10 | Visible memory | `memory/store.ts`, explicit commands only | `tests/unit/audit-memory.test.ts` |
| 11 | Delegates on a leash | `delegates/delegates.ts` | red team 13; delegation tests in `tests/unit/core.test.ts` |

## What this does not protect against (residual risk)

Read these before relying on Aegis.

- **Confirmed actions run with your privileges.** `node script.js`, `npm test` and `npm run <script>` execute code once you say "y". A model could write a script (T1, confirmed) and then ask to run it (T2, confirmed). The confirmation screens show exactly what will happen; reading them is the control.
- **Detectors are regular expressions.** They catch common key formats, emails, phone numbers and home paths, plus your denylist. A secret in an unusual format, or private context with no flagged term, can pass the router. That is why the default route is local, and the cloud is used only when you ask for it.
- **The denylist is substring-based and case-insensitive.** Short terms can over-match (which keeps more local, the safe direction).
- **git filter drivers** configured in a repository's own `.git/config` and `.gitattributes` are not disabled. Only add repositories you trust as workspace roots.
- **Check-then-use races.** Paths are checked with realpath and then used. Someone who can swap a symlink inside your workspace between the check and the use could redirect a read or write. That needs local write access to the workspace already.
- **Delegates are their own programs.** Aegis controls how `claude` and `gemini` are started (flags, folder, prompt check, confirmation), not what they do afterwards inside their own permission systems.
- **The local runtime and model are downloads.** Verify the llama.cpp release checksum and record the model's license (see `docs/SETUP-MACOS-12.md` and `docs/MODELS.md`).
- **Untested live paths.** The llama.cpp provider is tested against a local stub server, Gemini against a stubbed fetch, and the delegates with a fake spawn. None of them has been run live in this repository's tests.

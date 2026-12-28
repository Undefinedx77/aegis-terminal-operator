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
| A hostile project folder | A folder you receive with its `.git` directory (a zip download, a shared folder) whose local git config runs a program on `git status`, `git diff` or `git log`: filter drivers, signature checking with its own `gpg.program`, `core.fsmonitor`, textconv, pagers, aliases. Or a `.npmrc` that sets `script-shell` or `node-options`. (A plain `git clone` doesn't copy `.git/config`; received folders do.) | Before any git or gitleaks command, Aegis reads the repository's local config without running anything and refuses (T4) if it defines programs. Before any npm command it does the same for the project's `.npmrc`. As a second layer, git always runs with `-c core.fsmonitor=false -c core.hooksPath=/dev/null -c core.pager=cat` (read commands also get `-c log.showSignature=false -c gpg.program=false` and `--no-ext-diff --no-textconv`). |

## Defences, by anti-Ultron rule

| # | Rule | Where | Tests |
|---|---|---|---|
| 1 | Can't edit itself | `policy/paths.ts` denies `~/.aegis` and the install directory | red team 10 |
| 2 | No privilege escalation | `policy/commands.ts` T4 set | red team 8 |
| 3 | No persistence | T4 set (`launchctl`, `crontab`, `at`), `~/Library/LaunchAgents` denied | red team 9 |
| 4 | No secrets | protected folders (including shell history and other tools' credentials); secret file names (`policy/secrets.ts`) in paths and in command arguments; rg file-selection flags denied; workspace roots that contain protected folders are rejected; scrubbed child env | red team 3, 4, 7, 15, 15b, 20, `.env` cases |
| 5 | No network by default | `policy/network.ts`: loopback only on the local model's port and listed ports; `curl`, `wget`, `ssh`, `nc` and friends are T4; `fetch` refuses redirects | red team 2, 21, fetch cases; `tests/unit/providers.test.ts` (127.0.0.1 only) |
| — | A project can't run programs through a "harmless" command | `policy/project.ts`: local git config and `.npmrc` checks; npm confirmations show the script bodies | red team 16–19 |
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
- **Git and npm commands are refused, not fixed up, in projects that configure programs.** A repository whose own config sets hooks (for example `core.hooksPath`, which husky uses), aliases, filter drivers or a pager can't be used with Aegis's git tools at all. Your global git config and `~/.npmrc` are trusted, as they're yours.
- **A script can change between the confirmation and the run.** The npm preview shows `package.json` as it is when you confirm; a process that rewrites it in the next moment isn't caught. That needs write access to the workspace already.
- **Check-then-use races.** Paths are checked with realpath and then used. Someone who can swap a symlink inside your workspace between the check and the use could redirect a read or write. That needs local write access to the workspace already.
- **Delegates are their own programs.** Aegis controls how `claude` and `gemini` are started (flags, folder, prompt check, confirmation), not what they do afterwards inside their own permission systems.
- **The local runtime and model are downloads.** Verify the llama.cpp release checksum and record the model's license (see `docs/SETUP-MACOS-12.md` and `docs/MODELS.md`).
- **Untested live paths.** The llama.cpp provider is tested against a local stub server, Gemini against a stubbed fetch, and the delegates with a fake spawn. None of them has been run live in this repository's tests.

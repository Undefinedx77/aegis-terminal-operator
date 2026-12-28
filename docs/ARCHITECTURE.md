# Architecture

One rule ties Aegis together: **the model only proposes an action; code decides whether it runs.** No prompt, file or web page can talk the policy engine out of a decision.

```
you ── aegis CLI (REPL · ask · run · brief · handoff · doctor · log · memory · panic · demo)
          │ request
          ▼
   router/route.ts ── rules only, no model: detectors + publicPaths + denylist ──► local | cloud
          │
          ▼
   core/session.ts ── provider.chat() ─► one JSON action ─► core/planner.ts (zod) ─┐
          ▲                                                                       │
          │ result, wrapped <untrusted>                                           ▼
   tools/*  ◄── confirmed by you (diff · argv · full delegate command) ◄── policy/engine.ts
                                                                        tier · path jail ·
                                                                        command allowlist ·
                                                                        network allowlist
          │
          ▼
   audit/log.ts ── JSONL, redacted, 0600, one file per day
```

## The loop (`src/core/session.ts`)

1. **Route.** `route()` runs the detectors (the same rules as `scripts/scan-sensitive.ts`; a test keeps them identical), checks attached files against `publicPaths`, and checks the denylist. Anything flagged stays local. `--cloud` is honored only when nothing is flagged and a cloud provider is turned on.
2. **Plan.** The provider is asked for exactly one JSON object, an answer or a tool call. llama-server gets the JSON Schema as `response_format`, and zod validates the reply. An invalid reply is retried once, then the text is returned as a plain answer.
3. **Decide.** `decide(tool, args, ctx)` returns `allow`, `confirm` or `deny` with a tier and a reason. Every verdict is built by one function, and "allow" can only come out of `verdictFor()`, which a test enumerates completely: T3 and T4 never allow.
4. **Confirm.** Writes show a line diff; commands show the exact argv that will be spawned (after hardening); delegations show the full command line and folder. Nothing above T0 runs without a "y". Confirmation screens go to stderr, so `--format json` output stays clean.
5. **Run.** Tools run, and their output goes back to the model wrapped as `<untrusted source=…>`. On the cloud route, the whole conversation is re-classified before every call, so a private file read halfway through a task moves the rest of it to the local model.
6. **Budget.** Steps, wall time, an approximate token count and delegations are capped per task. Ctrl-C aborts the task and its child process groups; `aegis panic` signals every process group Aegis recorded.
7. **Audit.** Route, action, decision, confirmation, result, delegation, budget and error events are appended to `~/.aegis/logs/audit-YYYY-MM-DD.jsonl`, redacted by the same detectors and the denylist, capped at 500 characters each.

## Modules

| Folder | What it holds |
|---|---|
| `src/cli/` | `index.ts` (commands, REPL, Ctrl-C, confirmation prompt), `doctor.ts`, `demo.ts`, `render.ts` |
| `src/core/` | `session.ts` (the loop and slash commands), `planner.ts`, `budget.ts`, `children.ts` (pid registry for panic) |
| `src/router/` | `detectors.ts` (scanner rules, phone check, denylist, redaction), `route.ts` |
| `src/policy/` | `engine.ts`, `tiers.ts`, `paths.ts` (realpath jail), `commands.ts` (allowlist and run-time hardening), `secrets.ts` (secret file names, shared by the jail and the command checks), `project.ts` (what a project's own git config and `.npmrc` could run; npm script previews), `network.ts`, `actions.ts` (tool argument schemas) |
| `src/tools/` | `fs-tools.ts` (read, list, search, write with backup, trash, undo), `exec.ts` (spawn without a shell, scrubbed env, process groups), `fetch.ts`, `diff.ts` |
| `src/providers/` | `provider.ts` (interface, SSE), `llamacpp.ts`, `gemini.ts`, `mock.ts`, `server.ts` (start and stop llama-server) |
| `src/delegates/` | `delegates.ts`: the only code that builds `claude -p` and `gemini -p` command lines |
| `src/skills/` | `registry.ts` (the business skills), `normalize.ts` (CLI output to the golden-file shape) |
| `src/audit/`, `src/memory/`, `src/config/` | audit log, explicit memory, config schema and loader, Keychain reference |

The blueprint sketched one file per tool and per delegate. They were folded into the files above because each one was small, and keeping them together makes the security boundary easier to read in one sitting. See `docs/DECISIONS.md`.

## Where state lives

Everything mutable is under `~/.aegis/` (or `AEGIS_HOME`): `config/` (config.json, policy.json, denylist.txt; folder 0700, files 0600), `logs/`, `backups/`, `trash/`, `memory/`, `run/children.json`, `bin/` (llama-server) and `models/`. The path jail denies all of it, and Aegis's own install directory, to every tool at every tier.

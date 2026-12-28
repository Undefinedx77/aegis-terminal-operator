# Decisions

Short records of choices that a reviewer might question.

## ADR-001: One runtime dependency (zod)

A terminal agent's attack surface includes its packages. The runtime uses Node built-ins (`fetch`, `child_process`, `readline/promises`, `util.parseArgs`, `util.styleText`, `crypto`) plus `zod` for config, tool arguments and model actions. Dev only: TypeScript, Vitest with coverage, ESLint with typescript-eslint, tsx. Any new runtime package needs a record here.

## ADR-002: One JSON action per turn, not native tool calling

Small local models are unreliable at function calling. The planner asks for exactly one object, `{"type":"answer"}` or `{"type":"tool"}`, gives llama-server the JSON Schema, validates with zod, retries once, then falls back to a plain answer. Unknown tool names are rejected and logged.

## ADR-003: Verdicts come from one enumerable function

`verdictFor(tier, sessionAllowed)` is the only source of "allow", and its whole input space (5 tiers × 2) is checked by a test. The engine can deny anything, but it cannot invent a new way to allow.

## ADR-004: Harden what runs, not just what is checked

Checking argv is not enough when the program reads its own config. git and rg get extra arguments at spawn time (see `docs/POLICY.md`), and the confirmation screen shows the hardened argv, so what you approve is what runs.

## ADR-005: Process groups for every command

`npm run` starts children of its own. Each command is spawned detached, as its own process group, and cancel, timeout and `aegis panic` signal the group. A test checks that a grandchild process is gone after cancel.

## ADR-006: Skills call the other repos' CLIs

Skills run `npm run --silent <cli> -- …` in the sibling repository's folder as T2 commands, so they pass the same policy, confirmation and audit log, and Aegis never imports another repo's code. The golden test runs the real CLIs when the sibling repos are checked out next to this one, and is skipped otherwise (as in CI).

Two mappings are made in `src/skills/normalize.ts`: `rdi score` ranks deals by score, while `rdi match --row N` and the golden file use input order, so buyer matches are keyed by address and deals are returned in input order when buyers are given. And, as in re-deal-intelligence's own golden test, the golden file's `LONG` is that CLI's `LONG_SHOT`.

## ADR-007: Captions use the mock provider only (deviation from the design)

The design said captions should run on the local model by default. ai-content-pipeline has no local-model provider yet, and its cloud providers read keys from the environment, which Aegis's scrubbed child environment never passes on. So the `captions` skill runs that repo with `--provider mock`. Adding a llama.cpp provider to ai-content-pipeline is the way to close this.

## ADR-008: Nothing was downloaded during the build

The llama.cpp runtime and a model would land in `~/.aegis`, outside the build's allowed folders, and need the owner's go-ahead. The launcher (`src/providers/server.ts`) and the provider are tested with fakes and a local stub server. `aegis doctor` reports the runtime and model as missing until they are installed.

## ADR-009: Delegates are never executed by the tests

The tests check the exact command lines the builders produce and the confirmation flow, with a fake spawn. No test runs `claude` or `gemini`.

## ADR-010: Confirmation screens on stderr

Prompts and confirmation screens go to stderr and results to stdout, so `aegis run … --format json | jq` works even when a step needs a "y".

## ADR-011: Fewer, larger files than the blueprint sketched

The blueprint listed one file per tool and per delegate. They were folded into `tools/fs-tools.ts`, `tools/exec.ts`, `delegates/delegates.ts` and `skills/registry.ts`, so the security boundary reads in one sitting. Tests are one file per area, not per module.

## ADR-012: Voice (phase E) is not built

Push-to-talk needs an audio-capture tool, whisper.cpp and a model, all downloads that depend on the hardware. `aegis voice` says it is not built, and the config schema only accepts `voice.enabled: false`.

## ADR-013: TypeScript major updates wait for typescript-eslint

Dependabot ignores TypeScript major versions (`.github/dependabot.yml`): the TypeScript 7 update failed `npm ci` because typescript-eslint 8.77 doesn't support it yet, so a major moves only by hand, once the linter does.

## ADR-014: @types/node follows the lowest supported Node

Dependabot ignores major `@types/node` updates, so the types match Node 22 (the `engines` floor) and code can't use APIs that Node 22 lacks.

## ADR-015: Refuse git and npm in projects whose own config runs programs

A project folder can make git or npm run programs through files Aegis doesn't control: local git config (filter drivers, signature checks, pagers, aliases) and `.npmrc` (`script-shell`, `node-options`). `-c` overrides can't cover every key (`filter.*` has no wildcard), so Aegis reads those files first, without running anything, and refuses the command (T4) if they define programs. The cost: repositories that set their own hooks or aliases can't be used with Aegis's git tools. Found by the independent review (CR-02, CR-03; SECURITY-AUDIT F-12, F-13).

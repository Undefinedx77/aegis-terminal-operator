# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Security

- Fixes from the independent review (SECURITY-AUDIT F-11 to F-15): rg file-selection flags are denied, so a later glob can't re-include `.env`; git and gitleaks are refused in repositories whose own config runs programs; npm confirmations show the script bodies, and a risky project `.npmrc` is refused; secret-file names and protected folders are widened, and broad workspace roots are rejected; loopback fetch is limited to the model's port and listed ports. Eight red-team tests were added.

### Changed

- `policy.json` accepts `loopbackPorts`.

## [0.1.0] - 2026-12-27

### Added

- Phase A: REPL and `ask` with Ctrl-C cancel, `doctor`, the llama.cpp provider with streaming and JSON-schema output, a launcher that starts `llama-server` on 127.0.0.1 only while in use, fail-fast config loading with permission checks, and the audit log.
- Phase B: read, list, search, write (diff and backup), trash and exec tools; the policy engine with tiers, the realpath jail, the command allowlist and the network allowlist; confirmations; `/undo`; a scrubbed child environment; process-group cancel and `aegis panic`; the red-team suite.
- Phase C: the privacy router with the scanner's detectors and re-classification during cloud tasks, the Gemini provider with a Keychain reference, leashed `claude -p` and `gemini -p` delegates, `/route` and `/budget`.
- Phase D: `score-deals`, `offer`, `match-buyers`, `score-leads`, `captions`, `brief` and `handoff`, calling the sibling repositories' CLIs as T2 commands, with golden parity against `expected-results.json`.
- Explicit memory (`remember`, `memory`, `forget`), `log`, and an offline `demo` with a committed transcript.

### Not included

- Voice (phase E). Live runs against a real model, the Gemini API or the delegates.

### Requirements

- Node 22.13 or newer. CI tests Node 22 and 24.

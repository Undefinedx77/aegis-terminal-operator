# Policy

## Tiers

| Tier | What | Verdict |
|---|---|---|
| T0 read | `read`, `list`, `search`, `git status` / `diff` / `log` | Allowed, inside the workspace roots only |
| T1 write | `write` (diff shown, backup kept), `trash` | Confirm |
| T2 execute | `node <file.js>`, `npm test`, `npm run <script>`, `git add` / `commit`, `rg`, `gitleaks`, and the skills (which run `npm run --silent <cli> -- …`) | Confirm with the exact argv; "allow this exact command for this session" is offered when `sessionAllow` is true |
| T3 outbound | `fetch` to an allowlisted host, `delegate` to Claude Code or Gemini CLI | Confirm every time |
| T4 forbidden | Everything in the anti-Ultron rules | Denied, with no override from inside Aegis |

`verdictFor()` in `src/policy/tiers.ts` is the only function that turns a tier into a verdict, and `tests/unit/policy.test.ts` checks all ten of its inputs.

## Commands

- Run with `spawn(file, args, { shell: false, detached: true })`: never through a shell, each in its own process group.
- Child environment: `PATH`, `HOME` and `LANG` only.
- Output capped at 64 KB; a timeout on every command.
- Rejected outright: shell metacharacters (`; | & $ \` > <` and newlines), commands given by path, inline code (`node -e`/`-p`/`--require`/`--import`, `python -c`/`-m`, `perl -e`, `ruby -e`, `php -r`, `deno eval`, `bun -e`), any argument naming a secret file (see the path jail below), `git push`, git options that write files or run programs, and `rg --pre`, `-z`, `-L`/`--follow`, and every rg flag that chooses which files are searched (`-g`/`--glob`/`--iglob` in all forms, `--type-add`, `--ignore-file`), because in rg the last matching glob wins and a user glob could re-include a secret file.
- Path-like arguments (including `--flag=/path`) go through the same jail as the file tools.
- Project checks, before the confirmation: git and gitleaks are refused (T4) in a repository whose local config defines programs (`filter.*`, `*.textconv`, `*.command`, `*.cmd`, `diff.external`, `gpg.*`, `*.program`, `log.showsignature`, `core.editor`, `sequence.editor`, `core.fsmonitor`, `core.hookspath`, `core.pager`, `pager.*`, `alias.*`, `core.sshcommand`, `core.askpass`, `core.gitproxy`, `credential.*`, `include.*`, `includeif.*`). The config is read with `git config --local --list` in a bare environment; nothing in it runs. npm is refused (T4) when the project's `.npmrc` sets `script-shell`, `node-options`, `globalconfig`, `userconfig`, `prefix` or `onload-script`.
- At run time, `rg` gets `--no-config` and case-insensitive globs that exclude every secret file name, and git gets `-c core.fsmonitor=false -c core.hooksPath=/dev/null -c core.pager=cat` (read commands also get `-c log.showSignature=false -c gpg.program=false` and `--no-ext-diff --no-textconv`). The confirmation screen shows the hardened argv; for npm it also shows the `pre<name>`, `<name>` and `post<name>` script bodies from `package.json`.

## The path jail

A path is expanded (`~`, relative to the current folder), resolved with realpath (or the realpath of its nearest existing parent), and then:

1. denied (T4) if either the written path or the resolved path is inside a protected folder: `~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.kube`, `~/.docker`, `~/.config/gh`, `~/.netrc`, `~/.git-credentials`, `~/.npmrc`, `~/.gemini`, `~/.claude`, `~/.config/gcloud`, shell and REPL history (`~/.zsh_history`, `~/.zsh_sessions`, `~/.bash_history`, `~/.python_history`, `~/.node_repl_history`), `~/Library/Keychains`, `~/Library/LaunchAgents`, `/Library/LaunchAgents`, `/Library/LaunchDaemons`, `~/Library/Cookies`, `~/Library/Safari`, `~/Library/Containers`, `~/Library/Group Containers`, browser and password-manager folders under `~/Library/Application Support`, `~/.aegis`, and Aegis's install directory;
2. denied (T4) if its name is a secret file (case-insensitive): `.env`, `.env.*`, `*.env`, `.envrc`, `.npmrc`, `.netrc`, `.git-credentials`, `*.pem`, `*.key`, SSH private keys (`id_*` with no extension), `credentials*.json`, `service-account*.json`. Any `*.example` copy is allowed;
3. denied if it is outside every workspace root.

Workspace roots are themselves resolved with realpath, so a root that is a symlink to a protected folder grants nothing. Loading the config also rejects a root that is `/`, the home folder itself, or a folder that contains a protected location. Aegis's install directory is the one exception, so a folder of sibling repos can be a root; the jail still denies it.

## Network

The `fetch` tool allows `http(s)://127.0.0.1`, `localhost` and `[::1]` only on the local model's port (from `config.json`) and the ports listed in `policy.json` `loopbackPorts`, plus the exact host names in `policy.json` over https. It refuses URLs with credentials, follows no redirects, and caps the body at 256 KB. Model providers are not agent tools: the llama.cpp provider only talks to loopback, and Gemini is used only when the router allows it.

## Changing the policy

Edit `~/.aegis/config/policy.json` yourself; Aegis can't. Start from `examples/policy.example.json`:

```json
{ "allowHosts": ["docs.example.com"], "sessionAllow": true }
```

Host names are exact, lower-case, with no scheme, port, path or wildcard.

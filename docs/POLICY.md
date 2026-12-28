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
- Rejected outright: shell metacharacters (`; | & $ \` > <` and newlines), commands given by path, inline code (`node -e`/`-p`/`--require`/`--import`, `python -c`/`-m`, `perl -e`, `ruby -e`, `php -r`, `deno eval`, `bun -e`), any argument naming a `.env` file, `git push`, git options that write files or run programs, and `rg --pre`, `-z`, `-L`/`--follow`.
- Path-like arguments (including `--flag=/path`) go through the same jail as the file tools.
- At run time, `rg` gets `--glob=!.env --glob=!.env.*`, and git gets `-c core.fsmonitor=false -c core.hooksPath=/dev/null -c core.pager=cat` (plus `--no-ext-diff --no-textconv` for diff and log). The confirmation screen shows the hardened argv.

## The path jail

A path is expanded (`~`, relative to the current folder), resolved with realpath (or the realpath of its nearest existing parent), and then:

1. denied (T4) if either the written path or the resolved path is inside a protected folder: `~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.kube`, `~/.docker`, `~/.config/gh`, `~/.netrc`, `~/Library/Keychains`, `~/Library/LaunchAgents`, `/Library/LaunchAgents`, `/Library/LaunchDaemons`, `~/Library/Cookies`, `~/Library/Safari`, `~/Library/Containers`, `~/Library/Group Containers`, browser and password-manager folders under `~/Library/Application Support`, `~/.aegis`, and Aegis's install directory;
2. denied (T4) if its name is `.env` or `.env.*`, except `.env.example`;
3. denied if it is outside every workspace root.

Workspace roots are themselves resolved with realpath, so a root that is a symlink to a protected folder grants nothing.

## Network

The `fetch` tool allows `http(s)://127.0.0.1`, `localhost` and `[::1]`, plus the exact host names in `policy.json` over https. It refuses URLs with credentials, follows no redirects, and caps the body at 256 KB. Model providers are not agent tools: the llama.cpp provider only talks to loopback, and Gemini is used only when the router allows it.

## Changing the policy

Edit `~/.aegis/config/policy.json` yourself; Aegis can't. Start from `examples/policy.example.json`:

```json
{ "allowHosts": ["docs.example.com"], "sessionAllow": true }
```

Host names are exact, lower-case, with no scheme, port, path or wildcard.

# Setup on macOS 12 (Intel)

Aegis needs Node 22.13 or newer. Everything below runs in your terminal, without `sudo`.

## 1. Install and try it offline

```bash
git clone <this repository> && cd aegis-terminal-operator
npm ci
npm run demo        # scripted session on the mock provider: no model, no network, no keys
npm run aegis -- doctor
```

To have an `aegis` command, run `npm run build && npm link`, or use `npm run aegis -- <command>`.

## 2. Config (yours)

```bash
mkdir -p ~/.aegis/config && chmod 700 ~/.aegis ~/.aegis/config
cp examples/config.example.json ~/.aegis/config/config.json
cp examples/policy.example.json ~/.aegis/config/policy.json
chmod 600 ~/.aegis/config/*.json
```

Edit `workspaceRoots` to the folders Aegis may work in, and `publicPaths` to the subset whose contents may ever go to a cloud model. Aegis refuses to start if the folder or files are accessible to anyone but you.

Optional: private terms for the router, one per line, in `~/.aegis/config/denylist.txt` (chmod 600).

## 3. Local runtime (llama.cpp)

1. Download the llama.cpp release for `macos-x64` from its GitHub releases page and check its SHA-256 against the published checksum.
2. Put `llama-server` in `~/.aegis/bin/`.
3. If it won't start on macOS 12, build llama.cpp from source with CMake (no Homebrew compile, no `sudo`) and copy `llama-server` there.

`aegis ask` and an interactive session start `llama-server` on `127.0.0.1` when it isn't already running, and stop it when the command ends. There is no background daemon.

## 4. Model

Pick a size with `aegis doctor`, record its license in `docs/MODELS.md` first, then put the `.gguf` file in `~/.aegis/models/`, named so it starts with the `model` value in `config.json`.

## 5. Optional: Gemini key (yours)

This prompts for the value, so it never lands in your shell history or a file:

```bash
security add-generic-password -a "$USER" -s aegis-gemini -w
```

Then set `providers.gemini.enabled` to `true` and `providers.gemini.model` to a current free-tier model name from Google's documentation. Read `docs/ROUTER.md` first.

## 6. Optional: delegates

Set `delegates.claudeCode.enabled` (or `geminiCli`) to `true` and list the folders each may work in. Every delegation shows its full command line and waits for a "y".

## 7. Optional: your shortcut

```bash
echo 'alias jarvis="aegis"' >> ~/.zshrc && source ~/.zshrc
```

# Privacy router

The router decides, before anything leaves the machine, where a request goes. It uses rules only; no model is involved.

1. **Hard rules first.** A request stays local if any of these is true:
   - the detectors flag it (the same rules as `scripts/scan-sensitive.ts`, listed below);
   - it includes text from a file outside `publicPaths`;
   - it contains a term from your denylist (`~/.aegis/config/denylist.txt`, one per line, plus `SCAN_DENYLIST`).
2. **Flags next.** `--local` always wins. `--cloud` (or `/cloud` in a session) is honored only if rule 1 passes.
3. **Default: local.** The cloud is used only when it was asked for, nothing was flagged, and a cloud provider is turned on in `config.json`.
4. **The route is shown on every reply** (`[local llamacpp:…]` or `[gemini-free]`), explained by `/route`, and written to the audit log. Reasons name rule ids only, never the matched text.

During a cloud task, the whole conversation is classified again before every call. If a tool result adds a flagged term, or a file outside `publicPaths` is read, the rest of the task moves to the local model and `/route` says why.

## Detectors

`openai-key`, `notion-token`, `github-token`, `slack-token`, `aws-key`, `google-api-key`, `bearer-token`, `jwt`, `private-key`, `n8n-cloud-host`, `uuid`, `long-hex`, `n8n-style-id`, `mac-home-path`, `linux-home-path`, `email-not-example` (addresses at `example.com/.org/.net` and GitHub noreply addresses pass), `phone` (fictional 555-01xx numbers pass), and `denylist#N`.

`tests/unit/router.test.ts` fails if `src/router/detectors.ts` and `scripts/scan-sensitive.ts` drift apart.

## Why the default is local

Google's Gemini API terms treat free-tier ("unpaid") use differently from paid use: submitted content may be used to improve Google's products and may be read by human reviewers, and the terms ask you not to submit sensitive, confidential or personal information. Read the current terms at <https://ai.google.dev/gemini-api/terms> before turning the cloud provider on. The router exists so that rule is kept automatically, not by remembering it.

## Known limits

Detectors are regular expressions, so a secret in an unusual format, or private context with no flagged term, can pass. Keep `publicPaths` narrow, keep the denylist current, and use `--local` when in doubt.

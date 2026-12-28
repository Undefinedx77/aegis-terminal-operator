# Security policy

## Reporting a vulnerability

Please report it privately through GitHub: on this repository's **Security** tab, choose **Report a vulnerability**. Don't open a public issue for a security problem.

I aim to acknowledge reports within 7 days.

## Supported versions

Only the latest release on `main` receives fixes.

## What's in scope

Anything that lets a model, a file, a command's output or a web page get past the policy engine:

- a path that escapes the jail (traversal, symlinks, races you can demonstrate),
- a command that runs something the allowlist should have stopped, or that runs without the confirmation it should have needed,
- a way to make T3 or T4 come out "allow",
- text that reaches a cloud provider although the router should have kept it local,
- a secret or denylist term written to the audit log, memory or a handoff,
- a delegate command line built with a leash-cutting flag.

The red-team suite (`npm run test:redteam`) is the place to add a reproduction.

## Out of scope

The residual risks listed in `docs/THREAT-MODEL.md`, such as code you confirmed with "y" doing what it says. (Git filter drivers and other program settings in a repository's own config were a residual risk before the independent review; Aegis now refuses git in such repositories.)

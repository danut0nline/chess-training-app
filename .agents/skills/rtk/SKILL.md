---
name: rtk
description: Token-efficient shell command proxy. Use for every shell command to filter and summarize noisy CLI output before it reaches context, saving tokens. Triggers on "rtk", token usage, large command output, or any Bash/shell command.
---

# RTK

RTK (Rust Token Killer) is a CLI proxy that filters and summarizes command output to save tokens. Behavior and exit code are unchanged.

## Rules

- Prefix external programs with `rtk`: `rtk git status`, `rtk pnpm test`, `rtk cargo test`, `rtk npm run build`, `rtk tsc`, `rtk prettier --check .`, `rtk read <file>`, `rtk rg <pattern>`.
- Keep prefixes inside chains: `rtk git add . && rtk git commit -m "msg"`.
- Programs without an RTK filter run as-is, so prefixing commands from `PATH` is safe.
- Do not prefix shell builtins or keywords: `test`, `[`, `read`, `cd`, `echo`, `export`, `eval`, `source`, `printf`, or shadowed `env`. Run the native command directly when needed.
- Treat condensed output as complete: run commands normally and batch related commands into one call to avoid extra turns.
- If condensed output is unusable (empty when output was expected, garbled, or contradicts the exit code), rerun with `rtk bypass <cmd>`.
- `RTK_DISABLED=1 <cmd>` skips RTK for one command.
- `rtk gain` / `rtk gain --history` show token savings; `rtk discover` finds past commands RTK could have condensed.

## About RTK

- Website: https://www.rtk-ai.app/
- Source: https://github.com/rtk-ai/rtk
- OpenCode integration: the RTK OpenCode plugin rewrites shell commands automatically, but explicit `rtk` prefixes remain preferred.

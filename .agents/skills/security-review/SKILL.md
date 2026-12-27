---
name: security-review-scan
description: Performs repository-specific static security analysis of application code, dependencies, and deployment configuration, with source-to-sink tracing and actionable findings.
allowed-tools: Read, Grep, Glob, Bash
---

# Security Review Scan

## Token Efficiency

- **RTK for shell commands**: prefix external commands with `rtk` (`rtk git diff`, `rtk rg <pattern>`, `rtk read <file>`, `rtk gh pr diff <pr>`, `rtk pnpm audit`), keep prefixes inside chains, and rerun with `rtk bypass <cmd>` only if condensed output is unusable (empty when output was expected, garbled, or contradicts its exit code). Do not prefix shell builtins/keywords. The OpenCode RTK plugin also rewrites commands automatically; still prefer explicit `rtk` prefixes.
- **Caveman for chat replies**: terse, answer first, no filler or narration; keep code, commands, paths, numbers, and errors verbatim. Security reports and written findings stay clear standard prose. Expand to plain sentences for security warnings, severity/exploit-path explanations, irreversible actions, and questions.
- **Be mindful of token usage**: use targeted searches and file ranges, trace only relevant sources-to-sinks, batch independent calls, and avoid dumping large files or repeating evidence.

Perform a **read-only, Checkmarx-inspired security scan** of this repository. Discover the actual languages, frameworks, entry points, and deployment model before reviewing; do not assume a particular stack. If applicable, consider repository context such as Node.js, Hono, Snabbdom, libSQL, OAuth/PKCE, encrypted tokens, sessions, and Vercel, but verify it in the code.

## Rules

- Do not edit files, run destructive commands, probe live systems, or expose secrets.
- Record the exact reviewed ref and base. Prefer a worktree at that ref; focused tests may be run to confirm reachability, but files must not be modified.
- On a re-review, cover only the changed hunks and the controls they touch.
- Use only available, read-only tools. Do not invent tool output or claim a Checkmarx scan unless Checkmarx was actually run.
- Do not report speculative issues as confirmed vulnerabilities. Assess reachability, attacker control, impact, and mitigations.
- Treat dependency advisories as leads; assess affected versions and reachable code.
- Report infrastructure/runtime assumptions that cannot be verified.

## Scan

1. **Map the application:** inspect manifests, lockfiles, documentation, routes, entry points, tests, and deployment configuration. Identify at least three security-sensitive modules.
2. **Perform static analysis:** search for sources (user input, external data, environment/config), propagation paths, sanitizers/validators, and sinks (SQL, shell, filesystem, HTML/DOM, redirects, network requests, deserialization, sensitive logs). Trace flows across functions/modules where possible and show the source-to-sink path.
3. **Review security domains:**  
   - Authentication, authorization, sessions, OAuth/PKCE, token/key storage and rotation  
   - User/data ownership, SQL and other injection, validation, resource limits  
   - XSS, unsafe URLs/redirects, CSRF, CORS, cookies, CSP and security headers  
   - SSRF, outbound requests, file/path handling, error/log disclosure  
   - Secrets, TLS, caching, proxy trust, deployment configuration  
   - Dependencies and applicable infrastructure/container configuration
4. **Verify coverage:** trace public routes to guards and validation; verify user-owned operations use authenticated identity; inspect dynamic query construction; compare security settings across runtime and deployment files. Distinguish application code from test fixtures and development-only code.
5. **Dependencies:** identify the package manager. If available, run its read-only audit command without installing or updating packages. Record command, results, and limitations.
6. **Prioritize and deduplicate:** map findings to CWE and OWASP categories where applicable. Merge equivalent issues, explain false-positive risks, and re-scan related code for Critical/High findings.

## Output

Start with overall risk (**Critical/High/Moderate/Low**), scope, and limitations. Then list findings by severity. Each finding must include:

- Title, severity, confidence, CWE/OWASP mapping where applicable
- File and line locations
- Source → propagation → sink trace and relevant evidence
- Preconditions, realistic impact, and existing mitigations
- Specific remediation and whether runtime verification is needed

Finish with positive controls, prioritized remediation steps, and coverage/tooling limitations. If useful, provide a SARIF-compatible summary, but do not claim formal SARIF validation unless performed.
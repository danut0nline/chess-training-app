# Security Review - lichess-api-ui

| Field             | Value                                                                                                                  |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Date              | 2026-12-21 (re-reviewed)                                                                                               |
| Revision reviewed | `d32b207` / `48f00ea` (current `main`; application code unchanged from the initial review at `8ad42d0`)                |
| Scope             | Full repository: `server/`, `src/`, `shared/`, `scripts/`, `api/`, build/deploy config, dependency tree                |
| Methodology       | Manual code review (OWASP Top 10 2021, ASVS 4.0.3, WSTG), SCA via `pnpm audit`, runtime verification of the OAuth flow |
| Open findings     | **0 Critical, 2 High, 7 Medium, 9 Low**                                                                                |
| Remediated        | 1 High (SEC-01)                                                                                                        |
| Security posture  | **7 / 10** (10 = strongest; no RCE or injection findings, but configuration and hardening gaps remain)                 |

## Executive summary

The application has a solid security foundation for its size: every user-owned query is scoped by the session user, all SQL is parameterized, OAuth uses PKCE with single-use state, Lichess tokens are AES-GCM encrypted at rest and never reach the browser, and session tokens are stored only as SHA-256 hashes. No SQL injection, XSS sink, command injection, SSRF or IDOR was found.

The remaining risk is mostly configuration and hygiene: the token-encryption key silently falls back to a public development key, the OAuth flow allows an open redirect, security headers/CSP and rate limiting are largely absent, and dependencies carry known advisories. One previously reported High issue (a committed database containing user data and encrypted OAuth tokens) has been remediated by purging git history; revoking the affected Lichess token remains a manual step for the account owner.

## Findings summary

| ID     | Severity | Finding                                                              | OWASP   | CWE                |
| ------ | -------- | -------------------------------------------------------------------- | ------- | ------------------ |
| SEC-02 | **High** | Insecure default encryption key for Lichess tokens                   | A02     | CWE-1188, CWE-321  |
| SEC-03 | **High** | Vulnerable production dependencies (SCA)                             | A06     | CWE-1104, CWE-1395 |
| SEC-04 | Medium   | Open redirect in OAuth login flow                                    | A01     | CWE-601            |
| SEC-05 | Medium   | Weak Content Security Policy                                         | A05     | CWE-693            |
| SEC-06 | Medium   | Missing HTTP security headers                                        | A05     | CWE-693, CWE-1021  |
| SEC-07 | Medium   | No rate limiting on authentication or API endpoints                  | A04/A07 | CWE-307, CWE-770   |
| SEC-08 | Medium   | Session management hardening gaps                                    | A07     | CWE-613, CWE-614   |
| SEC-09 | Medium   | Silent weak-key derivation for token encryption                      | A02     | CWE-326, CWE-327   |
| SEC-10 | Medium   | Vulnerable development toolchain dependencies                        | A06     | CWE-1104           |
| SEC-11 | Low      | State-changing GET endpoints bypass the CSRF guard                   | A01     | CWE-352, CWE-650   |
| SEC-12 | Low      | Unbounded growth of OAuth state and expired session rows             | A04     | CWE-770            |
| SEC-13 | Low      | Internal error details returned to clients                           | A05     | CWE-209            |
| SEC-14 | Low      | No security audit logging                                            | A09     | CWE-778            |
| SEC-15 | Low      | Authenticated API responses lack cache-control                       | A05     | CWE-525            |
| SEC-16 | Low      | Client-reported puzzle results trusted for rated Lichess submissions | A04     | CWE-602, CWE-345   |
| SEC-17 | Low      | Supply-chain hygiene gaps                                            | A08     | CWE-1357           |
| SEC-18 | Low      | Unused refresh token stored; no data-deletion path                   | A02/A04 | CWE-359            |
| SEC-19 | Low      | OAuth state not bound to the user agent (login CSRF)                 | A01/A07 | CWE-352            |

---

## Detailed findings

### SEC-02 - Insecure default encryption key for Lichess tokens

- **Rating:** High
- **CWE:** CWE-1188 (Insecure Default Initialization of Resource), CWE-321 (Use of Hard-coded Cryptographic Key)
- **OWASP:** A02:2021 Cryptographic Failures
- **Location:** `server/config.ts:16`, `server/config.ts:29`

**Description.** When `TOKEN_ENCRYPTION_KEY` is unset, the server silently uses a hardcoded key (`DEV_ENCRYPTION_KEY`). Nothing fails in production, so a deployment with a missing environment variable still starts and encrypts every Lichess token with a key published in the source code.

**Evidence.**

```text
16: const DEV_ENCRYPTION_KEY = 'ZGV2LW9ubHktbm90LWEtcmVhbC1zZWNyZXQta2V5ISE=';
29: tokenEncryptionKey: env.TOKEN_ENCRYPTION_KEY ?? DEV_ENCRYPTION_KEY,
```

**Impact.** Anyone with read access to the database (leaked backup, misconfigured Turso token, committed database) can decrypt all stored Lichess OAuth tokens and impersonate users.

**Recommendation.** Fail fast: in production (`NODE_ENV === 'production'`), throw at startup when `TOKEN_ENCRYPTION_KEY` is missing or invalid. Keep the dev fallback only for `file:` databases or development. Prefer a managed secret store.

---

### SEC-03 - Vulnerable production dependencies (SCA)

- **Rating:** High (scanner severity; contextual exploitability is lower)
- **CWE:** CWE-1104 (Use of Unmaintained Third-Party Components), CWE-1395 (Dependency on Vulnerable Third-Party Component)
- **OWASP:** A06:2021 Vulnerable and Outdated Components
- **Location:** `pnpm-lock.yaml`, dependency tree

**Description.** `pnpm audit --prod` reports 4 advisories in shipped dependencies:

| Package        | Severity | Advisory                                                   | Path                                                                 |
| -------------- | -------- | ---------------------------------------------------------- | -------------------------------------------------------------------- |
| ws             | High     | GHSA-96hv-2xvq-fx4p (memory exhaustion via tiny fragments) | `@libsql/client > @libsql/hrana-client > @libsql/isomorphic-ws > ws` |
| ws             | High     | GHSA-37g9-w4hg-h9qr (memory exhaustion via pong responses) | same                                                                 |
| ws             | Moderate | GHSA-58qx-3vcg-4xpx (uninitialized memory disclosure)      | same                                                                 |
| path-to-regexp | High     | GHSA-9wv6-86v2-598j (backtracking regex)                   | `page > path-to-regexp`                                              |

**Impact.** The `ws` issues affect the libSQL WebSocket transport when talking to Turso (DoS/memory disclosure driven by the remote peer). The `path-to-regexp` ReDoS is client-side and only reachable if an attacker can influence route matching; routes are static (`src/routing.ts`), so real-world exploitability is low. Scanner output still rates them High.

**Recommendation.** Upgrade `@libsql/client` (or force a patched `ws` with a pnpm override) and `page`/`path-to-regexp`. Add `pnpm audit --prod` to CI so this does not regress.

---

### SEC-04 - Open redirect in OAuth login flow

- **Rating:** Medium
- **CWE:** CWE-601 (URL Redirection to Untrusted Site)
- **OWASP:** A01:2021 Broken Access Control
- **Location:** `server/auth.ts:32` (store), `server/auth.ts:108` (use)

**Description.** `/api/auth/login?redirect=...` stores an arbitrary URL in `oauth_states.redirect_to`, and after a successful OAuth callback the server redirects the freshly logged-in user to it, with no allowlist or scheme validation.

**Evidence (runtime verification, in-memory instance).**

```text
GET /api/auth/login?redirect=https%3A%2F%2Fevil.example%2Fphish
-> callback
callback status: 302
callback Location: https://evil.example/phish
```

**Impact.** Phishing: an attacker sends a genuine login link; after the real Lichess login the user lands on an attacker-controlled page that can mimic the app and solicit data. It can also launder the app's trusted domain.

**Recommendation.** Allow only relative paths beginning with a single `/` (reject `//`, `\` and absolute URLs), or an explicit same-origin allowlist:

```ts
const safeRedirect = (value: string | undefined, fallback: string): string => {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return fallback;
  try {
    const url = new URL(value, 'http://localhost');
    return url.pathname + url.search + url.hash;
  } catch {
    return fallback;
  }
};
```

---

### SEC-05 - Weak Content Security Policy

- **Rating:** Medium
- **CWE:** CWE-693 (Protection Mechanism Failure)
- **OWASP:** A05:2021 Security Misconfiguration
- **Location:** `index.html:6`

**Description.** The only CSP is a meta tag with `connect-src 'self'`. With no `default-src`, `script-src`, `object-src`, `base-uri` or `form-action`, it does almost nothing as an XSS mitigation: injected scripts, objects and frames are unrestricted. Meta tags cannot express `frame-ancestors` at all.

**Evidence.**

```html
<meta http-equiv="Content-Security-Policy" content="connect-src 'self';" />
```

**Recommendation.** Enforce a full policy as an HTTP header (see SEC-06), e.g.:

```text
default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
img-src 'self' data: https://lichess1.org; connect-src 'self';
object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'
```

(`'unsafe-inline'` for styles is currently needed because Snabbdom writes `style` attributes; otherwise refactor to classes.)

---

### SEC-06 - Missing HTTP security headers

- **Rating:** Medium
- **CWE:** CWE-693 (Protection Mechanism Failure), CWE-1021 (Improper Restriction of Rendered UI Layers)
- **OWASP:** A05:2021 Security Misconfiguration
- **Location:** `server/app.ts:20-28`, `server/site.ts`, `vercel.json` (none define headers)

**Description.** No `X-Content-Type-Options`, `X-Frame-Options`/`frame-ancestors`, `Referrer-Policy`, `Permissions-Policy` or `Strict-Transport-Security` is set by the app or deployment config. The app can be framed, enabling clickjacking of training/solve actions.

**Recommendation.** Add a Hono middleware on all responses (and/or a `headers` block in `vercel.json`):

```ts
app.use('*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
});
```

---

### SEC-07 - No rate limiting on authentication or API endpoints

- **Rating:** Medium
- **CWE:** CWE-307 (Improper Restriction of Excessive Authentication Attempts), CWE-770 (Allocation of Resources Without Limits)
- **OWASP:** A04:2021 Insecure Design, A07:2021 Identification and Authentication Failures
- **Location:** `server/app.ts:23-28` (only CSRF middleware exists), `server/auth.ts:29-36`

**Description.** No endpoint is rate limited. Notably, every unauthenticated `GET /api/auth/login` performs a database `INSERT` into `oauth_states`, so any client can grow the database without credentials. Authenticated endpoints that trigger outbound Lichess calls (`/submissions/retry`, `/sessions/:id/next`, `/daily-plan/overview`) can also be hammered.

**Recommendation.** Add per-IP limiting on `/api/auth/*` and per-user limiting on outbound-call endpoints (Hono middleware, Vercel WAF, or Cloudflare). Cap or expire `oauth_states`. Consider a maximum request-body size.

---

### SEC-08 - Session management hardening gaps

- **Rating:** Medium
- **CWE:** CWE-613 (Insufficient Session Expiration), CWE-614 (Sensitive Cookie Without 'Secure' Attribute)
- **OWASP:** A07:2021 Identification and Authentication Failures
- **Location:** `server/auth.ts:100-107`, `server/sessions.ts:11-19`, `server/config.ts:30-31`

**Description.** Sessions have a fixed 30-day lifetime with no idle timeout, no rotation and no way to revoke other sessions: re-login and logout only affect the current cookie. `Secure` is inferred from `APP_URL` (defaulting to `http://localhost`, so it is off if the variable is missing), and the cookie has no `__Host-` prefix or `Expires`.

**Evidence (runtime verification).**

```text
cookie attributes: Max-Age=2592000; Path=/; HttpOnly; SameSite=Lax
```

**Impact.** A stolen cookie stays valid for 30 days and survives password-less re-login. On a misconfigured deployment the cookie can travel over HTTP.

**Recommendation.** Enforce `Secure` in production (fail startup if `APP_URL` is not https), rename to `__Host-liu_session`, add an idle timeout and refresh expiry on activity, rotate the session on login, and delete the user's other sessions on logout ("log out everywhere"). `SameSite=Lax` plus the CSRF header guard is acceptable.

---

### SEC-09 - Silent weak-key derivation for token encryption

- **Rating:** Medium
- **CWE:** CWE-326 (Inadequate Encryption Strength), CWE-327 (Use of a Broken or Risky Cryptographic Algorithm)
- **OWASP:** A02:2021 Cryptographic Failures
- **Location:** `server/crypto.ts:3-6`

**Description.** `keyOf` accepts any string: if it is not 32 bytes of base64 it is SHA-256 hashed into a key. A short passphrase like `"secret"` silently becomes a usable AES key instead of being rejected.

**Recommendation.** Require exactly 32 bytes of base64 (`Buffer.from(key, 'base64').length === 32`) and throw otherwise. Do not hash arbitrary input.

---

### SEC-10 - Vulnerable development toolchain dependencies

- **Rating:** Medium (developer environment only, not shipped)
- **CWE:** CWE-1104
- **OWASP:** A06:2021 Vulnerable and Outdated Components
- **Location:** `package.json:24-25`, `pnpm-lock.yaml`

**Description.** The full audit reports 39 advisories (4 critical, 18 high, 16 moderate, 1 low), including critical ones in `vitest <3.2.6` (arbitrary file read/execute via UI server), `tinypool` (prototype pollution to RCE), `vite <7.3.8` (RCE via exposed dev server) and a high in `rollup <4.59.0` (arbitrary file write). These affect the developer machine/CI, not the deployed bundle.

**Recommendation.** `pnpm update -r` to at least vitest 3.2.6, vite 7.3.8, rollup 4.59.0. Never expose `pnpm dev` or `vitest --ui` on untrusted networks.

---

### SEC-11 - State-changing GET endpoints bypass the CSRF guard

- **Rating:** Low
- **CWE:** CWE-352 (CSRF), CWE-650 (Trusting HTTP Methods)
- **OWASP:** A01:2021 Broken Access Control
- **Location:** `server/dailyPlan.ts:229-233` (`GET /overview` calls `loadFor` -> `ensurePlan`, which inserts/updates rows and calls Lichess), `server/solve.ts:243-295` (`GET /sessions/:id/next` inserts a puzzle item)

**Description.** The CSRF middleware intentionally excludes `GET`/`HEAD`/`OPTIONS` (`server/app.ts:25`), but several GET handlers mutate state. A top-level cross-site navigation sends the `SameSite=Lax` cookie, so these can be triggered cross-site.

**Impact.** Limited: plan creation, puzzle-item creation and outbound Lichess calls in the victim's session; no destructive action.

**Recommendation.** Make the handlers side-effect free on GET, or move the mutation into an explicit `POST` behind the existing CSRF guard.

---

### SEC-12 - Unbounded growth of OAuth state and expired session rows

- **Rating:** Low
- **CWE:** CWE-770
- **OWASP:** A04:2021 Insecure Design
- **Location:** `server/sessions.ts:37-39` (`purgeExpiredSessions` is never called), `server/auth.ts:33-36`

**Description.** `oauth_states` rows are deleted only when their state is used in a callback; expired states stay forever. `purgeExpiredSessions` exists but has no caller. Combined with SEC-07, unauthenticated requests can grow the database.

**Recommendation.** Delete expired rows opportunistically (on login and on callback) or with a scheduled job.

---

### SEC-13 - Internal error details returned to clients

- **Rating:** Low
- **CWE:** CWE-209 (Generation of Error Message Containing Sensitive Information)
- **OWASP:** A05:2021 Security Misconfiguration
- **Location:** `server/index.ts:29-34`, `server/solve.ts:150-153`, `server/dailyPlan.ts:111-115`

**Description.** In dev mode the Vite error handler returns `err.stack` to the browser. Some API handlers echo `err.message` (which can include upstream status details). No stack traces are returned in production mode, so impact is limited.

**Recommendation.** Log details server-side; return stable, generic error codes to clients.

---

### SEC-14 - No security audit logging

- **Rating:** Low
- **CWE:** CWE-778 (Insufficient Logging)
- **OWASP:** A09:2021 Security Logging and Monitoring Failures
- **Location:** `server/` (only `console.warn`/`console.error` for operational failures)

**Description.** Login success/failure, OAuth state rejection, token-revocation failure and submission errors are not recorded in a structured, tamper-evident way.

**Recommendation.** Log security events (without tokens or cookies) with user id, IP hash, event type and outcome; forward to the platform log drain and alert on anomalies.

---

### SEC-15 - Authenticated API responses lack cache-control

- **Rating:** Low
- **CWE:** CWE-525 (Use of Web Browser Cache Containing Sensitive Information)
- **OWASP:** A05:2021 Security Misconfiguration
- **Location:** `server/app.ts` (no cache headers on `/api/*`)

**Description.** JSON responses with user data (profile, sets, reports) carry no `Cache-Control: no-store`; shared or browser caches may retain them.

**Recommendation.** `c.header('Cache-Control', 'no-store')` for all authenticated API responses.

---

### SEC-16 - Client-reported puzzle results trusted for rated Lichess submissions

- **Rating:** Low
- **CWE:** CWE-602 (Client-Side Enforcement of Server-Side Security), CWE-345 (Insufficient Verification of Data Authenticity)
- **OWASP:** A04:2021 Insecure Design
- **Location:** `server/woodpecker.ts:360-449`, `server/solve.ts:320-374`, `server/review.ts:218-238`, `server/dailyPlan.ts:270-362`; forwarded with `rated: true` in `server/submissions.ts:86-90`

**Description.** The server records `result`, `durationMs` and `movesPlayed` exactly as submitted by the client and then submits them to Lichess as rated results. A crafted request can mark any puzzle in a set as "solved" without solving it. The puzzle solution (`moves`) is available server-side, so this is fixable.

**Impact.** Integrity of the user's Lichess puzzle history and of the app's statistics/weakness ranking; not cross-user.

**Recommendation.** Validate the played move sequence against `puzzles.moves` server-side before persisting/submitting, or submit `rated: false`.

---

### SEC-17 - Supply-chain hygiene gaps

- **Rating:** Low
- **CWE:** CWE-1357 (Reliance on Insufficiently Trustworthy Component)
- **OWASP:** A08:2021 Software and Data Integrity Failures
- **Location:** repository root (`package-lock.json` + `pnpm-lock.yaml`), `.github/workflows/ci.yml:19-26`

**Description.** Two lockfiles for different package managers can drift and confuse installs; GitHub Actions are pinned to mutable tags (`actions/checkout@v5`, `pnpm/action-setup@v4`) rather than commit SHAs; CI runs no dependency audit or secret scan.

**Recommendation.** Keep only `pnpm-lock.yaml`, pin Actions by SHA, add `pnpm audit --prod` and a secret scan (e.g., gitleaks) to CI, and enable Dependabot/Renovate.

---

### SEC-18 - Unused refresh token stored; no data-deletion path

- **Rating:** Low
- **CWE:** CWE-359 (Exposure of Private Personal Information)
- **OWASP:** A02:2021 Cryptographic Failures, A04:2021 Insecure Design
- **Location:** `server/auth.ts:94`, `server/lichess.ts:22-23`, `server/schema.ts:6-8`

**Description.** The refresh token is encrypted and stored, but the code explicitly does not support refresh (Lichess tokens are long-lived). There is no endpoint or documented process to delete a user's data.

**Recommendation.** Do not persist the refresh token if unused, and provide an account/data-deletion endpoint plus a retention statement.

---

### SEC-19 - OAuth state not bound to the user agent (login CSRF)

- **Rating:** Low
- **CWE:** CWE-352 (CSRF)
- **OWASP:** A01:2021 Broken Access Control, A07:2021 Identification and Authentication Failures
- **Location:** `server/auth.ts:29-58`

**Description.** The `state` is random and single-use, but it is not tied to the browser that started the login (no state cookie). An attacker can start a login with their own Lichess account and hand the callback URL to a victim before it expires, logging the victim into the attacker's account; the victim's subsequent activity would then be visible to the attacker.

**Recommendation.** Set a short-lived `state` cookie on `/login` and require it to match on `/callback` (OAuth 2.0 Security Best Current Practice).

---

## Remediated findings

### SEC-01 - Sensitive database file committed to source control

- **Original rating:** High
- **CWE:** CWE-312, CWE-538
- **OWASP:** A02:2021 Cryptographic Failures, A05:2021 Security Misconfiguration
- **Status:** Remediated for the repository on 2026-12-21; token revocation pending on the account owner

**Description.** An 85,856,256-byte SQLite database (`local_wall.db`) containing application data (one user with encrypted access/refresh tokens, an unexpired session hash, Lichess submissions and sets) was tracked by git since commit `159b4c1` in a public repository.

**Remediation performed.**

```text
git filter-repo --path local_wall.db --invert-paths --force   (all refs rewritten)
git push --force origin main                                  (8ad42d0...d32b207 forced update)
feature branches deleted locally and on origin
*.db, *.db-*, *.db-shm, *.db-wal added to .gitignore
git ls-remote origin  -> only refs/heads/main at d32b207
git log --all -- local_wall.db -> (empty)
```

**Residual risk.** Old objects may remain reachable on GitHub (by SHA), in forks and in existing clones, so the affected Lichess OAuth token must still be revoked at `https://lichess.org/account/oauth/token`, and `TOKEN_ENCRYPTION_KEY` and `TURSO_AUTH_TOKEN` should be rotated. The local backup bundle used during the rewrite still contains the old database and should be deleted once no longer needed.

---

## Categories reviewed with no findings

- **SQL injection** - every query is parameterized or built from constant fragments; dynamic `IN (...)` lists use generated placeholders (`server/puzzles.ts`, `server/submissions.ts`, `server/woodpecker.ts`).
- **Cross-site scripting (DOM/stored)** - Snabbdom renders strings as text; no `innerHTML`, `insertAdjacentHTML`, `document.write` or `eval` in `src/`.
- **Command injection / path traversal** - no `child_process` usage; static file serving is confined to `dist/` via `serveStatic`.
- **SSRF** - outbound hosts come from server configuration (`LICHESS_HOST`), never from request input; the client-side Lichess proxy path is not implemented server-side.
- **IDOR / BOLA** - every set, run, session and plan lookup is scoped by the session user id (verified across all five feature modules).
- **CSRF on mutating endpoints** - custom-header guard plus no CORS middleware; only GET side effects (SEC-11) bypass it.
- **Hardcoded secrets in tracked source** - none; `.env` is gitignored and absent from history (`git log --all -- .env` is empty).

## Positive security observations

- OAuth runs entirely server-side with PKCE S256 and single-use, expiring state (`server/auth.ts:29-58`, `server/crypto.ts:27-28`).
- AES-256-GCM with a fresh random 12-byte IV per encryption (`server/crypto.ts:9-21`).
- Session tokens are 256-bit random values stored only as SHA-256 hashes; the cookie is `HttpOnly` (`server/sessions.ts`, `server/auth.ts:101-107`).
- Lichess tokens never reach the browser; the frontend only sees the session cookie.
- Consistent authentication middleware on every feature route (`requireUser`, `server/middleware.ts:12-19`).
- External links use `rel="noopener noreferrer"` (e.g., `src/page/review.ts:107-111`).
- No permissive CORS configuration.
- Parameterized puzzle import and bounded input validation on every mutating endpoint.

## Remediation roadmap

1. **Immediately:** enforce `TOKEN_ENCRYPTION_KEY` at startup (SEC-02); upgrade production dependencies (SEC-03); revoke the exposed Lichess token and rotate keys (SEC-01 residual risk).
2. **Next release:** validate the OAuth redirect (SEC-04); add security headers and a real CSP (SEC-05, SEC-06); validate encryption keys (SEC-09).
3. **Within 30 days:** rate limiting (SEC-07); session hardening (SEC-08); upgrade dev dependencies (SEC-10); bind OAuth state (SEC-19).
4. **Backlog:** SEC-11 through SEC-18.

## Appendix - verification evidence

```text
pnpm audit --prod  -> 4 vulnerabilities (1 moderate, 3 high)
pnpm audit         -> 39 vulnerabilities (4 critical, 18 high, 16 moderate, 1 low)
git ls-files       -> local_wall.db tracked before remediation (commit 159b4c1, 85,856,256 bytes)
local_wall.db      -> users 1 (1 access + 1 refresh token), sessions 1 unexpired,
                      lichess_submissions 91, sets 3, attempts 75, puzzles 176444
dev-key decrypt    -> access: false, refresh: false
OAuth runtime test -> callback 302 Location: https://evil.example/phish
cookie attributes  -> Max-Age=2592000; Path=/; HttpOnly; SameSite=Lax
git log --all -- .env -> (empty)
grep               -> no innerHTML/eval/child_process in application code
```

---

This review is a code-level assessment, not a substitute for penetration testing.

# Krikbuzz Live — Authentication & RBAC

## 1. Overview

Authentication uses **bcryptjs** password hashing, **HS256 JWT** access tokens (`jsonwebtoken`), strict **Zod** input validation, **express-rate-limit** protection, and **dual-transport verification** (supporting both `Authorization: Bearer <token>` and `HttpOnly` cookies).

## 2. Password Security

- Passwords are hashed using `bcryptjs` with configurable cost factor `BCRYPT_SALT_ROUNDS` (default `12`; tests use `4` for speed).
- Signup enforces strong passwords (`8–128` chars, uppercase, lowercase, digit, special symbol).
- Login executes a dummy bcrypt comparison when an email does not exist to mitigate timing-based account enumeration.
- Passwords, hashes, and tokens are never logged.

## 3. JWT Configuration & Claims

Environment variables (API server only — **never** prefixed with `NEXT_PUBLIC_`):

| Variable           | Default                            | Purpose                          |
| ------------------ | ---------------------------------- | -------------------------------- |
| `JWT_SECRET`       | _(required in prod, min 32 chars)_ | HS256 signing & verification key |
| `JWT_EXPIRES_IN`   | `1d`                               | Token lifetime                   |
| `JWT_ISSUER`       | `krikbuzz-live-api`                | Verified `iss` claim             |
| `JWT_AUDIENCE`     | `krikbuzz-live-client`             | Verified `aud` claim             |
| `AUTH_COOKIE_NAME` | `krikbuzz_session`                 | `HttpOnly` cookie name           |

Production bootstrap (`apps/api/src/index.ts`) **fails fast** if `NODE_ENV=production` and `JWT_SECRET` is missing.

## 4. Transport Strategy

- `POST /api/auth/signup` and `POST /api/auth/login` return `{ token, user }` **preserving the exact assignment API contract** for Bearer-token clients, tests, and CLI tools.
- The same responses also set an `HttpOnly`, `SameSite=Lax`, `Secure` (in production) session cookie so browser pages in `apps/web` use `credentials: 'include'` and **never store raw JWTs in `localStorage`**.
- `authenticateUser` checks `Authorization: Bearer <token>` first, then falls back to the `HttpOnly` cookie.
- `POST /api/auth/logout` clears the session cookie.

## 5. Role-Based Access Control (RBAC)

Roles: `fan` (default on all public signups) and `admin` (bootstrap seed only).

- **`authenticateUser`**: Verifies JWT signature (`HS256`), `exp`, `iss`, and `aud`; attaches `req.user = { id, email, role }`. Returns `401` on missing/invalid/expired tokens.
- **`requireRole(...roles)`**: Checks `req.user.role` strictly on the backend. Returns `403 FORBIDDEN` when a `fan` attempts an `admin`-only endpoint.
- **Privilege escalation defense:** `signupRequestSchema` uses `.strict()`, rejecting extra fields like `role: "admin"`, and `AuthService.signup()` unconditionally hardcodes `role: 'fan'`.
- **Cross-user access defense:** `GET /api/users/me` reads only `req.user.id` from the verified JWT and ignores any caller-supplied user identifier.

## 6. Rate Limiting

Configured via `express-rate-limit` on `/api/auth/login` and `/api/auth/signup` with JSON `429 RATE_LIMIT_EXCEEDED` envelopes:

- `AUTH_RATE_LIMIT_WINDOW_MS` (default `900000` / 15 min)
- `AUTH_RATE_LIMIT_MAX_LOGIN` (default `10`)
- `AUTH_RATE_LIMIT_MAX_SIGNUP` (default `5`)

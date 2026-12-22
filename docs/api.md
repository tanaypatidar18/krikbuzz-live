# Krikbuzz Live — API Reference (Phase 3)

Base URL (local): `http://localhost:4000`  
Content-Type: `application/json` (max body `1mb`)  
CORS: Strict allowlist via `WEB_ORIGIN` (supports comma-separated origins in production) with `credentials: true`.

## Health Endpoints

### `GET /api/health`

Required lightweight health check.

- **200 OK:**

```json
{ "status": "ok" }
```

### `GET /api/health/db`

Database connectivity diagnostic (never leaks credentials or raw errors).

- **200 OK** (connected) or **503 Service Unavailable** (disconnected/unconfigured):

```json
{ "status": "ok", "database": "connected", "timestamp": "2026-12-22T12:00:00.000Z" }
```

### `GET /health` & `GET /api/v1/health`

Preserved Phase 1 detailed service health endpoints.

## Authentication Endpoints

### `POST /api/auth/signup`

Creates a new `fan` account (role escalation rejected with `400`). Sets `HttpOnly` cookie and returns a signed JWT.

**Request:**

```json
{
  "name": "Demo User",
  "email": "user@example.com",
  "password": "SecurePassword123!"
}
```

**201 Created:**

```json
{
  "token": "<signed-jwt>",
  "user": {
    "id": "<uuid>",
    "name": "Demo User",
    "email": "user@example.com",
    "role": "fan"
  }
}
```

**Errors:** `400 VALIDATION_ERROR`, `409 EMAIL_EXISTS`, `429 RATE_LIMIT_EXCEEDED`.

### `POST /api/auth/login`

Authenticates an existing user with generic `401` errors (does not reveal email existence). Sets `HttpOnly` cookie and returns `{ token, user }`.

**Request:**

```json
{
  "email": "user@example.com",
  "password": "SecurePassword123!"
}
```

**200 OK:** Same shape as signup.  
**Errors:** `400 VALIDATION_ERROR`, `401 INVALID_CREDENTIALS`, `429 RATE_LIMIT_EXCEEDED`.

### `POST /api/auth/logout`

Clears the `HttpOnly` session cookie.

- **200 OK:** `{ "status": "ok" }`

## Protected User & RBAC Endpoints

### `GET /api/users/me`

Requires `Authorization: Bearer <token>` or valid `HttpOnly` session cookie. Never returns `passwordHash`.

- **200 OK:**

```json
{
  "id": "<uuid>",
  "name": "Demo User",
  "email": "user@example.com",
  "role": "fan",
  "createdAt": "2026-12-22T12:00:00.000Z",
  "updatedAt": "2026-12-22T12:00:00.000Z"
}
```

- **Errors:** `401 AUTHENTICATION_REQUIRED`, `401 INVALID_TOKEN`, `404 USER_NOT_FOUND`.

### `GET /api/admin/status`

Minimal RBAC verification route protected by `authenticateUser` + `requireRole('admin')`.

- **200 OK (admin):** `{ "status": "ok", "scope": "admin", "actorId": "<uuid>" }`
- **401:** missing/invalid token
- **403 FORBIDDEN:** valid `fan` token

## Standard Error Envelope

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed.",
    "details": {}
  }
}
```

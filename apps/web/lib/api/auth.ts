import {
  apiErrorResponseSchema,
  authResponseSchema,
  userProfileResponseSchema,
  type AuthResponse,
  type LoginRequest,
  type SignupRequest,
  type UserProfileResponse,
} from '@krikbuzz/shared';
import { getPublicEnv } from '@/lib/env';

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly fieldErrors?: Readonly<Record<string, readonly string[] | undefined>>;

  constructor(
    status: number,
    code: string,
    message: string,
    fieldErrors?: Readonly<Record<string, readonly string[] | undefined>>,
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    if (fieldErrors) {
      this.fieldErrors = fieldErrors;
    }
  }
}

function getApiBaseUrl(): string {
  return getPublicEnv().NEXT_PUBLIC_API_BASE_URL.replace(/\/+$/, '');
}

async function parseErrorResponse(response: Response): Promise<ApiClientError> {
  try {
    const json: unknown = await response.json();
    const parsed = apiErrorResponseSchema.safeParse(json);
    if (parsed.success) {
      const details = parsed.data.error.details as
        { fieldErrors?: Record<string, string[] | undefined> } | undefined;
      return new ApiClientError(
        response.status,
        parsed.data.error.code,
        parsed.data.error.message,
        details?.fieldErrors,
      );
    }
  } catch {
    // Non-JSON error body; fall through to generic message.
  }

  return new ApiClientError(
    response.status,
    'REQUEST_FAILED',
    'Unable to complete the request. Please try again.',
  );
}

/**
 * Authenticates via the Express API.
 * Uses `credentials: 'include'` so the browser relies on the HttpOnly session
 * cookie rather than persisting raw JWTs in `localStorage`.
 */
export async function loginWithApi(payload: LoginRequest): Promise<AuthResponse> {
  const response = await fetch(`${getApiBaseUrl()}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  const data: unknown = await response.json();
  return authResponseSchema.parse(data);
}

export async function signupWithApi(payload: SignupRequest): Promise<AuthResponse> {
  const response = await fetch(`${getApiBaseUrl()}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  const data: unknown = await response.json();
  return authResponseSchema.parse(data);
}

export async function logoutWithApi(): Promise<void> {
  const response = await fetch(`${getApiBaseUrl()}/api/auth/logout`, {
    method: 'POST',
    credentials: 'include',
  });

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }
}

export async function fetchCurrentUser(): Promise<UserProfileResponse | null> {
  const response = await fetch(`${getApiBaseUrl()}/api/users/me`, {
    method: 'GET',
    credentials: 'include',
  });

  if (response.status === 401) {
    return null;
  }

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  const data: unknown = await response.json();
  return userProfileResponseSchema.parse(data);
}

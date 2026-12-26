import {
  apiErrorResponseSchema,
  pushStatusResponseSchema,
  type PushStatusResponse,
  type PushSubscribeRequest,
} from '@krikbuzz/shared';
import { getApiBaseUrl } from './matches';

export class PushApiError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'PushApiError';
    this.status = status;
    this.code = code;
  }
}

async function toPushError(response: Response): Promise<PushApiError> {
  try {
    const json: unknown = await response.json();
    const parsed = apiErrorResponseSchema.safeParse(json);
    if (parsed.success) {
      return new PushApiError(response.status, parsed.data.error.code, parsed.data.error.message);
    }
  } catch {
    // Non-JSON response body
  }
  return new PushApiError(
    response.status,
    'PUSH_REQUEST_FAILED',
    'Unable to update notification settings right now.',
  );
}

export async function fetchPushStatusApi(signal?: AbortSignal): Promise<PushStatusResponse> {
  const init: RequestInit = {
    method: 'GET',
    credentials: 'include',
    cache: 'no-store',
  };
  if (signal) init.signal = signal;

  const response = await fetch(`${getApiBaseUrl()}/api/push/status`, init);
  if (!response.ok) throw await toPushError(response);
  const raw: unknown = await response.json();
  return pushStatusResponseSchema.parse(raw);
}

export async function fetchGuestPushStatusApi(signal?: AbortSignal): Promise<PushStatusResponse> {
  const init: RequestInit = {
    method: 'GET',
    credentials: 'include',
    cache: 'no-store',
  };
  if (signal) init.signal = signal;

  const response = await fetch(`${getApiBaseUrl()}/api/push/guest/status`, init);
  if (!response.ok) throw await toPushError(response);
  const raw: unknown = await response.json();
  return pushStatusResponseSchema.parse(raw);
}

export async function subscribePushApi(payload: PushSubscribeRequest): Promise<void> {
  const response = await fetch(`${getApiBaseUrl()}/api/push/subscribe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw await toPushError(response);
}

export async function subscribeGuestPushApi(payload: PushSubscribeRequest): Promise<void> {
  const response = await fetch(`${getApiBaseUrl()}/api/push/guest/subscribe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw await toPushError(response);
}

export async function unsubscribePushApi(endpoint: string): Promise<void> {
  const response = await fetch(`${getApiBaseUrl()}/api/push/subscribe`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ endpoint }),
  });
  if (!response.ok) throw await toPushError(response);
}

export async function unsubscribeGuestPushApi(endpoint: string): Promise<void> {
  const response = await fetch(`${getApiBaseUrl()}/api/push/guest/subscribe`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ endpoint }),
  });
  if (!response.ok) throw await toPushError(response);
}

/**
 * Converts a URL-safe base64 VAPID public key into a Uint8Array suitable for
 * `PushManager.subscribe({ applicationServerKey })`.
 */
export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

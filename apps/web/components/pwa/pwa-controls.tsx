'use client';

import { useCallback, useEffect, useState } from 'react';
import { Bell, BellOff, Check, Download } from 'lucide-react';
import {
  fetchGuestPushStatusApi,
  fetchPushStatusApi,
  PushApiError,
  subscribeGuestPushApi,
  subscribePushApi,
  unsubscribeGuestPushApi,
  unsubscribePushApi,
  urlBase64ToUint8Array,
} from '@/lib/api/push';
import { Button, StatusBadge } from '@/components/ui';

interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{
    readonly outcome: 'accepted' | 'dismissed';
    readonly platform: string;
  }>;
  prompt(): Promise<void>;
}

/**
 * Registers the security-hardened service worker (`/sw.js`) once on mount.
 * Fails silently on browsers without service worker support.
 */
export function PwaServiceWorkerRegister() {
  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
      // Service worker registration is progressive enhancement.
    });
  }, []);

  return null;
}

/**
 * Non-nagging PWA install button driven by `beforeinstallprompt` / `appinstalled`.
 * Gracefully shows an installed badge or hides when the browser does not expose a prompt.
 */
export function InstallAppButton() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const standalone =
      window.matchMedia?.('(display-mode: standalone)').matches ||
      (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
    if (standalone) {
      setIsInstalled(true);
      return;
    }

    const handleBeforeInstall = (event: Event) => {
      event.preventDefault();
      setDeferredPrompt(event as BeforeInstallPromptEvent);
    };
    const handleInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstall);
    window.addEventListener('appinstalled', handleInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
      window.removeEventListener('appinstalled', handleInstalled);
    };
  }, []);

  const handleInstall = useCallback(async () => {
    if (!deferredPrompt) return;
    await deferredPrompt.prompt();
    const choice = await deferredPrompt.userChoice;
    if (choice.outcome === 'accepted') {
      setIsInstalled(true);
    }
    setDeferredPrompt(null);
  }, [deferredPrompt]);

  if (isInstalled) {
    return (
      <StatusBadge tone="accent">
        <span className="inline-flex items-center gap-1">
          <Check className="h-3 w-3" aria-hidden="true" />
          App Installed
        </span>
      </StatusBadge>
    );
  }

  if (!deferredPrompt) {
    return null;
  }

  return (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      onClick={() => void handleInstall()}
      leftIcon={<Download className="h-3.5 w-3.5" aria-hidden="true" />}
    >
      Install App
    </Button>
  );
}

type PushUiState =
  'loading' | 'unsupported' | 'unconfigured' | 'denied' | 'idle' | 'subscribed' | 'busy';

export function WicketAlertsToggle({
  matchId,
  refreshKey = 0,
}: {
  readonly matchId: string;
  readonly refreshKey?: number;
}) {
  const [state, setState] = useState<PushUiState>('loading');
  const [mode, setMode] = useState<'user' | 'guest'>('guest');
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ text: string; isError: boolean } | null>(null);
  const [onlineNonce, setOnlineNonce] = useState(0);

  useEffect(() => {
    const handleOnline = () => setOnlineNonce((n) => n + 1);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        setOnlineNonce((n) => n + 1);
      }
    };
    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      !('Notification' in window) ||
      !('serviceWorker' in navigator) ||
      !('PushManager' in window)
    ) {
      setState('unsupported');
      return;
    }

    if (Notification.permission === 'denied') {
      setState('denied');
      return;
    }

    let isActive = true;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    const controller = new AbortController();

    const scheduleTransientRetry = () => {
      if (!isActive || retryTimer) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (isActive) setOnlineNonce((n) => n + 1);
      }, 5000);
    };

    const applyStatus = (
      status: {
        configured: boolean;
        publicKey: string | null;
        subscribedCount: number;
        matchIds: string[];
      },
      ownerMode: 'user' | 'guest',
    ) => {
      if (!isActive || controller.signal.aborted) return;
      if (!status.configured || !status.publicKey) {
        // Confirmed server response: VAPID keys genuinely unconfigured (do not retry loop).
        setState('unconfigured');
        return;
      }
      setMode(ownerMode);
      setPublicKey(status.publicKey);
      const alreadyMatchSubscribed =
        status.subscribedCount > 0 &&
        (status.matchIds.length === 0 || status.matchIds.includes(matchId));
      setState(alreadyMatchSubscribed ? 'subscribed' : 'idle');
    };

    void fetchPushStatusApi(controller.signal)
      .then((status) => {
        applyStatus(status, 'user');
      })
      .catch(async (error: unknown) => {
        if (!isActive || controller.signal.aborted) return;
        if (error instanceof PushApiError && error.status === 401) {
          try {
            const guestStatus = await fetchGuestPushStatusApi(controller.signal);
            applyStatus(guestStatus, 'guest');
          } catch {
            // Transient network failure — retry automatically instead of sticking unavailable.
            if (isActive && !controller.signal.aborted) {
              setState((prev) =>
                prev === 'subscribed' || prev === 'idle' ? prev : 'unconfigured',
              );
              scheduleTransientRetry();
            }
          }
          return;
        }
        if (isActive && !controller.signal.aborted) {
          setState((prev) => (prev === 'subscribed' || prev === 'idle' ? prev : 'unconfigured'));
          scheduleTransientRetry();
        }
      });

    return () => {
      isActive = false;
      if (retryTimer) clearTimeout(retryTimer);
      controller.abort();
    };
  }, [matchId, refreshKey, onlineNonce]);

  const handleSubscribe = useCallback(async () => {
    if (!publicKey) return;
    setFeedback(null);
    setState('busy');
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setState(permission === 'denied' ? 'denied' : 'idle');
        setFeedback({
          text:
            permission === 'denied'
              ? 'Permission denied in your browser settings.'
              : 'Notification permission was not granted.',
          isError: true,
        });
        return;
      }

      const registration = await navigator.serviceWorker.ready;
      const expectedKeyBytes = urlBase64ToUint8Array(publicKey);
      let existing = await registration.pushManager.getSubscription();
      if (existing?.options.applicationServerKey) {
        const currentBytes = new Uint8Array(existing.options.applicationServerKey);
        const matches =
          currentBytes.length === expectedKeyBytes.length &&
          currentBytes.every((b, idx) => b === expectedKeyBytes[idx]);
        if (!matches) {
          await existing.unsubscribe();
          existing = null;
        }
      }
      const subscription =
        existing ??
        (await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: expectedKeyBytes,
        }));

      const json = subscription.toJSON();
      const p256dh = json.keys?.['p256dh'];
      const auth = json.keys?.['auth'];
      if (!subscription.endpoint || !p256dh || !auth) {
        throw new Error('Browser returned an incomplete push subscription.');
      }

      const payload = {
        endpoint: subscription.endpoint,
        keys: { p256dh, auth },
        matchId,
        enabled: true,
      };

      if (mode === 'user') {
        try {
          await subscribePushApi(payload);
        } catch (err) {
          if (err instanceof PushApiError && err.status === 401) {
            // Fall back seamlessly to guest subscription if auth session expired.
            await subscribeGuestPushApi(payload);
            setMode('guest');
          } else {
            throw err;
          }
        }
      } else {
        await subscribeGuestPushApi(payload);
      }

      setState('subscribed');
      setFeedback({ text: 'Wicket alerts enabled for this match.', isError: false });
    } catch (error) {
      if (error instanceof PushApiError) {
        setState('idle');
        setFeedback({ text: error.message, isError: true });
        return;
      }
      setState('idle');
      if (error instanceof DOMException) {
        if (error.name === 'NotAllowedError') {
          setState('denied');
          setFeedback({ text: 'Permission denied in your browser settings.', isError: true });
          return;
        }
        if (error.name === 'AbortError') {
          setFeedback({
            text: 'Browser push service rejected the subscription. Verify HTTPS/localhost and try again.',
            isError: true,
          });
          return;
        }
      }
      setFeedback({
        text:
          error instanceof Error && error.message
            ? error.message
            : 'Could not enable wicket alerts right now.',
        isError: true,
      });
    }
  }, [matchId, mode, publicKey]);

  const handleUnsubscribe = useCallback(async () => {
    setFeedback(null);
    setState('busy');
    try {
      const registration = await navigator.serviceWorker.ready;
      const existing = await registration.pushManager.getSubscription();
      if (existing) {
        if (mode === 'user') {
          await unsubscribePushApi(existing.endpoint);
        } else {
          await unsubscribeGuestPushApi(existing.endpoint);
        }
        await existing.unsubscribe();
      }
      setState('idle');
      setFeedback({ text: 'Wicket alerts disabled.', isError: false });
    } catch (error) {
      setState('subscribed');
      setFeedback({
        text: error instanceof Error ? error.message : 'Could not disable wicket alerts right now.',
        isError: true,
      });
    }
  }, [mode]);

  if (state === 'loading' || state === 'unsupported') {
    return null;
  }

  if (state === 'unconfigured') {
    return (
      <StatusBadge tone="neutral">
        <span className="inline-flex items-center gap-1" title="VAPID keys not configured on API">
          <BellOff className="h-3 w-3" aria-hidden="true" />
          Alerts Unavailable
        </span>
      </StatusBadge>
    );
  }

  if (state === 'denied') {
    return (
      <StatusBadge tone="warning">
        <span className="inline-flex items-center gap-1">
          <BellOff className="h-3 w-3" aria-hidden="true" />
          Permission Denied
        </span>
      </StatusBadge>
    );
  }

  return (
    <span className="relative inline-flex items-center">
      {state === 'subscribed' ? (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          title="Wicket alerts enabled for this match. Click to disable."
          onClick={() => void handleUnsubscribe()}
          leftIcon={<Bell className="h-3.5 w-3.5 text-accent" aria-hidden="true" />}
        >
          Enabled
        </Button>
      ) : (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={state === 'busy'}
          title="Enable browser wicket alerts for this match."
          onClick={() => void handleSubscribe()}
          leftIcon={<Bell className="h-3.5 w-3.5" aria-hidden="true" />}
        >
          {state === 'busy' ? 'Updating...' : 'Enable Alerts'}
        </Button>
      )}
      {feedback ? (
        <span role="status" aria-live="polite" className="sr-only">
          {feedback.text}
        </span>
      ) : null}
      {feedback?.isError ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute bottom-full left-0 z-20 mb-2 w-max max-w-[260px] rounded-md border border-wicket/40 bg-elevated px-2.5 py-1.5 text-[11px] leading-snug text-wicket shadow-lg lg:left-auto lg:right-0"
        >
          {feedback.text}
        </span>
      ) : null}
    </span>
  );
}

'use client';

import { useCallback, useEffect, useState } from 'react';
import { Bell, BellOff, Check, Download } from 'lucide-react';
import {
  fetchPushStatusApi,
  PushApiError,
  subscribePushApi,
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
  | 'loading'
  | 'unsupported'
  | 'unauthenticated'
  | 'unconfigured'
  | 'denied'
  | 'idle'
  | 'subscribed'
  | 'busy';

export function WicketAlertsToggle({ matchId }: { readonly matchId: string }) {
  const [state, setState] = useState<PushUiState>('loading');
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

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

    const controller = new AbortController();
    void fetchPushStatusApi(controller.signal)
      .then((status) => {
        if (!status.configured || !status.publicKey) {
          setState('unconfigured');
          return;
        }
        setPublicKey(status.publicKey);
        const alreadyMatchSubscribed =
          status.subscribedCount > 0 &&
          (status.matchIds.length === 0 || status.matchIds.includes(matchId));
        setState(alreadyMatchSubscribed ? 'subscribed' : 'idle');
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof PushApiError && error.status === 401) {
          setState('unauthenticated');
          return;
        }
        setState('unconfigured');
      });

    return () => controller.abort();
  }, [matchId]);

  const handleSubscribe = useCallback(async () => {
    if (!publicKey) return;
    setFeedback(null);
    setState('busy');
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setState(permission === 'denied' ? 'denied' : 'idle');
        setFeedback(
          permission === 'denied'
            ? 'Notifications are blocked in your browser settings.'
            : 'Notification permission was not granted.',
        );
        return;
      }

      const registration = await navigator.serviceWorker.ready;
      const existing = await registration.pushManager.getSubscription();
      const subscription =
        existing ??
        (await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey),
        }));

      const json = subscription.toJSON();
      const p256dh = json.keys?.['p256dh'];
      const auth = json.keys?.['auth'];
      if (!subscription.endpoint || !p256dh || !auth) {
        throw new Error('Browser returned an incomplete push subscription.');
      }

      await subscribePushApi({
        endpoint: subscription.endpoint,
        keys: { p256dh, auth },
        matchId,
        enabled: true,
      });

      setState('subscribed');
      setFeedback('Wicket alerts enabled for this match.');
    } catch (error) {
      setState('idle');
      setFeedback(
        error instanceof Error ? error.message : 'Could not enable wicket alerts right now.',
      );
    }
  }, [matchId, publicKey]);

  const handleUnsubscribe = useCallback(async () => {
    setFeedback(null);
    setState('busy');
    try {
      const registration = await navigator.serviceWorker.ready;
      const existing = await registration.pushManager.getSubscription();
      if (existing) {
        await unsubscribePushApi(existing.endpoint);
        await existing.unsubscribe();
      }
      setState('idle');
      setFeedback('Wicket alerts disabled.');
    } catch (error) {
      setState('subscribed');
      setFeedback(
        error instanceof Error ? error.message : 'Could not disable wicket alerts right now.',
      );
    }
  }, []);

  if (state === 'loading' || state === 'unsupported' || state === 'unauthenticated') {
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
          Alerts Blocked
        </span>
      </StatusBadge>
    );
  }

  return (
    <div className="flex flex-col items-start gap-1 lg:items-end">
      {state === 'subscribed' ? (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => void handleUnsubscribe()}
          leftIcon={<Bell className="h-3.5 w-3.5 text-accent" aria-hidden="true" />}
        >
          Wicket Alerts On
        </Button>
      ) : (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={state === 'busy'}
          onClick={() => void handleSubscribe()}
          leftIcon={<Bell className="h-3.5 w-3.5" aria-hidden="true" />}
        >
          {state === 'busy' ? 'Updating...' : 'Wicket Alerts'}
        </Button>
      )}
      {feedback ? (
        <span role="status" className="text-[11px] text-ink-muted">
          {feedback}
        </span>
      ) : null}
    </div>
  );
}

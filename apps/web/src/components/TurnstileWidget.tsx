import { useEffect, useRef, useState } from 'react';

declare global {
  interface Window {
    turnstile?: {
      render: (
        container: HTMLElement,
        options: {
          sitekey: string;
          action?: string;
          theme?: 'light' | 'dark' | 'auto';
          appearance?: 'always' | 'execute' | 'interaction-only';
          callback?: (token: string) => void;
          'expired-callback'?: () => void;
          'error-callback'?: () => void;
        },
      ) => string;
      reset: (widgetId?: string) => void;
      remove: (widgetId?: string) => void;
    };
  }
}

const TURNSTILE_SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let scriptPromise: Promise<void> | null = null;

function ensureTurnstileScript(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.turnstile) return Promise.resolve();
  if (scriptPromise) return scriptPromise;

  scriptPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src^="https://challenges.cloudflare.com/turnstile/v0/api.js"]`);
    if (existing) {
      if (window.turnstile) {
        resolve();
        return;
      }
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('Failed to load Cloudflare Turnstile')), { once: true });
      return;
    }

    const s = document.createElement('script');
    s.src = TURNSTILE_SCRIPT_SRC;
    s.async = true;
    s.defer = true;
    s.onload = () => resolve();
    s.onerror = () => {
      scriptPromise = null;
      reject(new Error('Failed to load Cloudflare Turnstile'));
    };
    document.head.appendChild(s);
  });

  return scriptPromise;
}

export interface TurnstileWidgetProps {
  siteKey: string;
  action: string;
  theme?: 'light' | 'dark' | 'auto';
  appearance?: 'always' | 'interaction-only' | 'execute';
  resetKey?: number;
  onToken: (token: string) => void;
}

/**
 * Fast-loading explicit Cloudflare Turnstile widget.
 * Uses preconnect + singleton async script injection, explicit widget ID tracking,
 * zero layout shift skeleton, and clean single-use token resets on retries.
 */
export function TurnstileWidget({ siteKey, action, theme = 'auto', appearance = 'always', resetKey = 0, onToken }: TurnstileWidgetProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);
  const [ready, setReady] = useState(false);
  const [loadErr, setLoadErr] = useState(false);

  onTokenRef.current = onToken;

  useEffect(() => {
    if (!siteKey) return;
    let cancelled = false;
    setLoadErr(false);

    void ensureTurnstileScript()
      .then(() => {
        if (cancelled || !containerRef.current || !window.turnstile) return;
        containerRef.current.innerHTML = '';
        const id = window.turnstile.render(containerRef.current, {
          sitekey: siteKey,
          action,
          theme,
          appearance,
          callback: token => onTokenRef.current(token),
          'expired-callback': () => onTokenRef.current(''),
          'error-callback': () => onTokenRef.current(''),
        });
        widgetIdRef.current = id;
        setReady(true);
      })
      .catch(() => {
        if (!cancelled) setLoadErr(true);
      });

    return () => {
      cancelled = true;
      if (widgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {
          /* ignore */
        }
        widgetIdRef.current = null;
      }
    };
  }, [siteKey, action, theme, appearance]);

  // Reset single-use token whenever parent increments resetKey after a failed submission
  useEffect(() => {
    if (resetKey > 0 && widgetIdRef.current && window.turnstile) {
      try {
        window.turnstile.reset(widgetIdRef.current);
        onTokenRef.current('');
      } catch {
        /* ignore */
      }
    }
  }, [resetKey]);

  if (!siteKey) return null;

  return (
    <div style={{ minHeight: appearance === 'interaction-only' ? 0 : 65 }}>
      {!ready && !loadErr && appearance !== 'interaction-only' && (
        <div
          style={{
            height: 65,
            borderRadius: 8,
            border: '1px solid var(--border)',
            background: 'var(--surface-2)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 12,
            color: 'var(--text-3)',
          }}
        >
          Verifying security…
        </div>
      )}
      {loadErr && (
        <div style={{ fontSize: 12, color: 'var(--red)', padding: '6px 0' }}>
          Unable to load Cloudflare Turnstile. Check network or ad-blocker settings.
        </div>
      )}
      <div ref={containerRef} />
    </div>
  );
}

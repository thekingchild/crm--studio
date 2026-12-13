import type { UseQueryResult } from '@tanstack/react-query';
import { useId, useLayoutEffect, useRef, type ComponentProps, type ReactNode } from 'react';
import { ApiClientError } from '../lib/api.js';
import { EmptyState } from './ui.js';
import { useLocale } from './Localization.js';

type Read = Pick<UseQueryResult, 'status' | 'fetchStatus' | 'error' | 'isFetched' | 'refetch'>;

export function accessReason(error: unknown) {
  if (error instanceof ApiClientError) {
    if (error.status === 401) return 'Sign in again to continue.';
    if (error.status === 403) return 'Ask a workspace administrator to review your access.';
  }
}

// Keep the retry control mounted during a refetch, including after a failed initial read.
export function QueryState({ label, query, valid, children, group }: { label: string; query: Read; valid: boolean; children: ReactNode; group?: boolean }) {
  const { t } = useLocale();
  const region = useRef<HTMLElement>(null);
  const retryFocused = useRef(false);
  const denied = accessReason(query.error);
  const ready = query.status === 'success' && valid;
  const paused = query.fetchStatus === 'paused';
  const busy = query.fetchStatus !== 'idle';
  const retry = !ready && !denied && (query.status !== 'pending' || query.isFetched);

  useLayoutEffect(() => {
    if (!retry && retryFocused.current) {
      if (document.activeElement === document.body) region.current?.focus();
      retryFocused.current = false;
    }
  }, [retry]);

  return (
    <section className="query-state" role={group ? 'group' : undefined} aria-label={label} tabIndex={-1} ref={region}>
      {ready ? (
        children
      ) : (
        <div className="query-message">
          {denied ? (
            <p role="alert">
              {t('Access to {label} is restricted.', { label })} {t(denied)}
            </p>
          ) : paused ? (
            <p role="status">{t('Waiting for a connection to load {label}.', { label })}</p>
          ) : busy || query.status === 'pending' ? (
            <p role="status">{t('Loading {label}…', { label })}</p>
          ) : (
            <p role="alert">{t('Could not load {label}. Check your connection and try again.', { label })}</p>
          )}
          {retry && (
            <button
              className="btn btn-secondary btn-sm"
              type="button"
              aria-label={t('Retry loading {label}', { label })}
              aria-disabled={busy}
              onFocus={() => {
                retryFocused.current = true;
              }}
              onBlur={e => {
                if (e.relatedTarget) retryFocused.current = false;
              }}
              onClick={() => {
                if (!busy) void query.refetch({ cancelRefetch: false });
              }}
            >
              {t('Retry')}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

type Action = { label: string } & ({ href: string } | { onClick: () => void });

export function GuidedEmpty({ icon, title, text, action }: Omit<ComponentProps<typeof EmptyState>, 'action'> & { action?: Action }) {
  const classes = 'btn btn-secondary btn-sm';
  return (
    <div role="status">
      <EmptyState
        icon={icon}
        title={title}
        text={text}
        action={
          action &&
          ('href' in action ? (
            <a className={classes} href={action.href}>
              {action.label}
            </a>
          ) : (
            <button type="button" className={classes} onClick={action.onClick}>
              {action.label}
            </button>
          ))
        }
      />
    </div>
  );
}

export function FieldInput({ label, error, ...props }: ComponentProps<'input'> & { label: string; error?: string }) {
  const id = useId();
  return (
    <div className="field">
      <label className="label" htmlFor={id}>
        {label}
      </label>
      <input className="input" {...props} id={id} aria-invalid={error ? true : undefined} aria-describedby={error ? id + '-error' : undefined} />
      {error && (
        <span className="field-error" id={id + '-error'} role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

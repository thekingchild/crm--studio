import { useState, type FormEvent } from 'react';
import { assistantConnectionSchema, type AssistantStatus } from '@crm-studio/shared';
import { useLocale } from '../../components/Localization.js';
import { apiFetch, ApiClientError } from '../../lib/api.js';

export function AssistantProviderSettings({
  status,
  disabled,
  refresh,
}: {
  status: AssistantStatus;
  disabled: boolean;
  refresh: (status?: AssistantStatus) => void;
}) {
  const { t } = useLocale();
  const { connection } = status;
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = disabled || busy;
  // Keep the key out of query/mutation caches. Clear the field on every submission.
  async function save(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (pending) return;
    const form = event?.currentTarget;
    const data = form ? { provider: 'openai-compatible', ...Object.fromEntries(new FormData(form)) } : { provider: 'local' };
    if (form) form.querySelector<HTMLInputElement>('input[type=password]')!.value = '';
    const input = assistantConnectionSchema.safeParse(data);
    if (!input.success) {
      setError('Use a public HTTPS base URL and a valid model ID. Check the key for spaces.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const updated = await apiFetch<AssistantStatus>('/api/v1/assistant/provider', { method: 'PUT', body: JSON.stringify(input.data), redirect: 'error' });
      refresh(updated);
      setEditing(false);
    } catch (err) {
      refresh();
      if (err instanceof ApiClientError && err.code === 'ASSISTANT_LIMIT') setError('Daily review limit reached. Try again after midnight UTC.');
      else if (err instanceof ApiClientError && err.status === 400) setError('Use a public HTTPS base URL and a valid model ID. Check the key for spaces.');
      else
        setError(
          form ? 'Connection failed. Check the URL, model, API key and output limit parameter.' : 'Could not disconnect the model. Check the current settings.',
        );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label={t('Assistant provider')} className="col" style={{ gap: 10, overflowWrap: 'anywhere' }}>
      <strong>{t('Assistant provider')}</strong>
      <div role="status" className="col" style={{ gap: 4 }}>
        {connection ? (
          <>
            <strong>{connection.model}</strong>
            <span className="muted">
              {connection.baseUrl} · {t(connection.hasKey ? 'API key stored' : 'No API key')}
            </span>
          </>
        ) : (
          <span>
            {t('Local mock')} · {t('Local reviews are free and stay in this workspace.')}
          </span>
        )}
      </div>
      {(connection || editing) && (
        <p>
          {t('The model receives task facts or counts of activities, approved meetings and open actions. Record text, dates and names stay in the workspace.')}
        </p>
      )}
      {status.enabled && editing ? (
        <form className="col" style={{ gap: 10 }} autoComplete="off" onSubmit={event => void save(event)}>
          <strong>{t('OpenAI-compatible model')}</strong>
          <label className="field">
            <span className="label">{t('API base URL')}</span>
            <input
              className="input"
              type="url"
              name="baseUrl"
              defaultValue={connection?.baseUrl ?? 'https://api.openai.com/v1'}
              required
              maxLength={1024}
              disabled={pending}
              spellCheck={false}
            />
          </label>
          <span className="muted">{t('Use a trusted public HTTPS address. We append /chat/completions.')}</span>
          <label className="field">
            <span className="label">{t('Model ID')}</span>
            <input className="input" name="model" defaultValue={connection?.model} required maxLength={256} disabled={pending} spellCheck={false} />
          </label>
          <label className="field">
            <span className="label">{t('API key')}</span>
            <input className="input" name="apiKey" type="password" autoComplete="off" maxLength={4096} disabled={pending} />
          </label>
          <span className="muted">{t('Enter a fresh key each time. Leave blank only for a service without authentication.')}</span>
          <label className="field">
            <span className="label">{t('Output limit parameter')}</span>
            <select className="input" name="tokenParameter" defaultValue={connection?.tokenParameter ?? 'max_completion_tokens'} disabled={pending}>
              <option>max_completion_tokens</option>
              <option>max_tokens</option>
            </select>
          </label>
          <p className="muted">{t('The test uses a sample task and counts as one daily review. Your provider may charge for tests and reviews.')}</p>
          <div className="record-labels">
            <button type="submit" className="btn btn-primary" disabled={pending}>
              {t(busy ? 'Testing connection…' : 'Test and connect')}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={busy}
              onClick={() => {
                setEditing(false);
                setError('');
              }}
            >
              {t('Cancel')}
            </button>
          </div>
        </form>
      ) : (
        <div className="record-labels">
          {status.enabled && (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={pending}
              onClick={() => {
                setEditing(true);
                setError('');
              }}
            >
              {t(connection ? 'Change connection' : 'Connect a model')}
            </button>
          )}
          {connection && (
            <button type="button" className="btn btn-ghost" style={{ whiteSpace: 'normal', height: 'auto' }} disabled={pending} onClick={() => void save()}>
              {t('Disconnect and use local mock')}
            </button>
          )}
        </div>
      )}
      {error && <span role="alert">{t(error)}</span>}
    </section>
  );
}

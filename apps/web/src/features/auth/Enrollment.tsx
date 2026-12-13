import { useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { useMutation } from '@tanstack/react-query';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from './AuthContext.js';

export function Enrollment({ later }: { later: () => void }) {
  const { session, logout, refresh } = useAuth();
  const [code, setCode] = useState('');
  const [setup, setSetup] = useState<{ secret: string; otpAuthUri: string }>();
  const enroll = useMutation({
    mutationFn: async () => {
      if (!setup) {
        setSetup(await apiFetch('/api/v1/auth/2fa/setup', { method: 'POST' }));
        return;
      }
      await apiFetch('/api/v1/auth/2fa/confirm', { method: 'POST', body: JSON.stringify({ code }) });
      await refresh();
    },
    gcTime: 0,
  });
  const policy = session!.signIn!;
  return (
    <main style={{ height: '100dvh', overflow: 'auto', padding: 16 }}>
      <section className="panel col" style={{ maxWidth: 480, margin: '5vh auto', gap: 16, padding: 24 }}>
        <span className="muted">
          {session!.workspace.name} · {session!.user.name}
        </span>
        <h1>Set up an authenticator</h1>
        <div>
          {policy.enrollmentRequired
            ? 'Your role requires two-factor authentication before you can continue.'
            : 'Your role requires two-factor authentication by ' + new Date(policy.deadline).toLocaleString() + '.'}
        </div>
        <form
          className="col"
          style={{ gap: 14 }}
          onSubmit={e => {
            e.preventDefault();
            enroll.mutate();
          }}
        >
          {setup && (
            <>
              <div>Scan this QR code in your authenticator app or enter the setup key manually. Keep the key private.</div>
              <QRCodeSVG value={setup.otpAuthUri} size={178} marginSize={4} />
              <code style={{ userSelect: 'all', overflowWrap: 'anywhere' }}>{setup.secret}</code>
              <label>
                Six-digit code
                <input
                  autoFocus
                  required
                  autoComplete="one-time-code"
                  className="input"
                  inputMode="numeric"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  value={code}
                  onChange={e => setCode(e.target.value)}
                />
              </label>
              <span className="muted">Verification signs you out on other devices.</span>
            </>
          )}
          {enroll.error && <div role="alert">{enroll.error.message}</div>}
          <button className="btn btn-primary" disabled={enroll.isPending}>
            {setup ? 'Verify and continue' : 'Show setup key'}
          </button>
        </form>
        {!policy.enrollmentRequired && (
          <button className="btn btn-secondary" onClick={later} disabled={enroll.isPending}>
            Continue during grace period
          </button>
        )}
        <button className="btn btn-secondary" onClick={() => void logout()}>
          Sign out
        </button>
      </section>
    </main>
  );
}

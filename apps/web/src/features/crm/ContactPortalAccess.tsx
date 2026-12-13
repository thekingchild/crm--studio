import { useState } from 'react';
import { X, Mail } from 'lucide-react';
import { PORTAL_PERMISSION_KEYS, portalAccessPreview, type ContactDto, type PortalPermissionKey } from '@crm-studio/shared';
import { useEngagementMutations } from '../engagement/useEngagement.js';

const labels: Record<PortalPermissionKey, string> = {
  projects: 'Projects',
  invoices: 'Invoices & payments',
  credit_notes: 'Credit notes',
  tickets: 'Support tickets',
  proposals: 'Proposals',
  estimates: 'Estimates',
  contracts: 'Contracts',
  documents: 'Documents & files',
  approvals: 'Approvals & signing',
};
export function ContactPortalAccess({ contact, close }: { contact: ContactDto; close: () => void }) {
  const { configureContactPortal: save, generateContactMagicLink: invite } = useEngagementMutations();
  const preview = portalAccessPreview(contact);
  const [permissions, setPermissions] = useState(preview.suggested);
  const [enabled, setEnabled] = useState(contact.portalEnabled);
  const [password, setPassword] = useState('');
  const [revoke, setRevoke] = useState(false);
  const busy = save.isPending || invite.isPending;
  const changes = PORTAL_PERMISSION_KEYS.filter(key => (contact.portalEnabled && preview.current[key]) !== (enabled && permissions[key]));
  const modified = changes.length > 0 || enabled !== contact.portalEnabled || !!password;
  return (
    <div className="modal-wrap">
      <div className="scrim" onClick={() => !busy && close()} />
      <form
        className="modal fx-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="portal-access-title"
        onKeyDown={e => {
          if (e.key === 'Escape' && !busy) close();
        }}
        onSubmit={e => {
          e.preventDefault();
          if (busy) return;
          save.mutate(
            {
              contactId: contact.id,
              body: revoke
                ? { portalEnabled: false, revoke: true }
                : {
                    portalEnabled: enabled,
                    permissions,
                    ...(enabled && password ? { password } : {}),
                  },
            },
            { onSuccess: close },
          );
        }}
      >
        <div className="modal-h">
          <h2 id="portal-access-title">{revoke ? 'Revoke portal access?' : 'Client portal access'}</h2>
          <button type="button" className="ibtn ibtn-sm" aria-label="Close" disabled={busy} onClick={close}>
            <X size={15} />
          </button>
        </div>
        <div className="modal-b col" style={{ gap: 12 }}>
          <div style={{ overflowWrap: 'anywhere' }}>
            <strong>
              {contact.firstName} {contact.lastName}
            </strong>
            {contact.isPrimary ? ' · Primary contact' : ''}
            <div className="muted">{contact.email}</div>
          </div>
          {revoke ? (
            <p>
              This ends all sessions, cancels unused invitations and removes the password and permissions for this contact. Other contacts keep their access.
            </p>
          ) : (
            <>
              <label className="row" style={{ gap: 8, fontWeight: 600 }}>
                <input autoFocus type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} />
                Enable portal sign-in
              </label>
              {enabled && (
                <>
                  <div className="field">
                    <label className="label" htmlFor="portal-password">
                      New password (optional, at least 8 characters)
                    </label>
                    <input
                      id="portal-password"
                      autoComplete="new-password"
                      minLength={8}
                      maxLength={128}
                      className="input"
                      type="password"
                      value={password}
                      onChange={e => setPassword(e.target.value)}
                      placeholder={contact.hasPortalPassword ? 'Leave blank to keep current password' : 'Leave blank for email sign-in'}
                    />
                  </div>
                  <div
                    role="group"
                    aria-label="Contact permissions"
                    style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(155px,1fr))', gap: 6 }}
                  >
                    {PORTAL_PERMISSION_KEYS.map(key => (
                      <label key={key} className="row" style={{ gap: 6, fontSize: 13, padding: '8px', borderRadius: 6, background: 'var(--surface-2)' }}>
                        <input type="checkbox" checked={permissions[key]} onChange={e => setPermissions(prev => ({ ...prev, [key]: e.target.checked }))} />
                        {labels[key]}
                      </label>
                    ))}
                  </div>
                  <div className="muted" style={{ fontSize: 12 }}>
                    Documents allows shared project files and downloads. Approvals allows signing, accepting and declining. Both apply only to selected
                    sections. Statements need invoices and credit notes.
                  </div>
                </>
              )}
              <div className="panel" role="status" style={{ padding: 12, fontSize: 13, lineHeight: 1.5 }}>
                <strong>{preview.legacy ? 'Migration preview' : 'Access preview'}</strong>
                {preview.legacy && <div>Existing defaults are selected. Saving makes these permissions explicit.</div>}
                {!enabled ? (
                  <div>
                    {contact.portalEnabled
                      ? 'Suspending ends sessions and cancels sign-in links. The password and permissions are kept.'
                      : 'Sign-in is disabled.'}
                  </div>
                ) : (
                  <>
                    {changes.length ? (
                      changes.map(key => (
                        <div key={key}>
                          {permissions[key] ? 'Allow' : 'Remove'} · {labels[key]}
                        </div>
                      ))
                    ) : (
                      <div>{contact.portalEnabled ? 'No changes to section access.' : 'Profile only. Select permissions to share records.'}</div>
                    )}
                    {password && <div>Saving a password ends existing sessions.</div>}
                    {!contact.portalEnabled && <div>Save first, then reopen Portal Access to send an invitation.</div>}
                  </>
                )}
              </div>
              {contact.portalEnabled && enabled && (
                <>
                  <button type="button" className="btn btn-secondary btn-sm" disabled={busy || modified} onClick={() => invite.mutate(contact.id)}>
                    <Mail size={14} />
                    {invite.isPending ? 'Sending…' : 'Email one-time invitation'}
                  </button>
                  <span className="muted" role="status">
                    {modified
                      ? 'Save changes before sending an invitation.'
                      : invite.isSuccess
                        ? 'Invitation accepted for delivery. The link expires in 30 minutes.'
                        : 'The invitation expires in 30 minutes.'}
                  </span>
                </>
              )}
              {(contact.portalEnabled || contact.portalPermissions?.suspended) && (
                <button type="button" className="btn btn-secondary btn-sm" style={{ color: 'var(--red)' }} disabled={busy} onClick={() => setRevoke(true)}>
                  Revoke access…
                </button>
              )}
            </>
          )}
          {(invite.error || save.error) && (
            <div role="alert" style={{ color: 'var(--red)' }}>
              {(save.error ?? invite.error)?.message}
            </div>
          )}
        </div>
        <div className="modal-f" style={{ flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => (revoke ? setRevoke(false) : close())}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || (!revoke && !contact.portalEnabled && !enabled)}>
            {save.isPending
              ? 'Saving…'
              : revoke
                ? 'Confirm revocation'
                : !enabled
                  ? 'Suspend access'
                  : contact.portalPermissions?.suspended
                    ? 'Resume access'
                    : 'Save portal access'}
          </button>
        </div>
      </form>
    </div>
  );
}

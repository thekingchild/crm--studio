import { DocumentIntroduction } from '../../components/DocumentIntroduction.js';
import { Award, CheckCircle2, Download, ExternalLink, Fingerprint, MessageSquare, Printer, ShieldCheck } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { formatMoney, type PublicContractPayload } from '@crm-studio/shared';
import { SafeHtml } from '../../components/SafeHtml.js';
import { SignaturePad } from '../../components/SignaturePad.js';
import { apiFetch } from '../../lib/api.js';
import { toSameOriginApiUrl, workspaceMonogram } from '../../lib/publicUrl.js';

export function PublicContractPage({ token, demo = false }: { demo?: boolean; token: string }) {
  const [payload, setPayload] = useState<PublicContractPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [signerName, setSignerName] = useState('');
  const [signerEmail, setSignerEmail] = useState('');
  const [signerTitle, setSignerTitle] = useState('');
  const [sigType, setSigType] = useState<'drawn' | 'typed'>('drawn');
  const [sigData, setSigData] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const [cName, setCName] = useState('');
  const [cEmail, setCEmail] = useState('');
  const [cBody, setCBody] = useState('');

  async function load(track = true) {
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<PublicContractPayload>(`/api/v1/public/contract/${token}${track ? '' : '?track=0'}`);
      setPayload(data);
      setSignerEmail(prev => prev || data.customer.email);
      setCName(prev => prev || data.customer.companyName);
      setCEmail(prev => prev || data.customer.email);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Contract not found');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load(true);
  }, [token]);

  async function handleSign(e: FormEvent) {
    e.preventDefault();
    if (!payload) return;
    const finalSig = sigType === 'typed' ? sigData.trim() || signerName.trim() : sigData;
    if (!signerName.trim() || !signerEmail.trim() || !finalSig) {
      setBanner({ kind: 'err', text: 'Please enter your name, email, and provide a drawn or typed signature.' });
      return;
    }
    if (!agreed) {
      setBanner({ kind: 'err', text: 'Please confirm that you agree to be legally bound by this electronic signature.' });
      return;
    }
    setBusy(true);
    setBanner(null);
    try {
      await apiFetch(`/api/v1/public/contract/${token}/sign`, {
        method: 'POST',
        body: JSON.stringify({
          documentVersion: payload!.contract.pdfVersion,
          signerName: signerName.trim(),
          signerEmail: signerEmail.trim(),
          signerTitle: signerTitle.trim(),
          signatureType: sigType,
          signatureData: finalSig,
          agreedToTerms: true,
        }),
      });
      setBanner({ kind: 'ok', text: 'Contract electronically signed! Your auditable SHA-256 signature certificate PDF is ready.' });
      await load(false);
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Unable to sign contract' });
    } finally {
      setBusy(false);
    }
  }

  async function handleAddComment(e: FormEvent) {
    e.preventDefault();
    if (!cName.trim() || !cBody.trim()) return;
    setBusy(true);
    try {
      await apiFetch(`/api/v1/public/contract/${token}/comments`, {
        method: 'POST',
        body: JSON.stringify({ authorName: cName.trim(), authorEmail: cEmail.trim(), body: cBody.trim() }),
      });
      setCBody('');
      await load(false);
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Unable to post comment' });
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <div className="page" style={{ maxWidth: 880, margin: '40px auto' }}>
        <div className="panel" style={{ padding: 28 }}>
          <span className="muted">Loading contract…</span>
        </div>
      </div>
    );
  }

  if (error || !payload) {
    return (
      <div className="page" style={{ maxWidth: 680, margin: '48px auto' }}>
        <div className="panel" style={{ padding: 28 }}>
          <h2 style={{ marginTop: 0 }}>Contract unavailable</h2>
          <p className="muted">{error || 'This signing link may be invalid or revoked.'}</p>
        </div>
      </div>
    );
  }

  const { contract, workspace, customer, comments } = payload;
  const pdfUrl = toSameOriginApiUrl(payload.pdfUrl);
  const htmlUrl = toSameOriginApiUrl(payload.htmlUrl ?? `/api/v1/public/contract/${token}/html`);
  const certificatePdfUrl = payload.certificatePdfUrl ? toSameOriginApiUrl(payload.certificatePdfUrl) : null;
  const logoSrc = toSameOriginApiUrl(workspace.logoUrl);

  return (
    <div className="pub-ctr-shell" style={{ minHeight: '100vh', background: 'var(--bg)', padding: '20px 14px 64px' }}>
      <style>{`
        .pub-ctr-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-left: auto; }
        @media (max-width: 640px) {
          .pub-ctr-shell { padding: 12px 10px 48px !important; }
          .pub-ctr-actions { width: 100%; margin-left: 0; }
          .pub-ctr-actions > * { flex: 1 1 auto; justify-content: center; }
        }
        @media print { .pub-no-print { display: none !important; } }
      `}</style>
      <div style={{ maxWidth: 880, margin: '0 auto' }} className="col">
        <DocumentIntroduction
          sender={workspace.name}
          recipient={customer.companyName}
          kind="contract"
          number={contract.contractNumber}
          status={contract.status}
        />
        <div
          className="row pub-no-print"
          style={{
            marginBottom: 16,
            gap: 10,
            flexWrap: 'wrap',
            padding: '10px 14px',
            borderRadius: 12,
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            position: 'sticky',
            top: 10,
            zIndex: 20,
          }}
        >
          <div className="row" style={{ gap: 10 }}>
            {logoSrc ? (
              <img src={logoSrc} alt={workspace.name} style={{ maxHeight: 30, maxWidth: 120, objectFit: 'contain', display: 'block' }} />
            ) : (
              <span
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: 7,
                  background: workspace.brandColor || 'var(--accent)',
                  color: '#fff',
                  fontWeight: 700,
                  fontSize: 11.5,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {workspaceMonogram(workspace.name)}
              </span>
            )}
            <strong style={{ fontSize: 14.5 }}>{workspace.name}</strong>
            <span className="badge">{contract.status.replace('_', ' ').toUpperCase()}</span>
          </div>
          <div className="pub-ctr-actions">
            {payload.portalAccess?.documents !== false && (
              <>
                {' '}
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => window.print()}>
                  <Printer size={13} /> Print
                </button>
                <a className="btn btn-secondary btn-sm" href={htmlUrl} target="_blank" rel="noreferrer">
                  <ExternalLink size={13} /> Full Print View
                </a>
                <a className="btn btn-secondary btn-sm" href={pdfUrl} target="_blank" rel="noreferrer">
                  <Download size={13} /> Contract PDF
                </a>
                {certificatePdfUrl && (
                  <a className="btn btn-primary btn-sm" href={certificatePdfUrl} target="_blank" rel="noreferrer">
                    <Award size={13} /> Audit Certificate PDF
                  </a>
                )}
              </>
            )}
          </div>
        </div>

        {banner && (
          <div
            className="panel"
            style={{
              padding: '12px 16px',
              marginBottom: 14,
              borderColor: banner.kind === 'ok' ? 'var(--green)' : 'var(--red)',
              background: banner.kind === 'ok' ? 'rgba(61,142,95,0.08)' : 'rgba(178,60,48,0.08)',
            }}
          >
            {banner.text}
          </div>
        )}

        <div className="col" style={{ gap: 16 }}>
          <section className="panel" style={{ padding: 28, borderTop: `4px solid ${workspace.brandColor || '#4b5bd6'}` }}>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
              <div>
                {logoSrc && (
                  <div style={{ marginBottom: 10 }}>
                    <img
                      src={logoSrc}
                      alt={workspace.name}
                      style={{ maxHeight: 48, maxWidth: 190, width: 'auto', height: 'auto', objectFit: 'contain', display: 'block' }}
                    />
                  </div>
                )}
                <div className="muted" style={{ fontSize: 11.5, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                  {contract.contractType}
                </div>
                <h1 style={{ margin: '4px 0 6px', fontSize: 24 }}>{contract.title}</h1>
                <div className="muted" style={{ fontFamily: 'var(--mono)', fontSize: 12.5 }}>
                  {contract.contractNumber}
                </div>
              </div>
              <div style={{ textAlign: 'right', fontSize: 13 }}>
                <div>
                  <strong>{formatMoney(contract.valueMinor, contract.currency)}</strong>
                </div>
                <div className="muted">
                  Term: {contract.startDate} → {contract.endDate || 'Open-ended'}
                </div>
                <div className="muted">{contract.autoRenew ? 'Auto-renewing' : 'Fixed term'}</div>
              </div>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                gap: 12,
                marginTop: 18,
                padding: 14,
                borderRadius: 8,
                background: 'var(--surface-2)',
              }}
            >
              <div>
                <div className="muted" style={{ fontSize: 11, textTransform: 'uppercase' }}>
                  Provider
                </div>
                <strong>{workspace.name}</strong>
                {workspace.companyAddress && (
                  <div className="muted" style={{ fontSize: 12 }}>
                    {workspace.companyAddress}
                  </div>
                )}
              </div>
              <div>
                <div className="muted" style={{ fontSize: 11, textTransform: 'uppercase' }}>
                  Client Counterparty
                </div>
                <strong>{customer.companyName}</strong>
                {customer.email && (
                  <div className="muted" style={{ fontSize: 12 }}>
                    {customer.email}
                  </div>
                )}
              </div>
            </div>

            <SafeHtml style={{ marginTop: 22, fontSize: 14, lineHeight: 1.7 }} html={contract.resolvedBodyHtml} />

            {contract.terms && (
              <div style={{ marginTop: 20, padding: 14, borderRadius: 8, background: 'var(--surface-2)', fontSize: 13 }}>
                <div className="muted" style={{ fontSize: 11, textTransform: 'uppercase', marginBottom: 4 }}>
                  Additional Terms
                </div>
                <div style={{ whiteSpace: 'pre-wrap' }}>{contract.terms}</div>
              </div>
            )}

            <div className="row" style={{ marginTop: 20, paddingTop: 14, borderTop: '1px solid var(--border)', gap: 8, fontSize: 11.5 }}>
              <Fingerprint size={14} className="muted" />
              <span className="muted">Document SHA-256:</span>
              <code style={{ fontFamily: 'var(--mono)', wordBreak: 'break-all' }}>{contract.documentHash}</code>
            </div>
          </section>

          {/* Electronic Signature Section */}
          <section className="panel" style={{ padding: 24 }}>
            <h2 style={{ marginTop: 0, fontSize: 18 }}>Legal Electronic Signature</h2>
            {payload.integrity === 'mismatch' ? (
              <p role="alert">The content or signature no longer matches the stored fingerprint. Contact the sender before relying on this document.</p>
            ) : contract.signedAt ? (
              <div style={{ padding: 18, borderRadius: 10, border: '1.5px solid var(--green)', background: 'rgba(61,142,95,0.08)' }}>
                <div className="row" style={{ gap: 8, color: 'var(--green)', fontWeight: 700, marginBottom: 10 }}>
                  <ShieldCheck size={18} />{' '}
                  {payload.integrity === 'verified' ? 'Document and signer record match the saved fingerprints' : 'Electronically signed'}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 16 }}>
                  <div>
                    <div className="muted" style={{ fontSize: 11, textTransform: 'uppercase', marginBottom: 6 }}>
                      Client Signature
                    </div>
                    {contract.signatureType === 'drawn' && contract.signatureData?.startsWith('data:image/') ? (
                      <img src={contract.signatureData} alt="Client signature" style={{ maxHeight: 60, background: '#fff', padding: 6, borderRadius: 6 }} />
                    ) : (
                      <div style={{ fontFamily: 'Georgia, serif', fontStyle: 'italic', fontSize: 24 }}>{contract.signatureData}</div>
                    )}
                    <div style={{ marginTop: 6, fontSize: 13 }}>
                      <strong>{contract.signedByName}</strong>
                      {contract.signedByTitle ? ` · ${contract.signedByTitle}` : ''}
                    </div>
                    <div className="muted" style={{ fontSize: 12 }}>
                      {contract.signedByEmail} · Signed {contract.signedAt}
                    </div>
                    {contract.signedIp && (
                      <div className="muted" style={{ fontSize: 11.5, fontFamily: 'var(--mono)' }}>
                        IP: {contract.signedIp}
                      </div>
                    )}
                  </div>
                  {contract.countersignedAt && (
                    <div>
                      <div className="muted" style={{ fontSize: 11, textTransform: 'uppercase', marginBottom: 6 }}>
                        Provider Countersignature
                      </div>
                      {contract.countersignatureData?.startsWith('data:image/') ? (
                        <img
                          src={contract.countersignatureData}
                          alt="Countersignature"
                          style={{ maxHeight: 60, background: '#fff', padding: 6, borderRadius: 6 }}
                        />
                      ) : (
                        <div style={{ fontFamily: 'Georgia, serif', fontStyle: 'italic', fontSize: 24 }}>{contract.countersignatureData}</div>
                      )}
                      <div style={{ marginTop: 6, fontSize: 13 }}>
                        <strong>{contract.countersignedByName}</strong>
                        {contract.countersignedByTitle ? ` · ${contract.countersignedByTitle}` : ''}
                      </div>
                      <div className="muted" style={{ fontSize: 12 }}>
                        Countersigned {contract.countersignedAt}
                      </div>
                    </div>
                  )}
                </div>
                {contract.certificateHash && (
                  <div
                    className="muted"
                    style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--border)', fontSize: 11, fontFamily: 'var(--mono)' }}
                  >
                    Audit Certificate SHA-256: {contract.certificateHash}
                  </div>
                )}
              </div>
            ) : ['expired', 'terminated'].includes(contract.status) ? (
              <p>Closed for signature</p>
            ) : demo ? (
              <p className="muted">Demo preview · View and print only</p>
            ) : payload.portalAccess?.approvals === false ? (
              <p className="muted">Your contact has view-only access to this document.</p>
            ) : (
              <form className="col" style={{ gap: 14 }} onSubmit={handleSign}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 }}>
                  <div className="field">
                    <label className="label">Full Legal Name *</label>
                    <input className="input" value={signerName} onChange={e => setSignerName(e.target.value)} required />
                  </div>
                  <div className="field">
                    <label className="label">Email Address *</label>
                    <input className="input" type="email" value={signerEmail} onChange={e => setSignerEmail(e.target.value)} required />
                  </div>
                  <div className="field">
                    <label className="label">Title / Authority</label>
                    <input className="input" value={signerTitle} onChange={e => setSignerTitle(e.target.value)} placeholder="e.g. Chief Executive Officer" />
                  </div>
                </div>

                <SignaturePad
                  signatureType={sigType}
                  signatureData={sigData}
                  onChangeType={setSigType}
                  onChangeData={setSigData}
                  defaultTypedName={signerName}
                />

                <label className="row" style={{ gap: 8, fontSize: 13 }}>
                  <input type="checkbox" checked={agreed} onChange={e => setAgreed(e.target.checked)} />
                  <span>
                    I confirm that I am authorized to execute this agreement on behalf of <strong>{customer.companyName}</strong> and agree that my electronic
                    signature, timestamp, IP address, and document hash form a binding legal record.
                  </span>
                </label>

                <div>
                  <button type="submit" className="btn btn-primary" disabled={busy}>
                    <CheckCircle2 size={15} /> Sign Contract Electronically
                  </button>
                </div>
              </form>
            )}
          </section>

          {/* Comments */}
          <section className="panel" style={{ padding: 24 }}>
            <h3 style={{ marginTop: 0 }} className="row">
              <MessageSquare size={15} /> Contract Notes &amp; Questions ({comments.length})
            </h3>
            <div className="col" style={{ gap: 8, marginBottom: 14 }}>
              {comments.map(c => (
                <div key={c.id} style={{ padding: 10, borderRadius: 8, background: 'var(--surface-2)' }}>
                  <div className="row" style={{ fontSize: 12 }}>
                    <strong>{c.authorName}</strong>
                    <span className="sp" />
                    <span className="muted">{new Date(c.createdAt).toLocaleString()}</span>
                  </div>
                  <div style={{ marginTop: 4, fontSize: 13.5 }}>{c.body}</div>
                </div>
              ))}
            </div>
            {!demo && (
              <form onSubmit={handleAddComment} className="col" style={{ gap: 8 }}>
                <div className="row" style={{ gap: 8 }}>
                  <input className="input grow" placeholder="Your name" value={cName} onChange={e => setCName(e.target.value)} required />
                  <input className="input grow" type="email" placeholder="Your email" value={cEmail} onChange={e => setCEmail(e.target.value)} />
                </div>
                <textarea
                  className="input"
                  rows={2}
                  placeholder="Leave a question or redline note…"
                  value={cBody}
                  onChange={e => setCBody(e.target.value)}
                  required
                />
                <div>
                  <button type="submit" className="btn btn-secondary btn-sm" disabled={busy}>
                    Post note
                  </button>
                </div>
              </form>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

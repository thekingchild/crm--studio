import { DocumentIntroduction } from '../../components/DocumentIntroduction.js';
import { CheckCircle2, Download, ExternalLink, MessageSquare, Printer, XCircle } from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { computeDocumentTotals, formatMoney, type ProposalBlock, type PublicProposalPayload } from '@crm-studio/shared';
import { SafeHtml } from '../../components/SafeHtml.js';
import { SignaturePad } from '../../components/SignaturePad.js';
import { apiFetch } from '../../lib/api.js';
import { toSameOriginApiUrl, workspaceMonogram } from '../../lib/publicUrl.js';

export function PublicProposalPage({ token, demo = false }: { demo?: boolean; token: string }) {
  const [payload, setPayload] = useState<PublicProposalPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Interactive pricing selections: key = `${blockId}:${itemId}`
  const [selections, setSelections] = useState<Record<string, { isSelected: boolean; quantity: number }>>({});

  // Acceptance / decline state
  const [signerName, setSignerName] = useState('');
  const [signerEmail, setSignerEmail] = useState('');
  const [signerTitle, setSignerTitle] = useState('');
  const [sigType, setSigType] = useState<'drawn' | 'typed'>('drawn');
  const [sigData, setSigData] = useState('');
  const [showDecline, setShowDecline] = useState(false);
  const [declineReason, setDeclineReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Comments
  const [cName, setCName] = useState('');
  const [cEmail, setCEmail] = useState('');
  const [cBody, setCBody] = useState('');

  async function load(track = true) {
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<PublicProposalPayload>(`/api/v1/public/proposal/${token}${track ? '' : '?track=0'}`);
      setPayload(data);
      const initSel: Record<string, { isSelected: boolean; quantity: number }> = {};
      for (const b of data.resolvedBlocks) {
        if (b.type === 'pricing_table') {
          for (const it of b.items) {
            initSel[`${b.id}:${it.id}`] = { isSelected: it.isSelected !== false, quantity: it.quantity };
          }
        }
      }
      setSelections(initSel);
      setSignerEmail(prev => prev || data.customer.email);
      setCName(prev => prev || data.customer.companyName);
      setCEmail(prev => prev || data.customer.email);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Proposal not found');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load(true);
  }, [token]);

  const liveTotals = useMemo(() => {
    if (!payload) return null;
    const taxMap = new Map(payload.taxRates.map(t => [t.id, t]));
    const items = payload.resolvedBlocks.flatMap(b => {
      if (b.type !== 'pricing_table') return [];
      return b.items.map(it => {
        const sel = selections[`${b.id}:${it.id}`];
        return {
          quantity: sel?.quantity ?? it.quantity,
          unitPriceMinor: it.unitPriceMinor,
          discountBps: it.discountBps ?? 0,
          isOptional: it.isOptional ?? false,
          isSelected: it.isOptional ? (sel?.isSelected ?? it.isSelected ?? true) : true,
          taxes: (it.taxRateIds ?? [])
            .map(id => taxMap.get(id))
            .filter(Boolean)
            .map(t => ({
              name: t!.name,
              rateBps: t!.rateBps,
              isCompound: t!.taxType === 'compound',
              isWithholding: t!.taxType === 'withholding',
            })),
        };
      });
    });
    return computeDocumentTotals({
      items,
      discountType: payload.proposal.discountType,
      discountValue: payload.proposal.discountValue,
      discountTiming: payload.proposal.discountTiming,
      adjustmentMinor: payload.proposal.adjustmentMinor,
    });
  }, [payload, selections]);

  async function handleAccept(e: FormEvent) {
    e.preventDefault();
    if (!payload) return;
    const finalSig = sigType === 'typed' ? sigData.trim() || signerName.trim() : sigData;
    if (!signerName.trim() || !signerEmail.trim() || !finalSig) {
      setBanner({ kind: 'err', text: 'Please enter your name, email, and provide a drawn or typed signature.' });
      return;
    }
    setBusy(true);
    setBanner(null);
    try {
      const selectedPricingSelections = Object.entries(selections).map(([key, val]) => {
        const [blockId = '', itemId = ''] = key.split(':');
        return { blockId, itemId, isSelected: val.isSelected, quantity: val.quantity };
      });
      await apiFetch(`/api/v1/public/proposal/${token}/accept`, {
        method: 'POST',
        body: JSON.stringify({
          documentVersion: payload.proposal.pdfVersion,
          signerName: signerName.trim(),
          signerEmail: signerEmail.trim(),
          signerTitle: signerTitle.trim(),
          signatureType: sigType,
          signatureData: finalSig,
          selectedPricingSelections,
        }),
      });
      setBanner({ kind: 'ok', text: 'Proposal accepted and electronically signed! Thank you.' });
      await load(false);
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Unable to accept proposal' });
    } finally {
      setBusy(false);
    }
  }

  async function handleDecline(e: FormEvent) {
    e.preventDefault();
    if (!payload) return;
    setBusy(true);
    try {
      await apiFetch(`/api/v1/public/proposal/${token}/decline`, {
        method: 'POST',
        body: JSON.stringify({ reason: declineReason.trim(), documentVersion: payload.proposal.pdfVersion }),
      });
      setBanner({ kind: 'ok', text: 'Proposal marked as declined. Your feedback has been recorded.' });
      setShowDecline(false);
      await load(false);
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Unable to decline proposal' });
    } finally {
      setBusy(false);
    }
  }

  async function handleAddComment(e: FormEvent) {
    e.preventDefault();
    if (!cBody.trim() || !cName.trim()) return;
    setBusy(true);
    try {
      await apiFetch(`/api/v1/public/proposal/${token}/comments`, {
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
      <div className="page" style={{ maxWidth: 920, margin: '40px auto' }}>
        <div className="panel" style={{ padding: 28 }}>
          <span className="muted">Loading interactive proposal…</span>
        </div>
      </div>
    );
  }

  if (error || !payload) {
    return (
      <div className="page" style={{ maxWidth: 680, margin: '48px auto' }}>
        <div className="panel" style={{ padding: 28 }}>
          <h2 style={{ marginTop: 0 }}>Proposal unavailable</h2>
          <p className="muted">{error || 'This link may be invalid or expired.'}</p>
        </div>
      </div>
    );
  }

  const { proposal, resolvedBlocks, workspace, customer, comments } = payload;
  const pdfUrl = toSameOriginApiUrl(payload.pdfUrl);
  const htmlUrl = toSameOriginApiUrl(payload.htmlUrl ?? `/api/v1/public/proposal/${token}/html`);
  const logoSrc = toSameOriginApiUrl(workspace.logoUrl);
  const locked =
    demo || payload.portalAccess?.approvals === false || proposal.status === 'accepted' || proposal.status === 'converted' || proposal.status === 'declined';
  const totals = liveTotals ?? {
    subtotalMinor: proposal.subtotalMinor,
    discountMinor: proposal.discountMinor,
    taxTotalMinor: proposal.taxTotalMinor,
    totalMinor: proposal.totalMinor,
    taxBreakdown: proposal.taxBreakdown,
  };

  function renderBlock(block: ProposalBlock) {
    if (block.type === 'cover') {
      const accent = block.accentColor || workspace.brandColor || '#4b5bd6';
      return (
        <section key={block.id} className="panel pub-prop-card" style={{ padding: 28, borderTop: `5px solid ${accent}` }}>
          <div className="row" style={{ alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
            <div>
              {logoSrc && (
                <div style={{ marginBottom: 12 }}>
                  <img
                    src={logoSrc}
                    alt={workspace.name}
                    style={{ maxHeight: 52, maxWidth: 200, width: 'auto', height: 'auto', objectFit: 'contain', display: 'block' }}
                  />
                </div>
              )}
              <span className="badge" style={{ background: `${accent}18`, color: accent, borderColor: 'transparent', fontWeight: 700, marginBottom: 10 }}>
                {block.badgeText || 'PROPOSAL'}
              </span>
              <h1 style={{ margin: '6px 0 8px', fontSize: 28, letterSpacing: '-0.02em' }}>{block.title || proposal.title}</h1>
              {block.subtitle && (
                <p className="muted" style={{ margin: 0, fontSize: 15 }}>
                  {block.subtitle}
                </p>
              )}
            </div>
            <div style={{ textAlign: 'right', fontSize: 13 }}>
              <div style={{ fontFamily: 'var(--mono)', fontWeight: 600 }}>{proposal.proposalNumber}</div>
              <div className="muted">Issued: {proposal.issueDate}</div>
              <div className="muted">Valid until: {proposal.expiryDate}</div>
            </div>
          </div>
          {block.coverImageUrl && (
            <img
              src={block.coverImageUrl}
              alt=""
              style={{ width: '100%', maxHeight: 260, objectFit: 'cover', borderRadius: 10, marginTop: 18, display: 'block' }}
            />
          )}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
              gap: 14,
              marginTop: 20,
              paddingTop: 16,
              borderTop: '1px solid var(--border)',
            }}
          >
            <div>
              <div className="muted" style={{ fontSize: 11, textTransform: 'uppercase' }}>
                Prepared for
              </div>
              <strong>{block.preparedFor || customer.companyName}</strong>
            </div>
            <div>
              <div className="muted" style={{ fontSize: 11, textTransform: 'uppercase' }}>
                Prepared by
              </div>
              <strong>{block.preparedBy || workspace.name}</strong>
            </div>
            <div>
              <div className="muted" style={{ fontSize: 11, textTransform: 'uppercase' }}>
                Total Investment
              </div>
              <strong style={{ color: accent, fontSize: 16 }}>{formatMoney(totals.totalMinor, proposal.currency)}</strong>
            </div>
          </div>
        </section>
      );
    }

    if (block.type === 'rich_text' || block.type === 'terms') {
      return (
        <section key={block.id} className="panel" style={{ padding: 24 }}>
          {block.heading && <h2 style={{ marginTop: 0, fontSize: 18 }}>{block.heading}</h2>}
          <SafeHtml style={{ fontSize: 14, lineHeight: 1.65 }} html={block.html} />
        </section>
      );
    }

    if (block.type === 'pricing_table') {
      return (
        <section key={block.id} className="panel" style={{ padding: 24 }}>
          {block.heading && <h2 style={{ marginTop: 0, fontSize: 18 }}>{block.heading}</h2>}
          {block.description && (
            <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>
              {block.description}
            </p>
          )}
          <div style={{ overflowX: 'auto' }}>
            <table className="perm-t" style={{ minWidth: 620 }}>
              <thead>
                <tr>
                  <th style={{ textAlign: 'left', paddingLeft: 10 }}>Item</th>
                  <th style={{ textAlign: 'right' }}>Qty</th>
                  <th style={{ textAlign: 'right' }}>Unit Price</th>
                  <th style={{ textAlign: 'right', paddingRight: 10 }}>Line Total</th>
                </tr>
              </thead>
              <tbody>
                {block.items.map(it => {
                  const key = `${block.id}:${it.id}`;
                  const sel = selections[key] ?? { isSelected: it.isSelected !== false, quantity: it.quantity };
                  const excluded = it.isOptional && !sel.isSelected;
                  const lineMinor = Math.round(sel.quantity * it.unitPriceMinor);
                  return (
                    <tr key={it.id} style={{ opacity: excluded ? 0.5 : 1 }}>
                      <td style={{ paddingLeft: 10 }}>
                        <div className="row" style={{ gap: 8 }}>
                          {it.isOptional && (
                            <input
                              type="checkbox"
                              checked={sel.isSelected}
                              disabled={locked}
                              onChange={e => setSelections(prev => ({ ...prev, [key]: { ...sel, isSelected: e.target.checked } }))}
                            />
                          )}
                          <div>
                            <div style={{ fontWeight: 600 }}>
                              {it.name} {it.isOptional && <span className="badge">Optional</span>}
                            </div>
                            {it.description && (
                              <div className="muted" style={{ fontSize: 12 }}>
                                {it.description}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        {!locked && (it.allowQuantityChange || block.allowQuantityEdit) && !excluded ? (
                          <input
                            className="input"
                            type="number"
                            min={it.minQuantity ?? 1}
                            max={it.maxQuantity ?? 100}
                            value={sel.quantity}
                            onChange={e =>
                              setSelections(prev => ({
                                ...prev,
                                [key]: { ...sel, quantity: Math.max(it.minQuantity ?? 1, Number(e.target.value) || 1) },
                              }))
                            }
                            style={{ width: 68, textAlign: 'right', display: 'inline-block' }}
                          />
                        ) : (
                          <span>
                            {sel.quantity} {it.unit}
                          </span>
                        )}
                      </td>
                      <td style={{ textAlign: 'right' }}>{formatMoney(it.unitPriceMinor, proposal.currency)}</td>
                      <td style={{ textAlign: 'right', paddingRight: 10, fontWeight: 600 }}>{excluded ? '—' : formatMoney(lineMinor, proposal.currency)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      );
    }

    if (block.type === 'milestones') {
      return (
        <section key={block.id} className="panel" style={{ padding: 24 }}>
          {block.heading && <h2 style={{ marginTop: 0, fontSize: 18 }}>{block.heading}</h2>}
          <div className="col" style={{ gap: 10 }}>
            {block.items.map((m, i) => (
              <div key={m.id} className="row" style={{ gap: 12, padding: 12, borderRadius: 8, background: 'var(--surface-2)', alignItems: 'flex-start' }}>
                <div
                  style={{
                    width: 26,
                    height: 26,
                    borderRadius: '50%',
                    background: 'var(--accent)',
                    color: '#fff',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontWeight: 700,
                    fontSize: 12,
                    flexShrink: 0,
                  }}
                >
                  {i + 1}
                </div>
                <div className="grow">
                  <div className="row">
                    <strong>{m.title}</strong>
                    <span className="sp" />
                    <span className="badge">{m.durationLabel || m.dueDate || 'Milestone'}</span>
                  </div>
                  {m.description && (
                    <p className="muted" style={{ margin: '4px 0 0', fontSize: 13 }}>
                      {m.description}
                    </p>
                  )}
                  {m.deliverable && <div style={{ fontSize: 12, color: 'var(--accent)', marginTop: 4 }}>Deliverable: {m.deliverable}</div>}
                </div>
              </div>
            ))}
          </div>
        </section>
      );
    }

    if (block.type === 'image_gallery') {
      return (
        <section key={block.id} className="panel" style={{ padding: 24 }}>
          {block.heading && <h2 style={{ marginTop: 0, fontSize: 18 }}>{block.heading}</h2>}
          <div style={{ display: 'grid', gridTemplateColumns: `repeat(${block.columns ?? 2}, minmax(0, 1fr))`, gap: 12 }}>
            {block.images
              .filter(im => im.url)
              .map(im => (
                <figure key={im.id} style={{ margin: 0, border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }}>
                  <img src={im.url} alt={im.caption} style={{ width: '100%', height: 190, objectFit: 'cover', display: 'block' }} />
                  {im.caption && (
                    <figcaption className="muted" style={{ padding: '6px 10px', fontSize: 12 }}>
                      {im.caption}
                    </figcaption>
                  )}
                </figure>
              ))}
          </div>
        </section>
      );
    }

    return null;
  }

  return (
    <div className="pub-prop-shell" style={{ minHeight: '100vh', background: 'var(--bg)', padding: '20px 14px 64px' }}>
      <style>{`
        .pub-prop-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-left: auto; }
        @media (max-width: 640px) {
          .pub-prop-shell { padding: 12px 10px 48px !important; }
          .pub-prop-card { padding: 18px 14px !important; }
          .pub-prop-actions { width: 100%; margin-left: 0; }
          .pub-prop-actions > * { flex: 1 1 auto; justify-content: center; }
        }
        @media print { .pub-no-print { display: none !important; } }
      `}</style>
      <div style={{ maxWidth: 920, margin: '0 auto' }} className="col">
        <DocumentIntroduction
          sender={workspace.name}
          recipient={customer.companyName}
          kind="proposal"
          number={proposal.proposalNumber}
          status={proposal.status}
          date={proposal.expiryDate ?? undefined}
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
            <span className="badge">{proposal.status.toUpperCase()}</span>
          </div>
          <div className="pub-prop-actions">
            {payload.portalAccess?.documents !== false && (
              <>
                {' '}
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => window.print()}>
                  <Printer size={13} /> Print
                </button>
                <a className="btn btn-secondary btn-sm" href={htmlUrl} target="_blank" rel="noreferrer">
                  <ExternalLink size={13} /> Full Print View
                </a>
                <a className="btn btn-primary btn-sm" href={pdfUrl} target="_blank" rel="noreferrer">
                  <Download size={13} /> Download PDF
                </a>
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
          {resolvedBlocks.map(b => renderBlock(b))}

          {/* Summary Totals Card */}
          <section className="panel" style={{ padding: 20 }}>
            <div style={{ maxWidth: 320, marginLeft: 'auto' }} className="col">
              <div className="row" style={{ padding: '4px 0' }}>
                <span className="muted">Subtotal</span>
                <span className="sp" />
                <span>{formatMoney(totals.subtotalMinor, proposal.currency)}</span>
              </div>
              {totals.discountMinor > 0 && (
                <div className="row" style={{ padding: '4px 0' }}>
                  <span className="muted">Discount</span>
                  <span className="sp" />
                  <span>-{formatMoney(totals.discountMinor, proposal.currency)}</span>
                </div>
              )}
              {totals.taxBreakdown.map((t, i) => (
                <div key={i} className="row" style={{ padding: '4px 0' }}>
                  <span className="muted">{t.name}</span>
                  <span className="sp" />
                  <span>{formatMoney(t.amountMinor, proposal.currency)}</span>
                </div>
              ))}
              <div className="row" style={{ paddingTop: 10, marginTop: 8, borderTop: '1px solid var(--border-strong)', fontSize: 17, fontWeight: 700 }}>
                <span>Total Investment</span>
                <span className="sp" />
                <span style={{ color: 'var(--accent)' }}>{formatMoney(totals.totalMinor, proposal.currency)}</span>
              </div>
            </div>
          </section>

          {/* Acceptance & E-Signature Section */}
          <section className="panel" style={{ padding: 24 }}>
            <h2 style={{ marginTop: 0, fontSize: 18 }}>Acceptance &amp; Electronic Signature</h2>
            {proposal.status === 'accepted' || proposal.status === 'converted' ? (
              <div style={{ padding: 16, borderRadius: 10, border: '1.5px solid var(--green)', background: 'rgba(61,142,95,0.08)' }}>
                <div className="row" style={{ gap: 8, color: 'var(--green)', fontWeight: 700, marginBottom: 8 }}>
                  <CheckCircle2 size={18} /> Proposal Accepted &amp; Signed
                </div>
                {proposal.signatureType === 'drawn' && proposal.signatureData?.startsWith('data:image/') ? (
                  <img src={proposal.signatureData} alt="Signature" style={{ maxHeight: 64, background: '#fff', padding: 6, borderRadius: 6 }} />
                ) : (
                  <div style={{ fontFamily: 'Georgia, serif', fontStyle: 'italic', fontSize: 26 }}>{proposal.signatureData}</div>
                )}
                <div className="muted" style={{ fontSize: 12.5, marginTop: 8 }}>
                  Signed by <strong>{proposal.acceptedByName}</strong> ({proposal.acceptedByEmail}) on {proposal.acceptedAt}
                </div>
                {proposal.documentHash && (
                  <div className="muted" style={{ fontSize: 11, fontFamily: 'var(--mono)', marginTop: 4 }}>
                    SHA-256: {proposal.documentHash}
                  </div>
                )}
              </div>
            ) : proposal.status === 'declined' ? (
              <div style={{ padding: 16, borderRadius: 10, border: '1px solid var(--red)', background: 'rgba(178,60,48,0.08)' }}>
                <div className="row" style={{ gap: 8, color: 'var(--red)', fontWeight: 700 }}>
                  <XCircle size={18} /> Proposal Declined
                </div>
                {proposal.declineReason && (
                  <p className="muted" style={{ marginBottom: 0 }}>
                    {proposal.declineReason}
                  </p>
                )}
              </div>
            ) : demo ? (
              <p className="muted">Demo preview · View and print only</p>
            ) : payload.portalAccess?.approvals === false ? (
              <p className="muted">Your contact has view-only access to this document.</p>
            ) : (
              <form className="col" style={{ gap: 14 }} onSubmit={handleAccept}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 }}>
                  <div className="field">
                    <label className="label">Full Name *</label>
                    <input className="input" value={signerName} onChange={e => setSignerName(e.target.value)} required />
                  </div>
                  <div className="field">
                    <label className="label">Email *</label>
                    <input className="input" type="email" value={signerEmail} onChange={e => setSignerEmail(e.target.value)} required />
                  </div>
                  <div className="field">
                    <label className="label">Title / Role</label>
                    <input className="input" value={signerTitle} onChange={e => setSignerTitle(e.target.value)} placeholder="e.g. Managing Director" />
                  </div>
                </div>

                <SignaturePad
                  signatureType={sigType}
                  signatureData={sigData}
                  onChangeType={setSigType}
                  onChangeData={setSigData}
                  defaultTypedName={signerName}
                />

                <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
                  <button type="submit" className="btn btn-primary" disabled={busy}>
                    <CheckCircle2 size={15} /> Accept &amp; Sign Proposal ({formatMoney(totals.totalMinor, proposal.currency)})
                  </button>
                  <button type="button" className="btn btn-secondary" onClick={() => setShowDecline(v => !v)}>
                    Decline proposal
                  </button>
                </div>
              </form>
            )}

            {showDecline && !locked && (
              <form onSubmit={handleDecline} className="col" style={{ gap: 8, marginTop: 14, paddingTop: 14, borderTop: '1px solid var(--border)' }}>
                <label className="label">Reason for declining (optional)</label>
                <textarea className="input" rows={2} value={declineReason} onChange={e => setDeclineReason(e.target.value)} />
                <div>
                  <button type="submit" className="btn btn-secondary btn-sm" disabled={busy}>
                    Confirm decline
                  </button>
                </div>
              </form>
            )}
          </section>

          {/* Comments */}
          <section className="panel" style={{ padding: 24 }}>
            <h3 style={{ marginTop: 0 }} className="row">
              <MessageSquare size={15} /> Questions &amp; Comments ({comments.length})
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
                  placeholder="Ask a question about scope or pricing…"
                  value={cBody}
                  onChange={e => setCBody(e.target.value)}
                  required
                />
                <div>
                  <button type="submit" className="btn btn-secondary btn-sm" disabled={busy}>
                    Post comment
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

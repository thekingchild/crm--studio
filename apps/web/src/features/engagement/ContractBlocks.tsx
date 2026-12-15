import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { RichTextEditor } from '../../components/RichTextEditor.js';

const clauses = {
  'Scope of work': '<h2>Scope of work</h2><p>Services to be provided to {{customer.company_name}}</p><ul><li>Deliverables</li><li>Exclusions</li></ul>',
  Milestones: '<h2>Milestones and acceptance</h2><ol><li>Delivery date and deliverable</li><li>Review period and acceptance criteria</li></ol>',
  Payment: '<h2>Fees and payment</h2><p>Agreed value of services: {{contract.value}}</p><p>Payment schedule and due dates</p>',
  Confidentiality: '<h2>Confidentiality</h2><p>Information covered, permitted disclosures and duration</p>',
  Rights: '<h2>Ownership and licensing</h2><p>Rights transferred and materials excluded</p>',
  Term: '<h2>Term and termination</h2><p>{{contract.start_date}} to {{contract.end_date}}</p><p>Notice period and handover obligations</p>',
  'Rich text': '<p></p>',
};
// A semantic separator keeps existing templates, print output and merge fields compatible.
const divider = '<hr class="contract-break" />';
export function ContractBlocks({ value, onChange }: { value: string; onChange: (html: string) => void }) {
  const [blocks, setBlocks] = useState(() => value.split(/<hr class="contract-break"\s*\/?\s*>/i).map(html => ({ id: crypto.randomUUID(), html })));
  function save(next: typeof blocks) {
    setBlocks(next);
    onChange(next.map(block => block.html).join(divider));
  }
  function move(index: number, by: number) {
    const next = [...blocks];
    next.splice(index + by, 0, ...next.splice(index, 1));
    save(next);
  }
  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        <strong>Add block</strong>
        {Object.entries(clauses).map(([label, html]) => (
          <button key={label} type="button" className="btn btn-sm btn-secondary" onClick={() => save([...blocks, { id: crypto.randomUUID(), html }])}>
            <Plus size={13} />
            {label}
          </button>
        ))}
      </div>
      <small className="muted">Replace the prompts with the agreed terms. Signature fields appear automatically below the agreement.</small>
      {blocks.map((block, i) => (
        <section key={block.id} className="panel" style={{ padding: 12 }}>
          <div className="row" style={{ marginBottom: 8 }}>
            <strong>Section {i + 1}</strong>
            <span className="sp" />
            <button type="button" className="ibtn" title="Move up" disabled={!i} onClick={() => move(i, -1)}>
              <ArrowUp size={15} />
            </button>
            <button type="button" className="ibtn" title="Move down" disabled={i === blocks.length - 1} onClick={() => move(i, 1)}>
              <ArrowDown size={15} />
            </button>
            <button
              type="button"
              className="ibtn"
              title="Remove section"
              disabled={blocks.length === 1}
              onClick={() => {
                if (confirm('Remove section ' + (i + 1) + '?')) save(blocks.filter(b => b !== block));
              }}
            >
              <Trash2 size={15} />
            </button>
          </div>
          <RichTextEditor minHeight={130} value={block.html} onChange={html => save(blocks.map(b => (b.id === block.id ? { ...b, html } : b)))} />
        </section>
      ))}
    </div>
  );
}

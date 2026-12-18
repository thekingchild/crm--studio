import { createPortal } from 'react-dom';
import { useState } from 'react';
import { CircleHelp, BookOpen, Lightbulb, Search, X, ChevronRight } from 'lucide-react';
import { ModalSurface } from '../../components/ModalSurface.js';
import { teamGuides, customerGuides } from './guides.js';
import './help.css';

export function HelpCenter({ current, portal = false, inline = false }: { current: string; portal?: boolean; inline?: boolean }) {
  const [open, setOpen] = useState(false);
  const [query, search] = useState('');
  const [picked, select] = useState('');
  const index = portal ? customerGuides : teamGuides;
  const context = index.find(([key]) => key.split(' ').includes(current)) ?? index[0]!;
  const results = [context, ...index.filter(g => g !== context)].filter(g =>
    query
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .every(word => g.slice(1).join(' ').toLowerCase().includes(word)),
  );
  const guide = results.find(([key]) => key === picked) ?? results[0];
  const title = portal ? 'Portal help' : 'Workspace help';
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label={inline ? 'Help with ' + context[1] : title}
        title={title}
        className={'guide-open' + (inline ? ' guide-inline' : '')}
        onClick={() => {
          select('');
          search('');
          setOpen(true);
        }}
      >
        <CircleHelp size={16} />
        {!inline && <span>Help</span>}
      </button>
      {open &&
        createPortal(
          <ModalSurface className="guide" label={title} close={() => setOpen(false)}>
            <header>
              <BookOpen size={19} />
              <strong>{title}</strong>
              <button type="button" aria-label="Close help" className="ibtn" onClick={() => setOpen(false)}>
                <X size={17} />
              </button>
            </header>
            <label className="guide-search">
              <Search size={16} />
              <input
                data-initial-focus
                type="search"
                value={query}
                aria-label="Search help"
                placeholder={portal ? 'Search payments, tickets, contracts…' : 'Search reminders, posting accounts, approvals…'}
                onChange={e => {
                  search(e.target.value);
                  select('');
                }}
              />
            </label>
            {guide ? (
              <div className="guide-body">
                <nav aria-label="Help topics">
                  {results.map(g => (
                    <button key={g[0]} type="button" aria-current={guide === g ? 'true' : undefined} onClick={() => select(g[0])}>
                      {g[1]}
                      <ChevronRight size={14} />
                    </button>
                  ))}
                </nav>
                <article key={guide[0]} aria-live="polite">
                  <small>{guide === context ? 'On this page' : portal ? 'Customer guide' : 'Team guide'}</small>
                  <h2>{guide[1]}</h2>
                  <ol>
                    {guide.slice(2, 5).map(step => (
                      <li key={step}>{step}</li>
                    ))}
                  </ol>
                  <aside>
                    <Lightbulb size={17} />
                    {guide[5]}
                  </aside>
                </article>
              </div>
            ) : (
              <div role="status" className="guide-empty">
                No matching guide.{' '}
                <button type="button" className="link" onClick={() => search('')}>
                  Show all topics
                </button>
              </div>
            )}
          </ModalSurface>,
          document.body,
        )}
    </>
  );
}

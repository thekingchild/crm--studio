import { useId, useRef, useState } from 'react';

interface BoardItem {
  id: string;
  name: string;
  column: string;
}

// A stable toolbar trigger keeps focus even when the card moves to a new parent.
export function BoardMove({
  item,
  rows,
  columns,
  busy,
  move,
}: {
  item: string;
  rows: BoardItem[];
  columns: { id: string; name: string }[];
  busy: boolean;
  move: (id: string, column: string) => Promise<unknown>;
}) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [id, setId] = useState('');
  const [target, setTarget] = useState('');
  const [error, setError] = useState(false);
  const [message, setMessage] = useState('');
  const row = rows.find(r => r.id === id);
  const destination = columns.find(c => c.id === target);
  if (!rows.length || columns.length < 2) return null;
  async function submit() {
    if (!row || !destination || row.column === target || busy) return;
    setError(false);
    try {
      await move(row.id, target);
      setMessage(`${row.name} moved to ${destination.name}.`);
      dialog.current?.close();
    } catch {
      setError(true);
    }
  }
  return (
    <>
      <button
        className="btn btn-secondary btn-sm"
        type="button"
        aria-haspopup="dialog"
        onClick={() => {
          setId(rows[0]!.id);
          setTarget('');
          setError(false);
          setMessage('');
          dialog.current?.showModal();
        }}
      >
        Move {item}
      </button>
      <span className="board-move-status" role="status">
        {message}
      </span>
      <dialog
        ref={dialog}
        className="board-move"
        aria-labelledby={title}
        onCancel={e => {
          if (busy) e.preventDefault();
        }}
      >
        <form
          onSubmit={e => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="modal-h">
            <h2 id={title}>Move {item}</h2>
          </div>
          <div className="modal-b">
            <label className="field">
              Choose {item}
              <select
                className="input"
                disabled={busy}
                value={id}
                onChange={e => {
                  setId(e.target.value);
                  setTarget('');
                  setError(false);
                }}
              >
                {rows.map(r => (
                  <option key={r.id} value={r.id}>
                    {r.name} · {columns.find(c => c.id === r.column)?.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Move to
              <select className="input" disabled={busy} value={target} required onChange={e => setTarget(e.target.value)}>
                <option value="">Choose a column</option>
                {columns.map(c => (
                  <option key={c.id} value={c.id} disabled={c.id === row?.column}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            {!row && <p role="alert">This {item} is no longer available. Choose another.</p>}
            {error && <p role="alert">Could not move this {item}. Check your access and try again.</p>}
          </div>
          <div className="modal-f">
            <span className="sp" />
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => dialog.current?.close()}>
              Cancel
            </button>
            <button className="btn btn-primary" type="submit" disabled={!row || !destination || target === row.column || busy}>
              {busy ? 'Moving…' : 'Move'}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}

// Read-only backlog view. Run from any directory with Node. No dependencies or network.
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = new URL('./', import.meta.url);
const idPattern = /^[A-Z]+\d{2}$/;

export function loadTasks() {
  const tasks = new Map();
  for (const file of readdirSync(root)
    .filter(name => /^\d\d-.*\.md$/.test(name))
    .sort()) {
    const cards = readFileSync(new URL(file, root), 'utf8').split(/^### /m).slice(1);
    if (!cards.length) throw Error('No tasks in ' + file);
    for (const card of cards) {
      const [heading, line] = card.split(/\r?\n/).filter(Boolean);
      const [id, ...title] = heading.split(' ');
      if (!idPattern.test(id) || !title.length || !line?.startsWith('Needs ') || tasks.has(id)) throw Error('Invalid or duplicate task ' + heading);
      const needs = line === 'Needs none' ? [] : line.slice(6).split(' ');
      if (!/^- Verify /m.test(card)) throw Error('Missing verification for ' + id);
      tasks.set(id, { title: title.join(' '), file, needs });
    }
  }
  if (!tasks.size) throw Error('Empty roadmap');
  const visited = new Set();
  const path = new Set();
  function visit(id) {
    if (visited.has(id)) return;
    if (!tasks.has(id)) throw Error('Unknown dependency ' + id);
    if (path.has(id)) throw Error('Dependency cycle at ' + id);
    path.add(id);
    tasks.get(id).needs.forEach(visit);
    path.delete(id);
    visited.add(id);
  }
  tasks.forEach((_, id) => visit(id));
  return tasks;
}

export function plan(tasks, scope) {
  const fields = ['include', 'defer', 'blocked', 'done'];
  if (!scope || Object.keys(scope).some(k => !fields.includes(k)) || !Array.isArray(scope.include)) throw Error('Invalid scope fields');
  const { include, defer, blocked, done } = scope;
  const states = new Map();
  const checkId = id => {
    if (!tasks.has(id)) throw Error('Unknown task ' + id);
  };
  include.forEach(checkId);
  for (const field of fields.slice(1)) {
    const entries = scope[field];
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) throw Error('Expected an object for ' + field);
    for (const [id, note] of Object.entries(entries)) {
      checkId(id);
      if (states.has(id) || typeof note !== 'string' || !note.trim()) throw Error('Conflicting status or missing note for ' + id);
      states.set(id, field);
    }
  }
  for (const id of Object.keys(done)) {
    if (tasks.get(id).needs.some(dep => !done[dep])) throw Error('Missing completed prerequisite for ' + id);
  }
  const rows = new Map();
  function add(id) {
    if (rows.has(id)) return rows.get(id).status;
    const { needs, title, file } = tasks.get(id);
    let status, note;
    if (done[id]) [status, note] = ['DONE', done[id]];
    else if (defer[id]) [status, note] = ['DEFERRED', defer[id]];
    else if (blocked[id]) [status, note] = ['BLOCKED', blocked[id]];
    else {
      const open = needs.filter(dep => add(dep) !== 'DONE');
      const held = open.filter(dep => ['DEFERRED', 'BLOCKED', 'HELD'].includes(rows.get(dep).status));
      status = held.length ? 'HELD' : open.length ? 'WAITING' : 'READY';
      note = (held.length ? held : open).join(', ');
    }
    rows.set(id, { id, status, title, file, note });
    return status;
  }
  include.forEach(add);
  // A held goal must not start a second branch of work that only that goal needs.
  const visible = new Set();
  function show(id) {
    if (visible.has(id)) return;
    visible.add(id);
    const { status } = rows.get(id);
    for (const dep of tasks.get(id).needs) {
      if (status === 'READY' || status === 'WAITING' || (status === 'HELD' && ['HELD', 'DEFERRED', 'BLOCKED'].includes(rows.get(dep).status))) show(dep);
    }
  }
  include.forEach(show);
  return [...rows.values()].filter(row => visible.has(row.id));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const tasks = loadTasks();
  const arg = process.argv[2];
  if (arg === '--list') {
    for (const [id, task] of tasks) console.log(task.file, id, task.title, '· needs', task.needs.join(', ') || 'none');
  } else {
    const scope = JSON.parse(readFileSync(arg ?? new URL('scope.json', root), 'utf8'));
    const rows = plan(tasks, scope);
    for (const row of rows) console.log(row.status.padEnd(9), row.id, row.title, '·', row.file, row.note);
    for (const id of Object.keys(scope.defer)) if (!rows.some(r => r.id === id)) console.log('DEFERRED ', id, scope.defer[id]);
    console.log(
      'Ready now',
      rows
        .filter(r => r.status === 'READY')
        .map(r => r.id)
        .join(', ') || 'none',
    );
    console.log('Selected tasks and relevant prerequisites', rows.length, 'of', tasks.size);
  }
}

import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTasks, plan } from './plan.mjs';

const tasks = loadTasks();
const select = (include, changes = {}) => plan(tasks, { include, defer: {}, blocked: {}, done: {}, ...changes }).map(row => [row.id, row.status]);

test('all tasks are selectable with prerequisites before dependants', () => {
  const rows = select([...tasks.keys()]);
  assert.equal(rows.length, tasks.size);
  const seen = new Set();
  for (const [id] of rows) {
    assert.ok(tasks.get(id).needs.every(dep => seen.has(dep)));
    seen.add(id);
  }
});

test('installable mode waits for all four staff dashboard batches', () => {
  const dashboard = Array.from({ length: 12 }, (_, i) => 'DASH' + String(i + 1).padStart(2, '0'));
  const rows = select(['MOB01']);
  assert.deepEqual(
    rows.map(([id]) => id).filter(id => id.startsWith('DASH')),
    dashboard,
  );
  const done = Object.fromEntries(rows.filter(([id]) => id !== 'MOB01' && !dashboard.includes(id)).map(([id]) => [id, 'Existing checks passed']));
  for (const id of [...dashboard, 'MOB01']) {
    const work = new Map(select(['MOB01'], { done }));
    assert.equal(work.get(id), 'READY', id);
    if (id !== 'MOB01') assert.equal(work.get('MOB01'), 'WAITING');
    done[id] = 'Fixture passed';
  }
  for (const id of dashboard) {
    assert.equal(new Map(select(['MOB01'], { blocked: { [id]: 'Awaiting verification' } })).get('MOB01'), 'HELD', id);
  }
});

test('selecting one goal adds only its prerequisites and deduplicates them', () => {
  assert.deepEqual(select(['BAK05', 'BAK01']), [
    ['BAK01', 'READY'],
    ['BAK04', 'WAITING'],
    ['BAK05', 'WAITING'],
  ]);
  assert.deepEqual(select(['FIN02'], { done: { FIN01: 'Import fixture passed' } }), [
    ['FIN01', 'DONE'],
    ['FIN02', 'READY'],
  ]);
});

test('deferral takes precedence and propagates without holding unrelated work', () => {
  assert.deepEqual(select(['AUT03', 'AUT01', 'CRM02'], { defer: { AUT01: 'Next quarter' } }), [
    ['AUT01', 'DEFERRED'],
    ['AUT02', 'HELD'],
    ['AUT03', 'HELD'],
    ['CRM02', 'READY'],
  ]);
});

test('a held goal does not activate another branch unless independently selected', () => {
  const blocked = { FIN05: 'Awaiting approver policy' };
  assert.deepEqual(select(['AUT04'], { blocked }), [
    ['FIN05', 'BLOCKED'],
    ['AUT04', 'HELD'],
  ]);
  assert.ok(select(['AUT04', 'AUT02'], { blocked }).some(([id, state]) => id === 'AUT01' && state === 'READY'));
  assert.deepEqual(select([]), []);
});

test('rejects typos, missing evidence, inconsistent completion and conflicting statuses', () => {
  assert.throws(() => select(['TYPO00']), /Unknown task/);
  assert.throws(() => select([], { deferred: {} }), /Invalid scope/);
  assert.throws(() => select([], { done: { BAK01: '' } }), /missing note/);
  assert.throws(() => select([], { done: { FIN02: 'pass' } }), /prerequisite/);
  assert.throws(() => select([], { done: { CRM01: 'pass' }, defer: { CRM01: 'later' } }), /Conflicting/);
});

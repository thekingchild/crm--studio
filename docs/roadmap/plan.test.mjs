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

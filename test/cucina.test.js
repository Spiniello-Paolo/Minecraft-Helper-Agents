import test from 'node:test';
import assert from 'node:assert/strict';
import { planOvens, shelves } from '../agente/cucina.js';

const oven = (key, more = {}) => ({ key, input: null, fuel: { name: 'coal_block', count: 1 }, lit: false, ...more });
const chest = (key, items = [], size = 27) => ({ key, size, items: items.map(name => ({ name, count: 64 })) });

test('ogni carne ha il suo forno e non se ne inventa', () => {
  const plan = planOvens([oven(1), oven(2), oven(3), oven(4)], { beef: 20, mutton: 10 });
  const sum = k => plan.filter(p => p.kind === k).reduce((s, p) => s + p.n, 0);
  assert.equal(sum('beef'), 20);
  assert.equal(sum('mutton'), 10);
  assert.equal(new Set(plan.map(p => p.key)).size, plan.length);
});

test('un forno occupato riceve solo la stessa carne, fino a 64', () => {
  assert.deepEqual(planOvens([oven(1, { input: { name: 'beef', count: 60 } })], { beef: 20, chicken: 5 }).map(p => [p.kind, p.n]), [['beef', 4]]);
  assert.equal(planOvens([oven(1, { input: { name: 'beef', count: 5 } })], { chicken: 5 }).length, 0);
});

test('senza fuoco serve il carbone, altrimenti la carne resta a lui', () => {
  assert.equal(planOvens([oven(1, { fuel: null })], { beef: 20 }).length, 0);
  const [p] = planOvens([oven(1, { fuel: null })], { beef: 20, coal: 10 });
  assert.deepEqual([p.n, p.fuel, p.k], [20, 'coal', 3]);
});

test('roba simile nella stessa cassa, con qualunque numero di casse', () => {
  const a = chest('a', ['cooked_beef']), b = chest('b', ['leather']), c = chest('c');
  assert.equal(shelves('cooked_mutton', [b, c, a])[0].key, 'a');
  assert.equal(shelves('brown_wool', [a, c, b])[0].key, 'b');
  assert.equal(shelves('wheat', [a, b, c])[0].key, 'c');
  assert.equal(shelves('wheat', [a])[0].key, 'a');
  assert.equal(shelves('wheat', [chest('d', ['leather'], 1)]).length, 0);
});

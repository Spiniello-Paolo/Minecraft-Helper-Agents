import test from 'node:test';
import assert from 'node:assert/strict';
import { planHerd } from '../agente/stalla.js';

let id = 0;
const herd = (kind, n, more = {}) => Array.from({ length: n }, () => ({ id: ++id, kind, baby: false, named: false, ready: true, ...more }));

test('pochi animali: li nutre a coppie della stessa specie', () => {
  const { feed, cull, alone } = planHerd([...herd('cow', 3), ...herd('pig', 1)], 16);
  assert.deepEqual(feed.map(a => a.kind), ['cow', 'cow']);
  assert.equal(cull.length, 0);
  assert.deepEqual(alone, ['pig']);
});

test('non ne fa nascere più del massimo, contando i cuccioli', () => {
  assert.equal(planHerd([...herd('sheep', 8), ...herd('sheep', 7, { baby: true })], 16).feed.length, 2);
  assert.equal(planHerd([...herd('sheep', 8), ...herd('sheep', 8, { baby: true })], 16).feed.length, 0);
});

test('troppi: ne tiene metà, mai i cuccioli e mai quelli con un nome', () => {
  const pet = herd('chicken', 2, { named: true });
  const { cull, feed } = planHerd([...pet, ...herd('chicken', 14), ...herd('chicken', 5, { baby: true })], 16);
  assert.equal(cull.length, 8);
  assert.ok(cull.every(a => !a.baby && !a.named));
  assert.equal(feed.length, 0);
  assert.equal(planHerd(herd('cow', 5), 4).cull.length, 1);
  assert.equal(planHerd(herd('cow', 20, { named: true }), 16).cull.length, 0);
});

test('la parte da tenere si può cambiare', () => {
  assert.equal(planHerd(herd('cow', 16), 16, 0.7).cull.length, 4);
  assert.equal(planHerd(herd('cow', 16), 16).cull.length, 8);
});

test('chi ha mangiato da poco aspetta', () => {
  assert.equal(planHerd([...herd('cow', 1), ...herd('cow', 5, { ready: false })], 16).feed.length, 0);
});

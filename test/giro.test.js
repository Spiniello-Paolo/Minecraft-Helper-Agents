import test from 'node:test';
import assert from 'node:assert/strict';
import { addStop, depotFor, findStop } from '../agente/magazzino.js';

test('giro: aggiunge stanze lontane, non la stessa due volte', () => {
  const one = addStop([], [10, 60, 10]);
  assert.deepEqual(one, [[10, 60, 10]]);
  assert.equal(addStop(one, [12, 60, 11]), null);
  assert.equal(addStop(one, [10, 36, 10]).length, 2);
});

test('giro: toglie la stanza più vicina, se ce n\'è una', () => {
  const list = [[10, 60, 10], [10, 36, 10]];
  assert.equal(findStop(list, [11, 37, 9]), 1);
  assert.equal(findStop(list, [100, 60, 10]), -1);
  assert.equal(findStop([], [0, 0, 0]), -1);
});

test('due stanze una sopra l\'altra sono diverse', () => {
  assert.equal(addStop([[3, 68, 0]], [0, 64, 0]).length, 2);
  assert.equal(findStop([[3, 68, 0], [0, 64, 0]], [1, 64, 1]), 1);
});

test('la roba non va nelle casse di un allevatore', () => {
  const rooms = [[0, 64, 0], [3, 68, 0], [500, 64, 0]];
  assert.deepEqual(depotFor(rooms, [0, 64, 30], [[1, 64, 1]], 14), [3, 68, 0]);
  assert.deepEqual(depotFor(rooms, [0, 64, 30], [], 14), [0, 64, 0]);
  assert.equal(depotFor([[500, 64, 0]], [0, 64, 0]), null);
});

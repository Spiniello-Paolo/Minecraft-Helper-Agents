import test from 'node:test';
import assert from 'node:assert/strict';
import { readOrder } from '../agente/ordini.js';

const is = (text, ...words) => assert.deepEqual(readOrder(text), words);

test('il secondo bot, attaccato o staccato', () => {
  is('minatore2 torna', 'minatore2', 'torna');
  is('Minatore 2 torna', 'minatore2', 'torna');
  is('guardia 1 40 64 -25', 'guardia1', '40', '64', '-25');
  is('minatore 2 80 20 -15', 'minatore2', '80', '20', '-15');
  is('minatore 2 scava 80 20 -15', 'minatore2', 'scava', '80', '20', '-15');
});

test('le coordinate che iniziano con una cifra restano coordinate', () => {
  is('contadino 2 70 45', 'contadino', '2', '70', '45');
  is('guardia 5 64 -15 6', 'guardia', '5', '64', '-15', '6');
});

test('spazio dopo il meno e parole invertite', () => {
  is('magazziniere 90 20 - 25', 'magazziniere', '90', '20', '-25');
  is('stop contadino', 'contadino', 'stop');
  is('update tutti', 'tutti', 'update');
});

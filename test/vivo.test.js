import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createLive, verdict, lesson, over, grade, LIVE, TURN } from '../agente/vivo.js';
import { GENES } from '../agente/strategie.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-'));
let n = 0;
const file = () => path.join(dir, `${++n}.json`);
const turnOf = (coal, deaths = 0) => ({ ...lesson(), since: 0, got: { coal }, deaths });

test('i limiti dal vivo stanno dentro quelli della palestra', () => {
  for (const role in LIVE) for (const [k, [min, max]] of Object.entries(LIVE[role])) assert.ok(GENES[role][k] && min >= GENES[role][k][0] && max <= GENES[role][k][1], `${role} ${k}`);
});

test('decide solo quando la differenza è chiara', () => {
  assert.equal(verdict([10, 11], [20, 21]), null);
  assert.equal(verdict([10, 11, 10, 12], [20, 21, 19, 22]), 'si');
  assert.equal(verdict([20, 21, 19], [10, 11, 10]), 'no');
  assert.equal(verdict([10, 20, 12, 18], [11, 21, 12, 17]), null);
});

test('impara il valore migliore e lo ricorda', () => {
  const f = file(), genes = { vista: 12, bottino: 180 };
  const live = createLive(f, 'minatore', genes, () => 0.4); // vista: 12 -> 10
  assert.ok(genes.vista === 12 || genes.vista === 10);
  let text = null;
  for (let i = 0; i < 20 && !text; i++) text = live.done(turnOf((genes.vista === 10 ? 60 : 30) + i % 3), TURN);
  assert.match(text, /meglio 10 di 12/);
  const again = { vista: 12, bottino: 180 };
  createLive(f, 'minatore', again, () => 0.9);
  assert.equal(again.vista, 10);
});

test('una morte durante la prova la annulla', () => {
  const genes = { vista: 12, bottino: 180 };
  const live = createLive(file(), 'minatore', genes, () => 0.4);
  for (let i = 0; i < 10 && genes.vista === 12; i++) live.done(turnOf(30), TURN);
  assert.equal(genes.vista, 10);
  live.done(turnOf(90, 1), TURN);
  assert.match(live.status(), /Prove finite: 1.*Ancora niente/);
});

test('spento usa il valore di sempre', () => {
  const genes = { vista: 12, bottino: 180 };
  const live = createLive(file(), 'minatore', genes, () => 0.4);
  live.done(turnOf(30), TURN);
  live.set(false);
  assert.equal(genes.vista, 12);
  assert.equal(live.done(turnOf(30), TURN), null);
});

test('una guardia che non ha combattuto non ha finito il turno', () => {
  const t = { ...lesson(), since: 0 };
  assert.equal(over('guardia', t, TURN * 3), false);
  assert.equal(over('guardia', { ...t, kills: 4 }, TURN), true);
  assert.equal(over('minatore', t, TURN), true);
  assert.ok(grade('guardia', { ...t, kills: 5, hurt: 5 }) > grade('guardia', { ...t, kills: 5, hurt: 15 }));
});

test('allevatore: turni lunghi, conta quello che raccoglie', () => {
  const t = { ...lesson(), since: 0, got: { beef: 40, brown_wool: 10, dirt: 99 } };
  assert.equal(over('allevatore', t, 30 * 60_000), false);
  assert.equal(over('allevatore', t, 40 * 60_000), true);
  assert.equal(grade('allevatore', t, 40 * 60_000), 45 / 4);
});

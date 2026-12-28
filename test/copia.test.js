import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { boxAt, copyWorld, isOpen, lastWorld, replica, SPAN, volume } from '../agente/copia.js';
import { SAVES } from '../agente/percorsi.js';

test('copia un mondo senza toccarlo e senza il blocco', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copia-'));
  const world = path.join(dir, 'saves', 'uno'), to = path.join(dir, 'copia');
  fs.mkdirSync(world, { recursive: true });
  fs.writeFileSync(path.join(world, 'level.dat'), 'x');
  fs.writeFileSync(path.join(world, 'session.lock'), '');
  assert.equal(lastWorld(path.join(dir, 'saves')), world);
  assert.equal(isOpen(world), false);
  copyWorld(world, to);
  assert.deepEqual(fs.readdirSync(to), ['level.dat']);
  assert.equal(fs.readdirSync(world).length, 2);
  fs.rmSync(dir, { recursive: true });
  assert.throws(() => copyWorld(world, path.join(SAVES, 'qualunque')));
});

test('le repliche non si toccano, in qualunque posto sia la casa', () => {
  for (const c of [[0, 64, 0], [-900, -60, 5000], [70, 300, -30]]) {
    const all = [c, ...[0, 1, 2, 3].map(k => replica(c, k))].map(boxAt);
    all.forEach((a, i) => all.slice(i + 1).forEach(b => assert.ok(b.from[0] - a.to[0] > SPAN)));
    assert.ok(all.every(b => b.from[1] >= -64 && b.to[1] <= 319 && volume(b) < 400_000));
  }
});

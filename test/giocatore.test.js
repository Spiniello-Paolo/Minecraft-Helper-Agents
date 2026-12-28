import test from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'module';
import { Vec3 } from 'vec3';
import { createPlayer, CHARACTERS } from '../agente/giocatore.js';
const registry = createRequire(import.meta.url)('prismarine-registry')('1.21.11');

// Un mostro lontano da cui scappare: senza una pausa a ogni giro il programma si blocca per sempre
for (const character of Object.keys(CHARACTERS)) test(`il giocatore finto (${character}) non si incanta davanti a un mostro lontano`, async () => {
  let looks = 0, ticks = 0, player;
  const zombie = { name: 'zombie', type: 'hostile', kind: 'Hostile mobs', isValid: true, height: 1.9, position: new Vec3(12.5, 64, 0) };
  const bot = {
    registry, health: 1, food: 20, entity: { position: new Vec3(0, 64, 0) }, entities: {}, inventory: { items: () => [] },
    pathfinder: { setMovements() {}, setGoal() {} }, setControlState() {}, clearControlStates() {}, attack() {},
    look: async () => {}, lookAt: async () => {},
    nearestEntity: f => { if (++looks > 5000) player.stop(); return f(zombie) ? zombie : null; },
    waitForTicks: async () => { await new Promise(setImmediate); if (++ticks >= 50) player.stop(); }
  };
  player = createPlayer(bot, character);
  await player.play();
  assert.ok(ticks >= 50, `${looks} giri con solo ${ticks} pause`);
});

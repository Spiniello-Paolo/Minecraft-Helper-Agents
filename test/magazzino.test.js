import test from 'node:test';
import assert from 'node:assert/strict';
import { planShelves, categoryOf } from '../agente/magazzino.js';
import { report, fresh } from '../agente/resoconto.js';

const stack = (name, count = 64, max = 64) => ({ name, count, stack: max });
const chest = (n, items, size = 27) => ({ key: `${n},64,0`, pos: { x: n, y: 64, z: 0 }, size, items });
// Mette ogni pila dove dice il piano
function apply(chests, { allowed }) {
  const all = chests.flatMap(c => c.items);
  for (const c of chests) c.items = [];
  for (const i of all) chests.find(c => allowed.get(i.name).includes(c.key) && c.items.length < c.size).items.push(i);
}
const wrong = (chests, plan) => chests.flatMap(c => c.items.filter(i => !plan.allowed.get(i.name).includes(c.key))).length;

test('le categorie principali', () => {
  assert.equal(categoryOf('iron_pickaxe'), 'attrezzi e armi');
  assert.equal(categoryOf('raw_iron'), 'minerali');
  assert.equal(categoryOf('cobbled_deepslate'), 'pietra');
  assert.equal(categoryOf('oak_planks'), 'legno');
  assert.equal(categoryOf('gravel'), 'terra e piante');
});

test('dopo un giro il piano non sposta più niente', () => {
  const chests = [chest(0, [stack('cobblestone'), stack('gravel', 9), stack('coal')]), chest(2, [stack('oak_log'), stack('cobblestone')]), chest(4, [stack('bone', 3), stack('redstone')])];
  const plan = planShelves(chests);
  apply(chests, plan);
  assert.equal(wrong(chests, planShelves(chests, Object.fromEntries(plan.labels))), 0);
});

test('più categorie che casse: il piano è lo stesso anche con un oggetto in mano', () => {
  const chests = [chest(0, [stack('cobblestone'), stack('gravel', 9)]), chest(2, [stack('jungle_planks', 1), stack('redstone')])];
  const before = planShelves(chests);
  const saved = Object.fromEntries(before.labels);
  const [inHand] = chests[0].items.splice(1, 1);
  assert.deepEqual([...planShelves(chests, saved, [inHand]).labels], [...before.labels]);
});

test('la pietra che non entra nella sua cassa trova posto altrove', () => {
  const chests = [chest(0, Array.from({ length: 27 }, () => stack('cobblestone'))), chest(2, [stack('tuff'), stack('coal')])];
  const { allowed } = planShelves(chests);
  for (const [name, list] of allowed) assert.ok(list.length, `${name} senza cassa`);
});

test("l'aggiornamento avvisa solo quando serve", () => {
  const t = { ...fresh(), since: Date.now() - 15 * 60_000 };
  assert.match(report('minatore', t, { pos: '(0, 0, 0)', tool: false }), /ATTENZIONE: non ho scavato niente; sono senza piccone/);
  assert.doesNotMatch(report('contadino', { ...t, got: { wheat: 5 } }, { tool: true }), /ATTENZIONE/);
});

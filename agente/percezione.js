// Trasforma il mondo in testo: è tutto ciò che il modello "vede".

const INTERESTING = /(_log$|_ore$|^stone$|^crafting_table$|furnace$|^chest$|_bed$|^water$|^lava$|^obsidian$|^sugar_cane$|^wheat$|^potatoes$|^carrots$|^sweet_berry_bush$|^gravel$|^sand$|^ancient_debris$|portal)/;

export const isHostile = e =>
  (e.type === 'hostile' || e.kind === 'Hostile mobs') && !/enderman|zombified_piglin/.test(e.name || '');

export function countItems(bot) {
  const out = {};
  for (const i of bot.inventory.items()) out[i.name] = (out[i.name] || 0) + i.count;
  return out;
}

function direction(from, to) {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const ns = dz < -2 ? 'north' : dz > 2 ? 'south' : '';
  const ew = dx < -2 ? 'west' : dx > 2 ? 'east' : '';
  return [ns, ew].filter(Boolean).join('-') || 'here';
}

function nearbyBlocks(bot) {
  const ids = bot.registry.blocksArray.filter(b => INTERESTING.test(b.name)).map(b => b.id);
  const me = bot.entity.position;
  const seen = {};
  // findBlocks restituisce i risultati dal più vicino al più lontano
  for (const p of bot.findBlocks({ matching: ids, maxDistance: 32, count: 400 })) {
    const name = bot.blockAt(p)?.name;
    if (!name) continue;
    if (seen[name]) seen[name].n++;
    else seen[name] = { n: 1, text: `nearest ${Math.round(me.distanceTo(p))}m ${direction(me, p)}, y=${p.y}` };
  }
  return Object.entries(seen).map(([k, v]) => `${k} x${v.n} (${v.text})`);
}

function nearbyEntities(bot) {
  const me = bot.entity.position;
  return Object.values(bot.entities)
    .filter(e => e !== bot.entity && e.position && e.name && me.distanceTo(e.position) < 24)
    .sort((a, b) => me.distanceTo(a.position) - me.distanceTo(b.position))
    .slice(0, 10)
    .map(e => `${e.username || e.name}${isHostile(e) ? ' [HOSTILE]' : ''} ${Math.round(me.distanceTo(e.position))}m ${direction(me, e.position)}`);
}

export function describe(bot) {
  const p = bot.entity.position.floored();
  const inv = Object.entries(countItems(bot)).map(([k, v]) => `${k} x${v}`);
  const armor = [5, 6, 7, 8].map(s => bot.inventory.slots[s]?.name).filter(Boolean);
  const list = (a, none) => (a.length ? a.join('; ') : none);
  const t = bot.time?.timeOfDay ?? 0;
  return [
    `Health ${Math.round(bot.health)}/20, food ${bot.food}/20`,
    `Position x=${p.x} y=${p.y} z=${p.z}, dimension ${bot.game.dimension}`,
    `Time: ${t < 12000 ? 'day' : t < 13000 ? 'sunset' : t < 23000 ? 'NIGHT (hostile mobs spawn: on the surface use sleep or shelter, or mine underground)' : 'sunrise'}`,
    `Holding: ${bot.heldItem?.name || 'nothing'}. Armor worn: ${list(armor, 'none')}`,
    `Inventory (${bot.inventory.emptySlotCount()} free slots): ${list(inv, 'EMPTY')}`,
    `Blocks within 32m: ${list(nearbyBlocks(bot), 'nothing useful, explore')}`,
    `Entities within 24m: ${list(nearbyEntities(bot), 'none')}`
  ].join('\n');
}

// Traguardi oggettivi, verificati da inventario e dimensione e non dalle parole del modello.
export const MILESTONES = [
  ['wood', /_log$/], ['crafting table', /^crafting_table$/], ['wooden pickaxe', /^wooden_pickaxe$/],
  ['cobblestone', /^cobblestone$|^cobbled_deepslate$/], ['stone pickaxe', /^stone_pickaxe$/],
  ['furnace', /^furnace$/], ['coal or charcoal', /^(char)?coal$/], ['raw iron', /^raw_iron$/],
  ['iron ingot', /^iron_ingot$/], ['iron pickaxe', /^iron_pickaxe$/], ['bucket', /bucket$/],
  ['diamond', /^diamond$/], ['diamond pickaxe', /^diamond_pickaxe$/], ['obsidian', /^obsidian$/],
  ['entered the Nether', /^dimension:.*nether/], ['blaze rod', /^blaze_rod$/], ['ender eye', /^ender_eye$/]
];

export function newMilestones(bot, done) {
  const names = [...Object.keys(countItems(bot)), `dimension:${bot.game.dimension}`];
  return MILESTONES.filter(([m, re]) => !done.includes(m) && names.some(n => re.test(n))).map(([m]) => m);
}

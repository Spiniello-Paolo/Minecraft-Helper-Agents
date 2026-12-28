import pkg from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { countItems } from './percezione.js';

const { Movements, goals } = pkg;
const TIERS = ['wooden', 'golden', 'stone', 'copper', 'iron', 'diamond', 'netherite'];
const tier = name => TIERS.findIndex(t => name.startsWith(t));

const str = description => ({ type: 'string', description });
const int = description => ({ type: 'integer', description });

// Ogni abilità: descrizione per il modello, parametri, tempo massimo, codice.
// run(args, signal) restituisce una frase con il risultato REALE o lancia un errore spiegato.
export function createSkills(bot, control = {}) {
  const moves = new Movements(bot);
  for (const n of ['crafting_table', 'furnace', 'chest']) moves.blocksCantBreak.add(bot.registry.blocksByName[n].id);
  bot.pathfinder.setMovements(moves);

  const clean = s => String(s || '').trim().toLowerCase().replace(/^minecraft:/, '').replace(/\s+/g, '_');
  // "sword_wood" -> suggerisce wooden_sword
  function similar(name, all) {
    const words = name.split('_').map(w => ({ wood: 'wooden', gold: 'golden' }[w] || w).replace(/s$/, ''));
    const score = n => words.filter(w => w.length > 2 && n.includes(w)).length;
    const best = all.map(n => [n, score(n)]).filter(([, k]) => k > 0)
      .sort((a, b) => b[1] - a[1] || a[0].length - b[0].length).slice(0, 5).map(([n]) => n);
    return best.length ? ` Did you mean: ${best.join(', ')}?` : ' Use exact Minecraft ids.';
  }
  const amount = (v, def, max) => Math.min(max, Math.max(1, Math.round(Number(v)) || def));
  const findItem = test => bot.inventory.items().find(i => (test instanceof RegExp ? test.test(i.name) : i.name === test));
  const goTo = goal => bot.pathfinder.goto(goal);
  const near = (p, r) => new goals.GoalNear(p.x, p.y, p.z, r);

  function gained(before) {
    const after = countItems(bot);
    const diff = Object.keys({ ...before, ...after })
      .map(k => [k, (after[k] || 0) - (before[k] || 0)])
      .filter(([, d]) => d !== 0)
      .map(([k, d]) => `${d > 0 ? '+' : ''}${d} ${k}`);
    return diff.length ? `Inventory change: ${diff.join(', ')}.` : 'Inventory did not change.';
  }

  // "log" -> tutti i tronchi, "iron_ore" -> anche deepslate_iron_ore
  function blockIds(name) {
    const all = bot.registry.blocksArray;
    let found = [];
    if (/^(log|wood|tree|logs)$/.test(name)) found = all.filter(b => /_log$/.test(b.name) && !b.name.startsWith('stripped'));
    else if (name === 'cobblestone') found = all.filter(b => b.name === 'cobblestone' || b.name === 'stone');
    else found = all.filter(b => b.name === name || b.name === `deepslate_${name}`);
    if (!found.length) throw new Error(`Unknown block "${name}".${similar(name, all.map(b => b.name))}`);
    return found.map(b => b.id);
  }

  async function equipToolFor(block) {
    const allowed = block.harvestTools;
    if (allowed) {
      const usable = bot.inventory.items().filter(i => allowed[i.type]);
      if (!usable.length) {
        const cheapest = Object.keys(allowed).map(id => bot.registry.items[id]?.name).filter(Boolean)
          .sort((a, b) => tier(a) - tier(b)).filter(n => !n.startsWith('golden'))[0];
        throw new Error(`Mining ${block.name} needs at least a ${cheapest}, which you do not have. Craft it first.`);
      }
    }
    const tool = bot.pathfinder.bestHarvestTool(block);
    if (tool) await bot.equip(tool, 'hand');
  }

  const JUNK = /^(snowball|egg|brown_egg|blue_egg|wheat_seeds|rotten_flesh|leaf_litter|poisonous_potato|andesite|diorite|granite|tuff)$|_sapling$/;
  const isJunk = e => { try { return JUNK.test(e.getDroppedItem()?.name || ''); } catch { return false; } };

  // Con l'inventario pieno non si raccoglie più nulla
  async function dropJunk() {
    if (bot.inventory.emptySlotCount() > 4) return;
    for (const i of bot.inventory.items().filter(i => JUNK.test(i.name))) await bot.tossStack(i);
    const spare = bot.inventory.items().filter(i => /^(dirt|cobblestone|cobbled_deepslate|gravel)$/.test(i.name) && i.count >= 32).slice(2);
    for (const i of spare) await bot.tossStack(i);
  }

  async function pickUpDrops(signal) {
    await bot.waitForTicks(8);
    for (let i = 0; i < 6 && !signal.aborted; i++) {
      const drop = bot.nearestEntity(e => e.name === 'item' && !isJunk(e) && e.position.distanceTo(bot.entity.position) < 7);
      if (!drop) return;
      try { await goTo(near(drop.position, 0)); } catch { return; }
      await bot.waitForTicks(6);
      if (drop.isValid) return; // irraggiungibile o inventario pieno
    }
  }

  // Appoggia un blocco dell'inventario in un punto libero vicino al bot
  async function placeNearby(name) {
    const item = findItem(name);
    if (!item) throw new Error(`You have no ${name} in the inventory. Craft or collect it first.`);
    const me = bot.entity.position.floored();
    const spots = [];
    for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) for (let y = -1; y <= 1; y++) {
      if (Math.abs(x) + Math.abs(z) > 0) spots.push(me.offset(x, y, z));
    }
    spots.sort((a, b) => a.distanceTo(me) - b.distanceTo(me));
    const free = p => { const b = bot.blockAt(p); return b && /^(air|cave_air|short_grass|grass|snow)$/.test(b.name); };
    const usable = /crafting_table|furnace|chest|_door$|_bed$|trapdoor|barrel|anvil/; // un clic li apre
    const solid = p => { const b = bot.blockAt(p); return b?.boundingBox === 'block' && !usable.test(b.name); };

    let spot = spots.find(p => free(p) && solid(p.offset(0, -1, 0)));
    if (!spot) { // siamo in un cunicolo: scava una nicchia
      spot = spots.find(p => p.y === me.y && Math.abs(p.x - me.x) + Math.abs(p.z - me.z) === 1 &&
        solid(p) && solid(p.offset(0, -1, 0)) && bot.blockAt(p).diggable);
      if (!spot) throw new Error(`No free spot to place ${name} here. Move elsewhere.`);
      await equipToolFor(bot.blockAt(spot));
      await bot.dig(bot.blockAt(spot));
    } else if (!/air/.test(bot.blockAt(spot).name)) {
      await bot.dig(bot.blockAt(spot));
    }
    await bot.equip(findItem(name), 'hand');
    await bot.placeBlock(bot.blockAt(spot.offset(0, -1, 0)), new Vec3(0, 1, 0));
    await bot.waitForTicks(5);
    return bot.blockAt(spot);
  }

  // Trova una postazione vicina, altrimenti piazza quella che hai in inventario
  async function station(name, signal = { aborted: false }, depth = 0) {
    let block = bot.findBlock({ matching: bot.registry.blocksByName[name].id, maxDistance: 24 });
    if (block) {
      try {
        await goTo(near(block.position, 2));
        return bot.blockAt(block.position);
      } catch (e) {
        if (!findItem(name)) throw new Error(`There is a ${name} nearby but it is unreachable (${e.message}).`);
      }
    }
    if (!findItem(name) && depth < 3) await craftItem(name, 1, signal, depth + 1).catch(() => {}); // se ho i materiali
    if (!findItem(name)) throw new Error(`This needs a ${name}: none within 24m and none in inventory. Craft a ${name} first.`);
    return placeNearby(name);
  }

  function missingFor(recipe, times) {
    const have = countItems(bot);
    return recipe.delta.filter(d => d.count < 0).map(d => {
      const name = bot.registry.items[d.id].name;
      return { name, lack: -d.count * times - (have[name] || 0) };
    }).filter(m => m.lack > 0);
  }

  // Le varianti sono equivalenti: non suggerire al modello un legno che non ha intorno
  const generic = n => /_planks$/.test(n) ? 'planks (any wood)' : /_(log|wood|stem|hyphae)$|bamboo_block/.test(n) ? 'log (any wood)'
    : /^(cobbled_deepslate|blackstone)$/.test(n) ? 'cobblestone' : n;
  const total = ms => ms.reduce((s, m) => s + m.lack, 0);

  // --- Portale del Nether: 4x5 senza angoli = 10 ossidiana, più 3 blocchi d'appoggio ---
  // [colonna, altezza, materiale, blocco a cui si appoggia]
  const FRAME = [
    [1, 0, 'O', 'down'], [2, 0, 'O', 'down'], [0, 0, 'S', 'down'], [3, 0, 'S', 'down'],
    [0, 1, 'O', 'down'], [0, 2, 'O', 'down'], [0, 3, 'O', 'down'],
    [3, 1, 'O', 'down'], [3, 2, 'O', 'down'], [3, 3, 'O', 'down'],
    [0, 4, 'S', 'down'], [1, 4, 'O', 'side'], [2, 4, 'O', 'side']
  ];
  const SUPPORT = /^(cobblestone|cobbled_deepslate|dirt|netherrack)$/;
  let portalSite = null; // se si interrompe, la volta dopo riprende da qui

  function findPortalSite() {
    const me = bot.entity.position.floored();
    const open = p => /^(air|cave_air)$/.test(bot.blockAt(p)?.name || '');
    const solid = p => bot.blockAt(p)?.boundingBox === 'block';
    const sites = [];
    for (let x = -8; x <= 8; x++) for (let z = -8; z <= 8; z++) for (let y = -2; y <= 2; y++) {
      for (const [along, front] of [[new Vec3(1, 0, 0), new Vec3(0, 0, 1)], [new Vec3(0, 0, 1), new Vec3(1, 0, 0)]]) {
        sites.push({ origin: me.offset(x, y, z), along, front });
      }
    }
    sites.sort((a, b) => a.origin.distanceTo(me) - b.origin.distanceTo(me));
    return sites.find(({ origin, along, front }) => {
      for (let c = 0; c < 4; c++) for (let f = 0; f <= 2; f++) {
        const p = origin.plus(along.scaled(c)).plus(front.scaled(f));
        if (!solid(p.offset(0, -1, 0))) return false;
        for (let h = 0; h < (f ? 2 : 5); h++) if (!open(p.offset(0, h, 0))) return false;
      }
      return true;
    });
  }

  let cameFrom = null; // evita di esplorare avanti e indietro

  // Con i tronchi in inventario prepara da solo assi e bastoni mancanti
  async function craftItem(name, n, signal, depth = 0) {
    if (name === 'sticks') name = 'stick';
    const items = /^(wooden_)?planks?$/.test(name)
      ? bot.registry.itemsArray.filter(i => /_planks$/.test(i.name))
      : [bot.registry.itemsByName[name]].filter(Boolean);
    if (!items.length) throw new Error(`Unknown item "${name}".${similar(name, bot.registry.itemsArray.map(i => i.name))}`);
    const before = countItems(bot);
    const logsFor = planks => before[planks.replace(/_planks$/, '_log')] || 0;

    const choose = () => {
      const options = items.flatMap(i => bot.recipesAll(i.id, null, true)).map(r => {
        const times = Math.ceil(n / r.result.count);
        const missing = missingFor(r, times);
        // ricavabile da ciò che ho: mancano solo bastoni, o assi di un legno di cui ho i tronchi
        const wood = missing.every(m => m.name === 'stick' || (/_planks$/.test(m.name) && logsFor(m.name))) ? 1 : 0;
        return { r, times, missing, wood };
      }).sort((x, y) => !!x.missing.length - !!y.missing.length || y.wood - x.wood || total(x.missing) - total(y.missing) || x.r.requiresTable - y.r.requiresTable);
      if (!options.length) throw new Error(`${name} cannot be crafted (maybe it must be mined or smelted).`);
      return options[0];
    };

    let best = choose();
    for (let round = 0; best.missing.length && round < 4 && depth < 3 && !signal.aborted; round++) {
      const others = best.missing.filter(m => m.name !== 'stick' && !/_planks$/.test(m.name));
      if (others.length) break; // manca altro: inutile consumare legna
      const part = best.missing[0];
      try { await craftItem(part.name, part.lack, signal, depth + 1); } catch { break; }
      best = choose();
    }
    const { r, times, missing } = best;
    if (missing.length) throw new Error(`Cannot craft ${n} ${name}, still missing: ${missing.map(m => `${m.lack} ${generic(m.name)}`).join(', ')}.`);

    const table = r.requiresTable ? await station('crafting_table', signal, depth) : null;
    const product = bot.registry.items[r.result.id].name;
    const owned = () => countItems(bot)[product] || 0;
    const goal = owned() + times * r.result.count;
    // Uno alla volta: bot.craft(r, N) non aspetta il server e può produrre l'oggetto sbagliato
    for (let i = 0; i < times + 2 && owned() < goal && !signal.aborted; i++) {
      if (missingFor(r, 1).length) break;
      await bot.craft(r, 1, table);
      await bot.waitForTicks(6);
    }
    if (owned() < goal) throw new Error(`Crafted fewer ${product} than asked. ${gained(before)}`);
    return `Crafted ${name}. ${gained(before)}`;
  }

  const skills = {
    collect: {
      description: 'Find the nearest blocks of a type, walk there, mine them with the best tool and pick up the drops. Use "log" for any tree. Mining stone gives cobblestone.',
      params: { block: str('block id, e.g. log, stone, coal_ore, iron_ore, diamond_ore, sand'), count: int('how many, 1-16') },
      seconds: 150,
      async run(a, signal) {
        const name = clean(a.block);
        const ids = blockIds(name);
        const n = amount(a.count, 1, 16);
        const before = countItems(bot);
        const bad = new Set();
        let mined = 0;
        let lastError = '';
        while (mined < n && bad.size < 6 && !signal.aborted) {
          const pos = bot.findBlocks({ matching: ids, maxDistance: 48, count: 40 }).find(p => !bad.has(p.toString()));
          if (!pos) { lastError ||= `no more ${name} within 48m, explore to find some`; break; }
          await equipToolFor(bot.blockAt(pos)); // errore chiaro se manca l'attrezzo
          try {
            await goTo(new goals.GoalLookAtBlock(pos, bot.world, { reach: 4 }));
            const block = bot.blockAt(pos);
            if (ids.includes(block.type)) {
              await equipToolFor(block);
              await bot.dig(block);
              mined++;
            }
          } catch (e) {
            bad.add(pos.toString());
            lastError = e.message;
          }
          if (!signal.aborted) await pickUpDrops(signal);
        }
        const text = `Mined ${mined}/${n} ${name}. ${gained(before)}${mined < n && lastError ? ` Stopped: ${lastError}.` : ''}`;
        if (!mined) throw new Error(text);
        return text;
      }
    },

    craft: {
      description: 'Craft an item. Walks to a nearby crafting table, or places the one in your inventory, when needed. Missing planks and sticks are made automatically if you have logs.',
      params: { item: str('item id, e.g. planks, stick, crafting_table, wooden_pickaxe, furnace'), count: int('how many items you want') },
      seconds: 60,
      run: (a, signal) => craftItem(clean(a.item), amount(a.count, 1, 64), signal)
    },

    smelt: {
      description: 'Smelt or cook items in a furnace (nearby or from inventory). Chooses fuel automatically among coal, charcoal, planks and logs. About 10 seconds per item.',
      params: { item: str('input item, e.g. raw_iron, beef, oak_log'), count: int('how many, 1-16') },
      seconds: 220,
      async run(a, signal) {
        const name = clean(a.item);
        const have = countItems(bot)[name] || 0;
        if (!have) throw new Error(`You have no ${name}.`);
        const n = Math.min(have, amount(a.count, 1, 16));
        const fuel = findItem(/^(char)?coal$/) || bot.inventory.items().find(i => /_planks$/.test(i.name)) ||
          bot.inventory.items().find(i => /_log$/.test(i.name) && i.name !== name);
        if (!fuel) throw new Error('No fuel: you need coal, charcoal, planks or logs.');
        const perFuel = /coal$/.test(fuel.name) ? 8 : 1.5;
        const before = countItems(bot);
        const furnace = await bot.openFurnace(await station('furnace', signal));
        try {
          if (furnace.outputItem()) await furnace.takeOutput();
          await furnace.putFuel(fuel.type, null, Math.min(fuel.count, Math.ceil(n / perFuel)));
          await furnace.putInput(bot.registry.itemsByName[name].id, null, n);
          const end = Date.now() + (n * 11 + 5) * 1000;
          while (Date.now() < end && !signal.aborted && (furnace.outputItem()?.count || 0) < n) await bot.waitForTicks(10);
          if (furnace.outputItem()) await furnace.takeOutput();
        } finally { furnace.close(); }
        await bot.waitForTicks(5);
        return `Smelting finished. ${gained(before)}`;
      }
    },

    place: {
      description: 'Place a block from the inventory next to you.',
      params: { block: str('item id, e.g. furnace, crafting_table, torch, chest') },
      seconds: 20,
      async run(a) {
        const b = await placeNearby(clean(a.block));
        return `Placed; at ${b.position} there is now ${b.name}.`;
      }
    },

    equip: {
      description: 'Hold an item or wear a piece of armor.',
      params: { item: str('item id, e.g. stone_sword, iron_chestplate, shield') },
      seconds: 10,
      async run(a) {
        const name = clean(a.item);
        const item = findItem(name);
        if (!item) throw new Error(`You have no ${name}.`);
        const slot = /helmet$/.test(name) ? 'head' : /chestplate$/.test(name) ? 'torso' : /leggings$/.test(name) ? 'legs'
          : /boots$/.test(name) ? 'feet' : name === 'shield' ? 'off-hand' : 'hand';
        if (slot === 'hand' && bot.heldItem?.name === name) throw new Error(`You already hold ${name}. Do the next step of the plan.`);
        await bot.equip(item, slot);
        return `Equipped ${name}.`;
      }
    },

    attack: {
      description: 'Hunt an animal for food or fight a mob until it dies, then collect the drops.',
      params: { mob: str('entity name, e.g. cow, pig, sheep, chicken, zombie') },
      seconds: 60,
      async run(a, signal) {
        const name = clean(a.mob);
        const target = bot.nearestEntity(e => e.name === name && e.position.distanceTo(bot.entity.position) < 32);
        if (!target) throw new Error(`No ${name} within 32m.`);
        const before = countItems(bot);
        await equipWeapon();
        while (target.isValid && !signal.aborted) {
          if (target.position.distanceTo(bot.entity.position) > 3) await goTo(near(target.position, 2));
          if (!target.isValid) break;
          await bot.lookAt(target.position.offset(0, target.height * 0.7, 0), true);
          bot.attack(target);
          await bot.waitForTicks(13);
        }
        if (!signal.aborted) await pickUpDrops(signal);
        return `${name} is ${target.isValid ? 'still alive' : 'dead or gone'}. ${gained(before)}`;
      }
    },

    eat: {
      description: 'Eat the best food in the inventory.',
      params: {},
      seconds: 10,
      run: () => eat()
    },

    explore: {
      description: 'Walk on the surface in a direction to discover new terrain. Use it when what you need is not nearby. If you find nothing, KEEP the same direction: turning brings you back to places already seen.',
      params: { direction: { type: 'string', enum: ['north', 'south', 'east', 'west'] }, distance: int('blocks, 16-96') },
      seconds: 90,
      async run(a) {
        const d = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] }[clean(a.direction)];
        if (!d) throw new Error('direction must be north, south, east or west.');
        const dir = clean(a.direction);
        if (dir === cameFrom) {
          cameFrom = null; // se insiste, la volta dopo è permesso
          throw new Error(`You just came from the ${dir}: nothing new there. Continue in another direction.`);
        }
        const dist = Math.max(16, amount(a.distance, 48, 96));
        const from = bot.entity.position.clone();
        let error = '';
        try { await goTo(new goals.GoalNearXZ(from.x + d[0] * dist, from.z + d[1] * dist, 4)); } catch (e) { error = e.message; }
        const walked = Math.round(from.distanceTo(bot.entity.position));
        if (walked < 5) throw new Error(`Blocked, moved only ${walked}m (${error}). Try another direction.`);
        cameFrom = { north: 'south', south: 'north', east: 'west', west: 'east' }[dir];
        return `Walked ${walked}m ${a.direction}.`;
      }
    },

    go_to: {
      description: 'Walk to coordinates, for example a place saved in your notes.',
      params: { x: int('x'), y: int('y'), z: int('z') },
      seconds: 120,
      async run(a) {
        const [x, y, z] = [a.x, a.y, a.z].map(Number);
        if (![x, y, z].every(Number.isFinite)) throw new Error('x, y and z must be numbers.');
        if (bot.entity.position.distanceTo(new Vec3(x, y, z)) < 3) throw new Error('You are already there. Do the next step of the plan.');
        await goTo(new goals.GoalNear(x, y, z, 2));
        return `Arrived near ${x} ${y} ${z}.`;
      }
    },

    go_to_depth: {
      description: 'Dig or climb to a height. Iron is common around y=16, diamonds around y=-58. Needs a pickaxe to go down.',
      params: { y: int('target height, -58 to 100') },
      seconds: 200,
      async run(a) {
        const y = Math.max(-58, Math.min(100, Math.round(Number(a.y))));
        if (!Number.isFinite(y)) throw new Error('y must be a number.');
        if (y < bot.entity.position.y && !findItem(/_pickaxe$/)) throw new Error('You need a pickaxe to dig down.');
        const from = Math.round(bot.entity.position.y);
        let error = '';
        try { await goTo(new goals.GoalY(y)); } catch (e) { error = ` (${e.message})`; }
        const now = Math.round(bot.entity.position.y);
        if (now === from && now !== y) throw new Error(`Could not change height${error}.`);
        return `Moved from y=${from} to y=${now}${error}.`;
      }
    },

    shelter: {
      description: 'Hide until morning: dig a hole and close it above you. Use it at night when you have no bed.',
      params: {},
      seconds: 600,
      async run(a, signal) {
        const night = () => bot.time.timeOfDay >= 12500 && bot.time.timeOfDay < 23400;
        if (!/overworld/.test(bot.game.dimension)) throw new Error('There is no day and night here.');
        if (!night()) throw new Error('It is not night.');
        const start = bot.entity.position.floored();
        const sides = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
        await goTo(new goals.GoalBlock(start.x, start.y, start.z)).catch(() => {}); // al centro del blocco
        for (let d = 1; d <= 3; d++) {
          const pos = start.offset(0, -d, 0);
          const block = bot.blockAt(pos);
          const wet = [pos, pos.offset(0, -1, 0), ...sides.map(s => pos.plus(s))].some(p => /water|lava/.test(bot.blockAt(p)?.name || ''));
          if (wet || bot.blockAt(pos.offset(0, -1, 0))?.boundingBox !== 'block') throw new Error('Unsafe ground here (water, lava or a cave below). Move a little and try again.');
          if (block.boundingBox === 'block') {
            const tool = bot.pathfinder.bestHarvestTool(block);
            if (tool) await bot.equip(tool, 'hand');
            await bot.dig(block);
          }
          for (let t = 0; t < 20 && bot.entity.position.y > pos.y + 0.1; t++) await bot.waitForTicks(2);
        }
        await bot.waitForTicks(10);
        const lid = start.offset(0, -1, 0);
        const side = sides.find(s => bot.blockAt(lid.plus(s))?.boundingBox === 'block');
        const cover = findItem(SUPPORT);
        if (!side || !cover) throw new Error('Could not close the hole: carry some dirt or cobblestone.');
        await bot.equip(cover, 'hand');
        await bot.placeBlock(bot.blockAt(lid.plus(side)), side.scaled(-1));
        control.sheltered = true; // i riflessi non devono farlo uscire
        try {
          while (night() && !signal.aborted) await bot.waitForTicks(20);
        } finally { control.sheltered = false; }
        return night() ? 'Left the shelter before morning.' : 'Safe in the hole until morning. Going up is automatic when you walk or explore.';
      }
    },

    build_nether_portal: {
      description: 'Build and light a Nether portal on flat ground nearby. Needs 10 obsidian, 3 cobblestone or dirt, 1 flint_and_steel.',
      params: {},
      seconds: 120,
      async run(a, signal) {
        if (/end/.test(bot.game.dimension)) throw new Error('Nether portals do not work in the End.');
        if (!findItem('flint_and_steel')) throw new Error('You need flint_and_steel (1 iron_ingot + 1 flint; flint sometimes drops from gravel).');
        const site = portalSite || findPortalSite();
        if (!site) throw new Error('No flat open area (4x3, 5 high) within 8m. Explore a little and try again.');
        const at = (c, h) => site.origin.plus(site.along.scaled(c)).offset(0, h, 0);
        const right = (block, kind) => (kind === 'O' ? block?.name === 'obsidian' : block?.boundingBox === 'block');
        const todo = FRAME.filter(([c, h, kind]) => !right(bot.blockAt(at(c, h)), kind));

        // controlla tutto prima di piazzare il primo blocco
        const have = test => bot.inventory.items().filter(i => test.test(i.name)).reduce((s, i) => s + i.count, 0);
        const need = kind => todo.filter(t => t[2] === kind).length;
        const lack = [[need('O') - have(/^obsidian$/), 'obsidian'], [need('S') - have(SUPPORT), 'cobblestone']].filter(([n]) => n > 0);
        if (lack.length) throw new Error(`Still missing: ${lack.map(([n, name]) => `${n} ${name}`).join(', ')}.`);

        portalSite = site;
        const stand = at(1, 0).plus(site.front.scaled(2));
        await goTo(new goals.GoalBlock(stand.x, stand.y, stand.z));
        for (const [c, h, kind, lean] of todo) {
          if (signal.aborted) throw new Error('Portal unfinished: call build_nether_portal again to continue.');
          const pos = at(c, h);
          const face = lean === 'down' ? new Vec3(0, 1, 0) : site.along;
          await bot.equip(findItem(kind === 'O' ? 'obsidian' : SUPPORT), 'hand');
          await bot.placeBlock(bot.blockAt(pos.minus(face)), face);
          await bot.waitForTicks(3);
          if (!right(bot.blockAt(pos), kind)) {
            portalSite = null;
            throw new Error(`The block at ${pos} was not placed. Mine the obsidian back and try elsewhere.`);
          }
        }
        await bot.equip(findItem('flint_and_steel'), 'hand');
        await bot.activateBlock(bot.blockAt(at(1, 0)), new Vec3(0, 1, 0));
        await bot.waitForTicks(20);
        if (bot.blockAt(at(1, 1))?.name !== 'nether_portal') throw new Error('The frame is complete but did not light. Call build_nether_portal again.');
        portalSite = null;
        return `Nether portal lit at ${at(1, 1)}. Save its position with remember, then use_portal.`;
      }
    },

    use_portal: {
      description: 'Walk into a lit portal nearby and change dimension. Bring food, armor, a sword and spare blocks.',
      params: {},
      seconds: 60,
      async run(a, signal) {
        const ids = ['nether_portal', 'end_portal'].map(n => bot.registry.blocksByName[n].id);
        const portal = bot.findBlock({ matching: ids, maxDistance: 48 });
        if (!portal) throw new Error('No lit portal within 48m.');
        const from = bot.game.dimension;
        const p = portal.position;
        await goTo(new goals.GoalBlock(p.x, p.y, p.z)).catch(e => {
          if (bot.game.dimension === from) throw e; // il cambio di mondo interrompe il cammino: va bene
        });
        while (bot.game.dimension === from && !signal.aborted) await bot.waitForTicks(10);
        if (bot.game.dimension === from) throw new Error('Stood in the portal but nothing happened.');
        await bot.waitForChunksToLoad();
        return `Moved from ${from} to ${bot.game.dimension}, now at ${bot.entity.position.floored()}. Save this position: the way back is here.`;
      }
    },

    sleep: {
      description: 'Sleep in a bed (nearby or from inventory) to skip the night. Only works at night.',
      params: {},
      seconds: 40,
      async run() {
        if (!/overworld/.test(bot.game.dimension)) throw new Error('Beds EXPLODE outside the overworld. Do not sleep here.');
        let bed = bot.findBlock({ matching: b => bot.isABed(b), maxDistance: 24 });
        if (!bed) {
          const item = findItem(/_bed$/);
          if (!item) throw new Error('No bed nearby or in inventory: a bed needs 3 wool of the same color and 3 planks.');
          bed = await placeNearby(item.name);
        }
        await goTo(near(bed.position, 2));
        await bot.sleep(bed);
        await new Promise(resolve => bot.once('wake', resolve));
        return 'Slept until morning.';
      }
    },

    remember: {
      description: 'Save a short permanent note (base coordinates, lessons learned). It survives death and restarts.',
      params: { note: str('the note, one sentence') },
      seconds: 5,
      run: null // gestita in index.js
    }
  };

  async function equipWeapon() {
    const weapon = bot.inventory.items().filter(i => /_(sword|axe)$/.test(i.name))
      .sort((a, b) => tier(b.name) - tier(a.name) || Number(/_sword$/.test(b.name)) - Number(/_sword$/.test(a.name)))[0];
    if (weapon) await bot.equip(weapon, 'hand');
  }

  async function eat() {
    const risky = /rotten_flesh|spider_eye|poisonous|pufferfish|^chicken$|suspicious|chorus|golden/;
    const foods = bot.registry.foodsByName;
    const best = bot.inventory.items().filter(i => foods[i.name] && !risky.test(i.name))
      .sort((a, b) => foods[b.name].foodPoints - foods[a.name].foodPoints)[0];
    if (!best) throw new Error('No safe food in the inventory. Hunt animals.');
    if (bot.food >= 20) return 'Not hungry.';
    await bot.equip(best, 'hand');
    await bot.consume();
    return `Ate ${best.name}, food is now ${bot.food}/20.`;
  }

  async function fleeFrom(entity) {
    await goTo(new goals.GoalInvert(new goals.GoalFollow(entity, 14)));
  }

  function stop() {
    bot.pathfinder.setGoal(null);
    if (bot.targetDigBlock) bot.stopDigging();
    bot.clearControlStates();
  }

  const reasonParam = str('one short sentence in Italian: why this is the best next step');
  const tools = Object.entries(skills).map(([name, s]) => ({
    type: 'function',
    function: {
      name,
      description: s.description,
      parameters: {
        type: 'object',
        properties: { reason: reasonParam, ...s.params },
        required: ['reason', ...Object.keys(s.params)]
      }
    }
  }));

  return { skills, tools, stop, eat, dropJunk, fleeFrom, equipWeapon };
}

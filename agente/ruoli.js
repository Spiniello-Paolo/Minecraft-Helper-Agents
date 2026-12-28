// Tre mestieri: minatore, contadino, guardia. Tutti prendono l'attrezzatura dalle casse vicine alla base.
import pkg from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { countItems, isHostile } from './percezione.js';
import { COOKED, FUEL, planOvens, shelves as shelvesFor } from './cucina.js';
import { DIET, KINDS, ONE, planHerd } from './stalla.js';
import { planShelves, shelfOrder, isSorted, FLOWERS } from './magazzino.js';

const { Movements, goals } = pkg;
const TIERS = ['wooden', 'golden', 'leather', 'copper', 'chainmail', 'stone', 'iron', 'diamond', 'netherite'];
const tier = n => TIERS.findIndex(t => n.startsWith(t));
const UP = new Vec3(0, 1, 0);
const SIX = [UP, new Vec3(0, -1, 0), new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
const FOOD = /^(cooked_\w+|bread|baked_potato|apple|golden_carrot|carrot|melon_slice|sweet_berries)$/;
const MEAL = /^(cooked_\w+|bread|baked_potato|apple|golden_carrot)$/; // il cibo da portarsi dietro: le carote servono per seminare
const ARMOR = [[/_helmet$/, 'head'], [/_chestplate$/, 'torso'], [/_leggings$/, 'legs'], [/_boots$/, 'feet']];
const CROPS = { wheat: ['wheat_seeds', 7], carrots: ['carrot', 7], potatoes: ['potato', 7], beetroots: ['beetroot_seeds', 3] };
const SEEDS = /^(wheat_seeds|carrot|potato|beetroot_seeds)$/;
export const ORES = { coal: 1, copper: 0.5, iron: 3, gold: 4, redstone: 0.5, lapis: 0.5, emerald: 10, diamond: 15 };
const LOOT = { coal: 1, raw_copper: 0.15, raw_iron: 3, raw_gold: 4, redstone: 0.1, lapis_lazuli: 0.1, emerald: 6, diamond: 8 };
const CROP_VALUE = { wheat: 1, carrot: 0.5, potato: 0.5, beetroot: 1, pumpkin: 2, melon_slice: 0.4 };
const GOURD_SEEDS = /^(pumpkin|melon)_seeds$/;
const STEM = /^(attached_)?(pumpkin|melon)_stem$/;
const GOURD = /^(pumpkin|melon)$/;
// Erbacce e fiori: nel campo si tolgono tutti, così ogni casella resta libera per le colture
const WEED = new RegExp(`^(short_grass|tall_grass|fern|large_fern|bush|dead_bush|leaf_litter|short_dry_grass|tall_dry_grass|firefly_bush|${FLOWERS})$`);
// Pietrisco e sassi da scavo: il minatore ne tiene un po' per tappare la lava e butta il resto
const RUBBLE = /^(cobblestone|cobbled_deepslate|tuff|andesite|diorite|granite|netherrack)$/;
export const worth = (inv, table) => Object.entries(inv).reduce((s, [k, n]) => s + (table[k] || 0) * n, 0);

const GEAR = [[/_sword$/, 1], ['shield', 1], ...ARMOR.map(([re]) => [re, 1]), [MEAL, 64]];
const FIELDS = Number(process.env.CAMPI || 1); // quanti campi: di norma cura solo il recinto che ha, CAMPI=3 lo lascia allargarsi
export const KIT = {
  minatore: [[/_pickaxe$/, 2], [/_door$/, 4], ['torch', 32], ['water_bucket', 1], [/^(cobblestone|dirt)$/, 32], ...GEAR],
  contadino: [[/_hoe$/, 2], ['water_bucket', FIELDS > 1 ? 2 : 1], ['bucket', FIELDS > 1 ? 2 : 0], [/_fence$/, 40], [/_fence_gate$/, 1], [/_shovel$/, 1], ['dirt', 32], ['wheat_seeds', 64], ['carrot', 48], ['potato', 64], ['beetroot_seeds', 48], ['pumpkin_seeds', 24], ['melon_seeds', 24], [/_axe$/, 1], ['torch', 16], ...GEAR.slice(0, -1), ['bone_meal', 64], ['composter', 1], [MEAL, 64]],
  guardia: [[/_sword$/, 2], ...GEAR.slice(1)], // una spada di riserva: in una battaglia lunga la prima si rompe
  allevatore: [[/_axe$/, 1], ...GEAR.slice(0, -1), [MEAL, 16]], // con l'ascia si colpisce un animale solo: la spada prende anche quelli accanto
  compagno: [...GEAR, ['torch', 32], [/^(cobblestone|dirt)$/, 32], [/_pickaxe$/, 1]]
};

export function createWorker(bot, { say = () => {}, fight = null, allies = [], noted = new Set(), turn = 20, journal = null, warp = null, join = null, depot = null, field = null, record = () => {} } = {}) {
  // Nei dati della 1.21.11 minerali e metalli hanno un materiale sbagliato: il piccone non contava e ogni minerale costava 6 volte il tempo giusto
  for (const b of bot.registry.blocksArray) {
    const tools = Object.keys(b.harvestTools || {});
    if (/^incorrect_for_/.test(b.material) && tools.length && tools.every(i => /_pickaxe$/.test(bot.registry.items[i]?.name || ''))) b.material = 'mineable/pickaxe';
  }
  // I riflessi (lava, soffocamento...) di questo lavoratore: dispose li toglie, altrimenti quelli dei giri passati agirebbero insieme ai nuovi
  const hooks = [];
  const hook = (e, f) => { bot.on(e, f); hooks.push([e, f]); };
  const dispose = () => { for (const [e, f] of hooks.splice(0)) bot.removeListener(e, f); if (bot.dig === ourDig) bot.dig = plainDig; };
  const ally = n => (typeof allies === 'function' ? allies(n) : allies.includes(n)); // le altre guardie
  const ctl = { stop: false, reason: '', recall: false };
  const progress = {};
  const enemies = new Set(); // giocatori da combattere: solo quelli nominati
  const sleep = t => bot.waitForTicks(t);
  const items = test => bot.inventory.items().filter(i => (test instanceof RegExp ? test.test(i.name) : i.name === test));
  const count = test => items(test).reduce((s, i) => s + i.count, 0);
  const at = p => bot.blockAt(p);
  const air = p => /^(air|cave_air|short_grass)$/.test(at(p)?.name || '');
  const far = p => bot.entity.position.distanceTo(p);
  const debug = t => { if (process.env.DEBUG_RUOLI) console.log(`   [${bot.username}] ${t}`); };
  const check = () => { if (ctl.stop) throw new Error(ctl.reason || 'fermato'); };

  const digging = new Movements(bot);
  for (const n of ['crafting_table', 'furnace', 'barrel', 'farmland', 'glass', 'blast_furnace', 'smoker', 'chest', 'trapped_chest']) digging.blocksCantBreak.add(bot.registry.blocksByName[n].id);
  digging.allowParkour = false;
  digging.maxDropDown = 3;
  digging.liquidCost = 12; // nell'acqua si incastra: meglio girarci intorno
  digging.infiniteLiquidDropdownDistance = false;
  // --- Acqua ---
  const water = p => /^(water|bubble_column|kelp|kelp_plant|seagrass|tall_seagrass)$/.test(at(p)?.name || '') || at(p)?.getProperties?.().waterlogged === true;
  const headCell = () => bot.entity.position.offset(0, 1.62, 0).floored();
  // Incantesimi come elenco { name, lvl }: in questa versione mineflayer li restituisce in un formato che lui stesso non sa leggere
  const enchants = i => { const e = i?.enchants; return (Array.isArray(e) ? e : e?.enchantments || []).map(x => ({ name: x.name || bot.registry.enchantments[x.id]?.name || '', lvl: x.lvl ?? x.level ?? 1 })); };
  const enchanted = re => enchants(bot.inventory.slots[5]).some(e => re.test(e.name));
  bot.digTime = block => block.digTime(bot.heldItem?.type ?? null, bot.game.gameMode === 'creative', water(headCell()), !bot.entity.onGround,
    [...enchants(bot.heldItem), ...enchants(bot.inventory.slots[5])], bot.entity.effects);
  // Lavora sott'acqua solo con l'elmo adatto: respirazione e affinità acquatica
  const diver = () => enchanted(/respiration/) && enchanted(/aqua_affinity/);
  // Mentre aspetta qualcosa nessuno guarda l'aria: se sta fermo sott'acqua e ne ha poca, nuota in su
  let sunk = 0, lifting = false;
  hook('physicsTick', () => {
    const low = !escaping && !bot.vehicle && water(headCell()) && (bot.oxygenLevel ?? 20) < 9 && !diver();
    sunk = low ? sunk + 1 : 0;
    if (sunk > 15) { bot.setControlState('jump', true); lifting = true; } else if (lifting && !low) { lifting = false; bot.setControlState('jump', false); }
  });
  let wade = 0; // fino a quando può attraversare l'acqua profonda, come ultima risorsa
  // Stalagmiti: cadendoci sopra il danno raddoppia. Mai atterrarci né camminarci, e niente salti in giù se c'è una punta anche lì accanto
  const spike = p => at(p)?.name === 'pointed_dripstone';
  const landing = digging.getLandingBlock.bind(digging);
  digging.getLandingBlock = (node, dir) => {
    const b = landing(node, dir);
    return b?.position && node.y - b.position.y > 1 && [new Vec3(0, 0, 0), ...SIX.slice(2)].some(d => spike(b.position.plus(d)) || spike(b.position.plus(d).offset(0, -1, 0))) ? null : b;
  };
  digging.exclusionAreasStep.push(b => {
    if (!b.position) return 0;
    if (spike(b.position.offset(0, -1, 0))) return 100;
    if (b.liquid) {
      if (water(b.position.offset(0, 1, 0))) return diver() ? 8 : wade > Date.now() ? 5 : 100; // la testa finirebbe sott'acqua
      return water(b.position.offset(0, -1, 0)) ? 25 : 0; // sul pelo dell'acqua, ma è profonda
    }
    if (b.boundingBox === 'block') return 0;
    return [SIX[1], ...SIX.slice(2)].some(d => at(b.position.plus(d))?.name === 'lava') ? (count('water_bucket') ? 30 : 100) : 0; // senza secchio d'acqua una caduta è la morte
  });
  // Turni di calcolo brevi: con tanti bot nello stesso programma nessuno deve tenere fermi gli altri
  bot.pathfinder.tickTimeout = turn;
  bot.pathfinder.thinkTimeout = 10_000;
  // Mai aprire un blocco che ha la lava sotto (sopra e ai lati ci pensa già il pathfinder)
  digging.exclusionAreasBreak.push(b => (b.position && at(b.position.offset(0, -1, 0))?.name === 'lava' ? 100 : 0));
  // Né il soffitto di una grotta (sotto ci sono almeno 4 blocchi di vuoto) né le stalattiti
  digging.exclusionAreasBreak.push(b => (b.position && (b.name === 'pointed_dripstone' || [1, 2, 3, 4].every(y => /^(air|cave_air|pointed_dripstone)$/.test(at(b.position.offset(0, -y, 0))?.name || ''))) ? 100 : 0));
  const gentle = new Movements(bot); // non rompe, non corre, non salta sui campi
  gentle.canDig = false;
  gentle.allowParkour = false;
  gentle.allowSprinting = false;
  gentle.scafoldingBlocks = [];
  gentle.allow1by1towers = false;

  let moving = gentle; // modo di muoversi in uso: il pathfinder non lo dice
  const moves = m => { moving = m; bot.pathfinder.setMovements(m); };
  // Cammina con un tempo massimo: il pathfinder a volte resta in attesa per sempre
  // Se durante il cammino spunta un nemico si ferma, si difende e poi riprende
  let alert = false; // lo accende il minatore: la guardia ha le sue regole
  let fighting = false;
  async function go(goal, ms = 30_000) {
    for (let i = 0; ; i++) {
      try { return await walk(goal, ms, i < 4); } catch (e) {
        if (e.message !== 'nemico' && e.message !== 'lava') throw e;
        await safe();
      }
    }
  }
  // Mentre calcola la strada sta fermo, ma non è incastrato
  let pathAt = 0, pathState = '';
  hook('path_update', r => { pathAt = Date.now(); pathState = r.status; });
  const thinking = () => pathState === 'partial' && Date.now() - pathAt < 1000;
  async function walk(goal, ms, wary) {
    check();
    if (water(headCell())) await surface();
    let wet = 0;
    let timer;
    const end = Date.now() + ms;
    let spot = bot.entity.position.clone();
    const begin = spot;
    let still = Date.now();
    let stuck = false;
    try {
      await Promise.race([bot.pathfinder.goto(goal), new Promise((_, no) => {
        timer = setInterval(() => {
          if (bot.entity.position.distanceTo(spot) > 0.4 || bot.targetDigBlock || thinking()) { spot = bot.entity.position.clone(); still = Date.now(); }
          wet = water(headCell()) ? wet + 1 : 0;
          if (wet > (diver() ? 40 : 4)) no(new Error('sott\'acqua'));
          else if (wary && alert && !fighting && !escaping && threat()) no(new Error('nemico'));
          else if (wary && alert && !fighting && !escaping && !sealing && items(FILLER).length && openLava(3).length) no(new Error('lava'));
          else if (Date.now() > end) no(new Error('percorso troppo lungo'));
          else if (Date.now() - still > 7000) { stuck = true; no(new Error('incastrato')); }
        }, 500);
      })]);
      // Senza una strada la libreria risponde "arrivato": se non si è mosso e non è alla meta, è un fallimento
      const here = bot.entity.position;
      if (here.distanceTo(begin) < 0.5 && ![0, 0.5, 1].some(u => goal.isEnd(here.offset(0, u, 0).floored()))) throw new Error('nessuna strada');
    } catch (e) {
      if (stuck) await unstick();
      throw e;
    } finally {
      clearInterval(timer);
      if (bot.pathfinder.goal) bot.pathfinder.setGoal(null);
    }
  }
  const near = (p, r) => new goals.GoalNear(p.x, p.y, p.z, r);

  // --- Lava ---
  const FILLER = /^(cobblestone|cobbled_deepslate|dirt|tuff|andesite|diorite|granite|netherrack)$/;
  const isLava = p => at(p)?.name === 'lava';
  const lavaStats = { tappata: 0, cadute: 0, uscite: 0, secchio: 0 };
  // C'è lava o un burrone andando in quella direzione? Guarda due passi avanti e dove si cadrebbe
  function lavaToward(dx, dz, reach = 2) {
    const n = Math.hypot(dx, dz) || 1;
    for (let k = 1; k <= reach; k++) {
      const c = bot.entity.position.offset(dx / n * k, 0.1, dz / n * k).floored();
      if (isLava(c.plus(UP))) return true;
      let y = 0;
      for (; y >= -5; y--) {
        const b = at(c.offset(0, y, 0));
        if (b?.name === 'lava') return true;
        if (!b || b.boundingBox === 'block' || water(b.position)) break;
      }
      if (y < -5) return true; // burrone
    }
    return false;
  }
  // Rispetto a dove guarda: indietro, avanti, a sinistra, a destra
  const SIDE = { forward: 0, back: Math.PI, left: Math.PI / 2, right: -Math.PI / 2 };
  const lavaIf = key => { const yaw = bot.entity.yaw + SIDE[key]; return lavaToward(-Math.sin(yaw), -Math.cos(yaw)); };
  const holdLava = () => { for (const k of ['back', 'forward', 'left', 'right']) if (bot.controlState[k] && lavaIf(k)) { bot.setControlState(k, false); bot.setControlState('sprint', false); } };
  // Tappa con i blocchi la lava scoperta lì vicino
  const givenUp = new Map();
  const openLava = r => bot.findBlocks({ matching: bot.registry.blocksByName.lava.id, maxDistance: r, count: 60 })
    .filter(p => !(givenUp.get(`${p}`) > Date.now()) && SIX.some(d => air(p.plus(d))));
  let sealing = false;
  async function sealLava(r = 4) {
    if (sealing) return;
    sealing = true;
    try {
      for (let i = 0; i < 16; i++) {
        const block = items(FILLER)[0];
        const p = openLava(r).sort((a, b) => far(a) - far(b))[0];
        if (!block || !p) return;
        const side = SIX.find(d => at(p.plus(d))?.boundingBox === 'block');
        let ok = false;
        if (side) {
          try {
            bot.pathfinder.setGoal(null);
            bot.clearControlStates();
            if (bot.heldItem?.type !== block.type) await bot.equip(block, 'hand');
            await bot.placeBlock(at(p.plus(side)), side.scaled(-1));
            ok = !isLava(p);
          } catch (e) { check(); debug(`lava ${p}: ${e.message}`); }
        }
        if (ok) lavaStats.tappata++; else givenUp.set(`${p}`, Date.now() + 60_000);
      }
    } finally { sealing = false; }
  }
  // Acqua sui piedi: spegne le fiamme e trasforma in ossidiana la lava attorno; poi riprende il secchio
  async function douse() {
    const full = items('water_bucket')[0];
    if (!full) return false;
    if (bot.heldItem?.name !== 'water_bucket') await bot.equip(full, 'hand');
    await bot.look(bot.entity.yaw, -Math.PI / 2, true);
    await sleep(1);
    bot.activateItem();
    await sleep(3);
    bot.deactivateItem();
    if (count('water_bucket')) return false;
    lavaStats.secchio++;
    await sleep(12); // il tempo di spegnersi
    const wet = bot.findBlocks({ matching: b => b.name === 'water' && Number(b.getProperties().level) === 0, maxDistance: 4, count: 1 })[0];
    if (wet && items('bucket')[0]) {
      await bot.equip(items('bucket')[0], 'hand');
      for (let i = 0; i < 3 && !count('water_bucket'); i++) {
        await bot.lookAt(wet.offset(0.5, 0.5, 0.5), true);
        await sleep(2);
        bot.activateItem();
        await sleep(5);
        bot.deactivateItem();
      }
    }
    return true;
  }
  // Caduto nella lava: ogni istante conta. Prima il secchio d'acqua, altrimenti salta verso il bordo asciutto più vicino
  let burning = false;
  async function leaveLava() {
    if (burning) return;
    burning = true;
    debug(`nella lava a ${bot.entity.position.floored()}, salute ${bot.health.toFixed(0)}`);
    try {
      bot.pathfinder.setGoal(null);
      if (bot.targetDigBlock) bot.stopDigging();
      bot.clearControlStates();
      lavaStats.cadute++;
      await douse().catch(e => debug(`secchio: ${e.message}`));
      for (let i = 0; i < 100 && bot.entity.isInLava && bot.health > 0; i++) {
        const me = bot.entity.position.floored();
        let best = null;
        for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) for (let y = -1; y <= 2; y++) {
          const c = me.offset(x, y, z);
          if (at(c.offset(0, -1, 0))?.boundingBox !== 'block' || !air(c) || !air(c.plus(UP))) continue;
          const d = Math.hypot(x, z) + Math.max(0, y) * 0.5;
          if (!best || d < best.d) best = { d, c };
        }
        if (best) await bot.lookAt(best.c.offset(0.5, 1.6, 0.5), true);
        bot.setControlState('forward', !!best);
        bot.setControlState('jump', true);
        await sleep(2);
      }
      if (count('water_bucket')) await douse().catch(() => {}); // fuori, ma brucia ancora
      if (!bot.entity.isInLava && bot.health > 0) lavaStats.uscite++;
    } finally { bot.clearControlStates(); burning = false; }
  }
  hook('physicsTick', () => { if (alert && bot.entity.isInLava && !burning) leaveLava().catch(() => {}); });

  // Sepolto da ghiaia o sabbia: scava subito il blocco che ha in testa, finché respira
  const freed = { volte: 0 };
  let buried = 0, freeing = false;
  const inWall = () => { const b = at(headCell()); return b?.boundingBox === 'block' && b.shapes?.length === 1 && b.shapes[0].join() === '0,0,0,1,1,1'; };
  async function unbury() {
    freeing = true;
    debug(`sepolto da ${at(headCell())?.name}, salute ${bot.health.toFixed(0)}`);
    try {
      bot.pathfinder.setGoal(null);
      bot.clearControlStates();
      if (bot.targetDigBlock) bot.stopDigging();
      for (let i = 0; i < 20 && inWall() && bot.health > 0; i++) {
        const b = at(headCell());
        const tool = bot.pathfinder.bestHarvestTool(b);
        if (tool && bot.heldItem?.type !== tool.type) await bot.equip(tool, 'hand').catch(() => {});
        await bot.dig(b, true).catch(() => sleep(2));
        await sleep(3); // può caderne un altro
      }
      if (!inWall()) freed.volte++;
    } finally { freeing = false; buried = 0; }
  }
  hook('physicsTick', () => { if (freeing) return; buried = inWall() ? buried + 1 : 0; if (alert && buried > 6) unbury().catch(() => {}); });

  // Qualche passo a caso saltando: basta per uscire da bordi, acqua e angoli. Mai verso la lava
  async function unstick() {
    bot.pathfinder.setGoal(null);
    debug(`incastrato a ${bot.entity.position.floored()} su ${at(bot.entity.position)?.name}, sotto ${at(bot.entity.position.offset(0, -0.5, 0))?.name}`);
    const ways = Array.from({ length: 8 }, (_, i) => i * Math.PI / 4).sort(() => Math.random() - 0.5);
    const yaw = ways.find(a => !lavaToward(-Math.sin(a), -Math.cos(a), 4));
    if (yaw === undefined) { await sealLava(5); return; }
    await bot.look(yaw, 0, true);
    for (const k of ['forward', 'jump']) bot.setControlState(k, true);
    await sleep(/water/.test(at(bot.entity.position)?.name || '') ? 50 : 15);
    bot.clearControlStates();
    await sleep(5);
  }

  // Strada a nuoto dalla testa alla prima casella d'aria
  function swimPath(limit = 5000) {
    const start = headCell();
    const from = new Map([[`${start}`, null]]);
    const queue = [start];
    for (let i = 0; i < queue.length && i < limit; i++) {
      const p = queue[i];
      const b = at(p);
      if (i && /^(air|cave_air)$/.test(b?.name || '')) {
        const path = [];
        for (let q = p; q; q = from.get(`${q}`)) path.unshift(q);
        return path.slice(1);
      }
      for (const d of SIX) {
        const q = p.plus(d);
        const n = at(q);
        if (from.has(`${q}`) || !n || n.boundingBox === 'block' || n.name === 'lava') continue;
        // servono due caselle libere: il corpo passa sotto la testa (o sopra, se il fondo è solido)
        if (d.y === 0 && at(q.offset(0, -1, 0))?.boundingBox === 'block') continue;
        from.set(`${q}`, p);
        queue.push(q);
      }
    }
    return null;
  }
  // Una porta non lascia entrare l'acqua: nella sua casella si forma una sacca d'aria dove respirare
  async function doorPocket() {
    if (!items(/_door$/).length) return false;
    bot.clearControlStates();
    for (let i = 0; i < 60 && !bot.entity.onGround; i++) await sleep(1); // sul fondo
    const cell = bot.entity.position.floored();
    const floor = cell.offset(0, -1, 0);
    if (at(floor)?.boundingBox !== 'block') return false;
    // al centro della casella, altrimenti il corpo impedisce di mettere la porta
    const mid = cell.offset(0.5, 0, 0.5);
    for (let i = 0; i < 40 && Math.hypot(bot.entity.position.x - mid.x, bot.entity.position.z - mid.z) > 0.12; i++) {
      await bot.lookAt(mid.offset(0, 1.62, 0), true);
      bot.setControlState('forward', true);
      await sleep(1);
      bot.setControlState('forward', false);
    }
    await bot.equip(items(/_door$/)[0], 'hand');
    for (const yaw of [0, 1, 2, 3]) {
      await bot.look(yaw * Math.PI / 2, -Math.PI / 2 + 0.05, true);
      await sleep(1);
      try { await bot._placeBlockWithOptions(at(floor), UP, { forceLook: 'ignore', swingArm: 'right' }); } catch (e) { debug(`porta: ${e.message}`); }
      await sleep(4); // la metà alta arriva un attimo dopo
      if (/_door$/.test(at(cell)?.name || '')) break;
    }
    if (water(headCell())) return false;
    for (let i = 0; i < 40 && (bot.oxygenLevel ?? 20) < 20 && bot.health > 0; i++) await sleep(5);
    debug(`respiro nella porta, aria ${bot.oxygenLevel}, salute ${bot.health.toFixed(0)}`);
    return true;
  }
  let escaping = false;
  const waterStats = { entrate: 0, uscite: 0, porte: 0 };
  // Esce dall'acqua: nuota verso l'aria più vicina e, se il fiato non basta, si ferma a respirare in una porta
  async function surface() {
    if (escaping) return;
    escaping = true;
    const end = Date.now() + 90_000;
    waterStats.entrate++;
    let fails = 0;
    debug(`sott'acqua a ${headCell()}, aria ${bot.oxygenLevel}`);
    try {
      const done = () => { const b = at(headCell()); return !b || (!water(headCell()) && !/_door$/.test(b.name)); };
      while (!done() && Date.now() < end && bot.health > 0) {
        check();
        const path = swimPath();
        const air = bot.oxygenLevel ?? 20;
        // un blocco a nuoto costa circa mezzo secondo, un punto d'aria tre quarti
        const enough = path && path.length * 0.7 + 3 < air;
        if (!enough && air < 17 && water(headCell()) && await doorPocket()) { waterStats.porte++; continue; }
        if (!path) { if (++fails > 3) { wade = Date.now() + 30_000; break; } await unstick(); continue; }
        for (const next of path) {
          const until = Date.now() + 1800;
          const goal = next.offset(0.5, 0, 0.5);
          while (!headCell().equals(next) && Date.now() < until && bot.health > 0) {
            const me = bot.entity.position;
            await bot.look(Math.atan2(me.x - goal.x, me.z - goal.z), 0, true);
            bot.setControlState('forward', Math.hypot(goal.x - me.x, goal.z - me.z) > 0.25);
            bot.setControlState('jump', next.y + 0.3 >= me.y + 1.62);
            await sleep(1);
          }
          if (!headCell().equals(next)) { fails++; break; } // bloccato: ricalcola da qui
          if ((bot.oxygenLevel ?? 20) < 6 && items(/_door$/).length && path.indexOf(next) < path.length - 4) break;
        }
        // la porta stessa può chiudere il passaggio: la toglie
        if (fails > 1 && /_door$/.test(at(bot.entity.position.floored())?.name || '')) { bot.clearControlStates(); await bot.dig(at(bot.entity.position.floored()), true).catch(() => {}); fails = 0; }
        if (fails > 5) { wade = Date.now() + 30_000; break; }
      }
      if (done()) { waterStats.uscite++; await leaveWater(); }
    } finally { bot.clearControlStates(); escaping = false; }
  }
  // Resta a galla e raggiunge la riva più vicina, se c'è
  async function leaveWater() {
    const shore = bot.findBlocks({ matching: b => b.boundingBox === 'block', maxDistance: 8, count: 200 })
      .find(p => Math.abs(p.y - bot.entity.position.y) <= 1.5 && air(p.plus(UP)) && air(p.offset(0, 2, 0)));
    if (!shore) return;
    const goal = shore.offset(0.5, 1, 0.5);
    for (let i = 0; i < 80 && !(bot.entity.onGround && !water(bot.entity.position)); i++) {
      const me = bot.entity.position;
      await bot.look(Math.atan2(me.x - goal.x, me.z - goal.z), 0, true);
      bot.setControlState('forward', true);
      bot.setControlState('jump', true);
      await sleep(1);
    }
  }

  // Per i ritorni: insiste, cambiando punto di partenza a ogni errore
  async function insist(p, r, tries = 6) {
    for (let i = 0; ; i++) {
      try { return await go(near(p, r), 40_000); } catch (e) {
        check();
        debug(`ritorno: ${e.message}`);
        if (i >= tries - 1) throw new Error(`Non riesco a tornare a ${p}: ${e.message}`);
        if (!/incastrato/.test(e.message)) await go(near(bot.entity.position.offset(Math.random() * 16 - 8, 0, Math.random() * 16 - 8), 2), 8000).catch(() => check());
      }
    }
  }

  // --- Casse ---
  // Tante: la ricerca si ferma al numero chiesto prima di ordinarle, e con poche può mancare proprio la più vicina
  const chestsNear = (p, r = 12) => bot.findBlocks({ point: p, matching: ['chest', 'barrel', 'trapped_chest'].map(n => bot.registry.blocksByName[n].id), maxDistance: r, count: 200 });
  // Tutte le casse nelle vicinanze, dalla più vicina a home; una cassa doppia conta una volta sola
  const trouble = new Map(); // casse e fornaci non raggiungibili: si riprova più tardi
  const packed = new Map(); // casse piene
  let yard = null; // il contadino resta nel recinto: usa solo le casse che tocca da dentro
  const later = (map, p, ms) => map.set(`${p}`, Date.now() + ms);
  const waits = (map, p) => map.get(`${p}`) > Date.now();
  // ok: quali casse vanno bene; senza, quelle raggiungibili dal recinto in cui si è
  function stores(home, ok = null) {
    const TURN = { north: [1, 0], east: [0, 1], south: [-1, 0], west: [0, -1] }; // verso destra di chi guarda in quella direzione
    const seen = new Set();
    return bot.findBlocks({ point: home, matching: ['chest', 'barrel', 'trapped_chest'].map(n => bot.registry.blocksByName[n].id), maxDistance: 16, count: 80 })
      .sort((a, b) => a.distanceTo(home) - b.distanceTo(home))
      .filter(p => {
        if (seen.has(`${p}`)) return false;
        const { type, facing } = at(p).getProperties();
        if (type === 'left' || type === 'right') { const [x, z] = TURN[facing], k = type === 'left' ? 1 : -1; seen.add(`${p.offset(x * k, 0, z * k)}`); }
        if (ok) return !waits(trouble, p) && ok(p);
        if (p.equals(home)) return true;
        return !waits(trouble, p) && (!yard || (Math.abs(p.y - home.y) <= 1 && yard.some(c => Math.hypot(c.x - p.x, c.z - p.z) <= 2)));
      });
  }
  // Se è dentro un recinto ci resta: niente giri verso casse che da lì non raggiunge
  function fenced(home) {
    const me = bot.entity.position.floored();
    const cells = enclosure(home);
    yard = cells && cells.some(p => p.x === me.x && p.z === me.z) && bot.findBlocks({ point: home, matching: b => /_fence$/.test(b.name), maxDistance: 12, count: 1 }).length ? cells : null;
  }
  // Va dove la mano arriva a p, anche se è in alto su una pila di casse. Non scava mai per arrivarci
  async function reachTo(p) {
    const mid = p.offset(0.5, 0.5, 0.5);
    const near = q => q.offset(0, 1.6, 0).distanceTo(mid) < 3.9;
    if (near(bot.entity.position)) return;
    const goal = new goals.Goal();
    goal.heuristic = n => Math.max(0, Math.hypot(n.x - p.x, n.z - p.z) - 3);
    goal.isEnd = n => near(new Vec3(n.x + 0.5, n.y, n.z + 0.5));
    const before = moving;
    moves(gentle);
    try { await go(goal, 12_000); } finally { moves(before); }
  }
  async function withChest(pos, fn, tries = 3) {
    // solo per la cassa principale, se non si arriva camminando, prova anche nel modo del suo mestiere
    try { await reachTo(pos); } catch (e) { check(); if (tries < 2) throw e; await insist(pos, 2, tries); }
    const box = await bot.openContainer(at(pos));
    try { return await fn(box); } finally { box.close(); await sleep(4); }
  }

  const points = i => bot.registry.foodsByName[i.name]?.foodPoints || 0;
  // Un piccone quasi rotto non vale come piccone: né addosso né nella cassa
  const sound = i => !/_pickaxe$/.test(i.name) || i.maxDurability - (i.durabilityUsed || 0) > 12;
  // Prende quello che manca, il materiale migliore per primo
  // most: quante casse guardare al massimo
  async function takeKit(home, role, most = 99) {
    // Guardia e compagno stanno fuori: le casse oltre 6 blocchi sono spesso dentro casa, a porta chiusa, e ci perderebbero un minuto
    const reach = /^(guardia|compagno|allevatore)$/.test(role) ? 6 : 99;
    for (const pos of stores(home).filter(p => p.distanceTo(home) <= reach).slice(0, most)) {
      const lack = KIT[role].map(([t, n]) => [t, n - items(t).filter(sound).reduce((k, i) => k + i.count, 0) - worn(t)]).filter(([, n]) => n > 0);
      if (!lack.length) break;
      await withChest(pos, async box => {
        for (let [test, n] of lack) {
          const found = box.containerItems().filter(i => sound(i) && (test instanceof RegExp ? test.test(i.name) : i.name === test)).sort((a, b) => tier(b.name) - tier(a.name) || points(b) - points(a));
          for (const i of found) {
            if (n <= 0) break;
            const take = Math.min(n, i.count);
            try {
              // proprio quella casella: withdraw prenderebbe il primo dello stesso tipo, anche se consumato
              if (/_pickaxe$/.test(i.name)) await bot.transfer({ window: box, itemType: i.type, metadata: null, count: take, sourceStart: i.slot, sourceEnd: i.slot + 1, destStart: box.inventoryStart, destEnd: box.inventoryEnd });
              else await box.withdraw(i.type, null, take);
              n -= take;
            } catch (e) { if (/full/.test(e.message)) return; }
          }
        }
      }, pos.equals(home) ? 3 : 1).catch(e => { check(); later(trouble, pos, 300_000); if (pos.equals(home)) say(`Cassa non raggiungibile: ${e.message}`); else debug(`cassa ${pos}: ${e.message}`); });
    }
    await dress();
  }
  // Indossa l'armatura e lo scudo che ha in tasca
  async function dress() {
    for (const [re, slot] of ARMOR) {
      const best = items(re).sort((a, b) => tier(b.name) - tier(a.name))[0];
      if (best && !worn(re)) await bot.equip(best, slot).catch(() => {});
    }
    if (items('shield')[0] && !worn('shield')) await bot.equip(items('shield')[0], 'off-hand').catch(() => {});
  }
  const worn = test => [5, 6, 7, 8, 45].map(s => bot.inventory.slots[s]).filter(i => i && (test instanceof RegExp ? test.test(i.name) : i.name === test)).length;

  // Mette nelle casse tutto quello che non serve al mestiere
  async function store(home, keep, quiet = false) {
    const extra = () => bot.inventory.items().map(i => i.name).filter((n, k, all) => all.indexOf(n) === k)
      .map(n => [n, count(n) - keep(n)]).filter(([, n]) => n > 0);
    for (const pos of stores(home)) {
      if (!extra().length) return true;
      if (waits(packed, pos)) continue;
      await withChest(pos, async box => {
        for (const [n, k] of extra()) await box.deposit(bot.registry.itemsByName[n].id, null, k).catch(() => {}); // piena: prova la prossima
        if (box.firstEmptyContainerSlot() === null) later(packed, pos, 90_000);
      }, pos.equals(home) ? 3 : 1).catch(e => { check(); later(trouble, pos, 300_000); debug(`cassa ${pos}: ${e.message}`); });
    }
    if (!extra().length) return true;
    if (!quiet && Date.now() - fullSaid > 300_000) { fullSaid = Date.now(); say('Le casse qui vicino sono piene: mettine un\'altra e la uso da sola.'); }
    return false;
  }
  let fullSaid = 0;

  // Fornaci vicino alla base: ritira il cotto e ci mette minerali grezzi e carbone, divisi in parti uguali
  const RAW = /^(raw_iron|raw_gold|raw_copper|ancient_debris)$/;
  const COAL = /^(coal|charcoal)$/;
  const ovens = home => bot.findBlocks({ point: home, matching: ['furnace', 'blast_furnace'].map(n => bot.registry.blocksByName[n].id), maxDistance: 16, count: 16 }).filter(p => !waits(trouble, p));
  async function smelt(home) {
    const list = ovens(home);
    if (!list.length) return;
    // quello che è già nelle casse
    for (const pos of stores(home)) {
      let raw = list.length * 64 - count(RAW), coal = list.length * 8 - count(COAL);
      if ((raw <= 0 && coal <= 0) || bot.inventory.emptySlotCount() < 6) break;
      await withChest(pos, async box => {
        for (const i of box.containerItems()) {
          const n = Math.min(i.count, RAW.test(i.name) ? raw : COAL.test(i.name) ? coal : 0);
          if (n <= 0) continue;
          await box.withdraw(i.type, null, n);
          if (RAW.test(i.name)) raw -= n; else coal -= n;
        }
      }, 1).catch(e => { check(); debug(`grezzi: ${e.message}`); });
    }
    const have = {};
    for (const i of bot.inventory.items()) if (RAW.test(i.name) || COAL.test(i.name)) have[i.name] = (have[i.name] || 0) + i.count;
    const id = n => bot.registry.itemsByName[n].id;
    let put = 0, fuel = 0, got = 0;
    for (const [k, pos] of list.entries()) {
      try {
        await reachTo(pos);
        const f = await bot.openFurnace(at(pos));
        try {
          const done = f.outputItem();
          if (done) { await f.takeOutput(); got += done.count; }
          const inside = f.inputItem(), burning = f.fuelItem();
          const kind = inside ? inside.name : Object.keys(have).filter(n => RAW.test(n) && have[n] > 0).sort((a, b) => have[b] - have[a])[0];
          const n = kind && RAW.test(kind) ? Math.min(64 - (inside?.count || 0), Math.ceil((have[kind] || 0) / (list.length - k))) : 0;
          const load = (inside?.count || 0) + n;
          const c = burning ? burning.name : ['coal', 'charcoal'].find(x => have[x] > 0);
          const add = c && COAL.test(c) ? Math.min(64 - (burning?.count || 0), Math.ceil(load / 8) - (burning?.count || 0), have[c] || 0) : 0;
          if (add > 0) { await f.putFuel(id(c), null, add); have[c] -= add; fuel += add; }
          if (n > 0) { await f.putInput(id(kind), null, n); have[kind] -= n; put += n; }
        } finally { f.close(); await sleep(4); }
      } catch (e) { check(); later(trouble, pos, 300_000); debug(`fornace ${pos}: ${e.message}`); }
    }
    if (put || got) say(`Fornaci: ${[got && `ritirati ${got} pezzi cotti`, put && `messi a cuocere ${put} minerali${fuel ? ` con ${fuel} carbone` : ""}`].filter(Boolean).join(', ')}.`);
  }

  // Prima di uscire dal mondo: lascia tutto nella sua cassa (o in quelle vicine, se è piena), anche quello che indossa. Restituisce quanti oggetti non ci sono stati
  // spare: solo quello che non è attrezzatura (la sua roba non va in casse dove poi non la ritrova)
  async function unload(pos, spare = false) {
    const gear = n => /_(sword|helmet|chestplate|leggings|boots|hoe|shovel|axe|pickaxe)$|^shield$/.test(n);
    const mine = () => bot.inventory.items().filter(i => !spare || !gear(i.name));
    fenced(pos);
    const all = () => [...bot.inventory.items(), ...[5, 6, 7, 8, 45].map(i => bot.inventory.slots[i]).filter(Boolean)];
    const put = async () => {
      for (const chest of stores(pos)) {
        if (!mine().length) return;
        await withChest(chest, async box => {
          for (const type of new Set(mine().sort((a, b) => gear(b.name) - gear(a.name)).map(i => i.type))) await box.deposit(type, null, bot.inventory.items().filter(i => i.type === type).reduce((t, i) => t + i.count, 0)).catch(() => {});
        }, 1).catch(e => { check(); debug(`cassa ${chest}: ${e.message}`); });
      }
    };
    bot.deactivateItem();
    if (spare) { await put(); await sleep(4); return all().reduce((t, i) => t + i.count, 0); }
    if (bot.inventory.items().length) await put();
    for (const [i, slot] of [[5, 'head'], [6, 'torso'], [7, 'legs'], [8, 'feet'], [45, 'off-hand']]) if (bot.inventory.slots[i]) { await bot.unequip(slot).catch(() => {}); await sleep(2); }
    if (bot.inventory.items().length) await put();
    await sleep(4);
    return all().reduce((t, i) => t + i.count, 0);
  }

  // Un pasto intero: bot.consume() di mineflayer si crede finito appena cambia l'oggetto in mano, e se per il server
  // lo scudo è ancora alzato il cibo non parte. Qui conta solo la fame che sale (32 tick, più un po' di margine)
  async function chew(f, stop = () => false) {
    bot.deactivateItem();
    if (bot.heldItem?.type !== f.type) await bot.equip(f, 'hand').catch(() => {});
    await sleep(1);
    if (bot.heldItem?.type !== f.type) return false;
    const before = bot.food;
    bot.activateItem();
    for (let i = 0; i < 40 && bot.food <= before && bot.health > 0 && !stop(); i++) await sleep(1);
    if (bot.food > before) return true;
    bot.deactivateItem();
    return false;
  }
  async function eat(limit = 16) {
    if (bot.food >= 20 || (bot.food > limit && bot.health > 17)) return; // a pancia piena le ferite guariscono molto prima
    const f = items(FOOD).sort((a, b) => bot.registry.foodsByName[b.name].foodPoints - bot.registry.foodsByName[a.name].foodPoints)[0];
    if (!f) return;
    await chew(f);
  }

  // --- Combattimento: usato dalla guardia e, per difendersi, anche dagli altri ---
  const hostile = e => (isHostile(e) || (e.type === 'player' && enemies.has(e.username) && !ally(e.username)));
  // --- Compagni --- si capisce tutto guardando: funziona anche se ogni guardia gira in un programma diverso
  const friends = () => Object.values(bot.entities).filter(e => e !== bot.entity && e.type === 'player' && e.isValid && e.position && !enemies.has(e.username) && life(e) > 0);
  const healthKey = bot.registry.entitiesByName.player.metadataKeys?.indexOf('health') ?? 9;
  const life = e => Number(e.metadata?.[healthKey] ?? 20);
  const mates = () => friends().filter(e => ally(e.username));
  // Un nemico tocca alla guardia più vicina; quasi alla pari decide il nome, così non si scambiano il posto di continuo
  const mine4me = e => mates().every(m => { const d = m.position.distanceTo(e.position) - far(e.position); return Math.abs(d) < 0.8 ? bot.username < m.username : d > 0; });
  const foe = r => bot.nearestEntity(e => e !== bot.entity && hostile(e) && far(e.position) < r && Math.abs(e.position.y - bot.entity.position.y) < 6);
  // Per la guardia conta la distanza dal punto protetto: prima chi gli è più vicino
  const intruders = (post, r) => Object.values(bot.entities).filter(e => e !== bot.entity && e.position && hostile(e) && e.position.distanceTo(post) < r &&
    Math.abs(e.position.y - post.y) < 8 && !(e.unreachable > Date.now())).sort((a, b) => a.position.distanceTo(post) - b.position.distanceTo(post));
  // Un mostro dietro la roccia non è un pericolo e non si può colpire
  const inSight = e => {
    const eye = bot.entity.position.offset(0, 1.62, 0);
    return [0.3, 0.9].some(h => {
      const to = e.position.offset(0, (e.height || 1.8) * h, 0).minus(eye);
      const d = to.norm();
      return d < 1.5 || !bot.world.raycast(eye, to.scaled(1 / d), Math.max(0, d - 0.4));
    });
  };
  const face = e => bot.lookAt(e.position.offset(0, (e.height || 1.8) * 0.75, 0), true);

  // --- Creeper ---
  // Si accende sotto i 3 blocchi ed esplode dopo 30 tick; si spegne solo oltre i 7. Lo scudo alzato verso di lui para l'esplosione.
  const swellKey = bot.registry.entitiesByName.creeper.metadataKeys?.indexOf('swell_dir') ?? 16;
  const lit = c => Number(c.metadata?.[swellKey]) > 0;
  const creeperStats = { uccisi: 0, esplosi: 0, coinvolti: 0, delicati: 0, compagni: 0, danni: 0 };
  // La miccia si conta da quando si accende, anche se in quel momento il bot guardava altrove
  if (!bot.fuses) {
    bot.fuses = new WeakMap();
    bot.on('physicsTick', () => { for (const e of Object.values(bot.entities)) if (e.name === 'creeper') bot.fuses.set(e, lit(e) ? (bot.fuses.get(e) || 0) + 1 : Math.max(0, (bot.fuses.get(e) || 0) - 1)); });
  }
  const urgent = c => lit(c) && far(c.position) < 7.5;
  // Il più vicino, ma chi è già acceso passa davanti
  const creeper = r => Object.values(bot.entities).filter(e => e.name === 'creeper' && e.isValid && far(e.position) < r && Math.abs(e.position.y - bot.entity.position.y) < 3 && inSight(e))
    .sort((a, b) => urgent(b) - urgent(a) || far(a.position) - far(b.position))[0] || null;
  const SWORD = { wooden: 4, golden: 4, stone: 5, copper: 5, iron: 6, diamond: 7, netherite: 8 };
  // Punto lontano dal creeper, nella direzione più libera
  function wayOut(c) {
    const me = bot.entity.position;
    const away = Math.atan2(me.z - c.position.z, me.x - c.position.x);
    let best = null;
    for (const turn of [0, 0.6, -0.6, 1.2, -1.2]) {
      const dir = new Vec3(Math.cos(away + turn), 0, Math.sin(away + turn));
      const hit = bot.world.raycast(me.offset(0, 0.5, 0), dir, 7);
      const free = (hit ? hit.position.distanceTo(me) : 7) - Math.abs(turn);
      if (!best || free > best.free) best = { free, to: me.plus(dir.scaled(6)).offset(0, 1.6, 0) };
    }
    return best;
  }

  // keepSafe: punti che un'esplosione non deve danneggiare (cassa, posto protetto)
  async function fightCreeper(c, g, keepSafe = []) {
    const sword = items(/_sword$/).sort((a, b) => tier(b.name) - tier(a.name))[0];
    if (sword && bot.heldItem?.type !== sword.type) await bot.equip(sword, 'hand');
    const needed = Math.ceil(20 / (SWORD[sword?.name.split('_')[0]] || 1));
    const hasShield = worn('shield') > 0;
    const startHealth = bot.health;
    const fallen = [];
    let struck = null;
    let slain = false; // ucciso dai colpi: il server lo annuncia, per uno scoppio no
    const dead = e => { if (e === c) slain = true; else if (isHostile(e)) fallen.push({ t: Date.now(), id: e.id, pos: e.position.clone() }); };
    bot.on('entityDead', dead);
    setTimeout(() => bot.off('entityDead', dead), 40_000);
    const fragile = () => keepSafe.some(p => (p.center || p).distanceTo(spot) < (p.r || 5));
    const beside = () => friends().some(p => p.position.distanceTo(spot) < 6.5);
    const precious = () => fragile() || beside(); // con un compagno nella mischia lo scoppio non conviene mai
    const crowd = () => Object.values(bot.entities).filter(e => e !== bot.entity && e !== c && e.isValid && isHostile(e) && e.position.distanceTo(spot) < 5).length;
    let hits = 0, last = -99, up = false, spot = c.position.clone();
    const shield = on => { if (on !== up) { up = on; if (on) bot.activateItem(true); else bot.deactivateItem(); } };
    const move = o => { for (const k of ['forward', 'back', 'sprint', 'jump', 'left', 'right']) bot.setControlState(k, !!o[k]); };
    try {
      for (let tick = 0; tick < 500 && c.isValid && bot.health > 0 && !ctl.stop; tick++) {
        const d = far(c.position);
        if (d > 16) return false;
        if (!lit(c) && g.lascia?.()) return null;
        if (tick > 10 && !lit(c) && !mine4me(c)) return null; // ora è più vicino a un compagno: ci pensa lui
        spot = c.position.clone();
        const fuse = bot.fuses.get(c) || 0;
        const burning2 = Object.values(bot.entities).find(e => e !== c && e.name === 'creeper' && e.isValid && urgent(e));
        if (!lit(c) && swamped(g)) return null; // in mezzo alla folla: prima si sgancia
        if (burning2 && !lit(c)) return null; // se ne è acceso un altro: prima quello
        const ready = tick - last >= g.ritmo;
        // gli altri mostri addosso non aspettano: li colpisce tra una mossa e l'altra
        const other = ready && bot.nearestEntity(e => e !== bot.entity && e.name !== 'creeper' && hostile(e) && far(e.position) < 3.2 && inSight(e));
        const hitOther = async () => { shield(false); await face(other); bot.attack(other); struck = other.id; last = tick; };
        const hit = () => { shield(false); bot.attack(c); last = tick; hits++; };
        if (lit(c)) {
          const left = 30 - fuse;
          const bait = hasShield && g.esplodi && !precious() && crowd() >= (g.esca ?? 2); // conviene lo scoppio: colpisce anche gli altri
          const run = (!g.esplodi || !hasShield || precious()) && left > (7.5 - d) / 0.26 + 3 ? wayOut(c) : null;
          if (!bait && hits >= needed - 1 && ready && d < 3.4 && left > 3) { await face(c); hit(); } // l'ultimo colpo: lo distrugge prima
          else if (run && run.free > 7.5 - d) { shield(false); await bot.lookAt(run.to, true); move({ forward: 1, sprint: 1, jump: bot.entity.isCollidedHorizontally }); }
          else if (hasShield && left > 9) { // c'è ancora tempo: arretra e tiene a bada gli altri
            if (other) await hitOther(); else await face(c);
            move({ back: d < 6.5 });
          } else if (hasShield) { // lo scudo impiega 5 tick ad alzarsi; oltre i 6 blocchi l'esplosione non arriva
            if (d > 6.2 && other) await hitOther(); else {
              // con due creeper accesi lo scudo va in mezzo: copre tutto il davanti
              if (burning2 && far(burning2.position) < 6.2) await bot.lookAt(c.position.plus(burning2.position).scaled(0.5).offset(0, 1.2, 0), true); else await face(c);
              move({}); shield(d <= 6.2);
            }
          }
          else { await bot.lookAt(wayOut(c).to, true); move({ forward: 1, sprint: 1, jump: bot.entity.isCollidedHorizontally }); }
        } else {
          shield(false);
          await face(c);
          if (other && d > 4) { await hitOther(); move({ back: 1 }); }
          else if (ready && d <= g.distanzaCreeper) { hit(); move({ back: 1 }); }
          else if (!ready || d < 3) move({ back: d < 5 });
          else if (d > 7) { // si avvicina, ma smette appena il creeper è a tiro o si accende
            move({});
            const watch = setInterval(() => { if (!c.isValid || lit(c) || far(c.position) < 6) bot.pathfinder.setGoal(null); }, 50);
            await go(new goals.GoalFollow(c, 5), 3000).catch(() => check()).finally(() => clearInterval(watch));
            tick += 20;
          }
          else move({ forward: 1, sprint: d > 5, jump: bot.entity.isCollidedHorizontally && d > 4 });
        }
        holdLava();
        await sleep(1);
      }
    } finally {
      move({});
      shield(false);
      creeperStats.danni += Math.max(0, startHealth - bot.health);
    }
    if (c.isValid) return false;
    if (noted.has(c.id)) return true; // già contato da un compagno
    noted.add(c.id);
    if (!slain && far(spot) < 12) {
      creeperStats.esplosi++;
      if (fragile()) creeperStats.delicati++;
      if (beside()) creeperStats.compagni++;
      // mostri uccisi dallo scoppio: morti negli ultimi istanti lì attorno, tranne quello che ha appena colpito lui
      await sleep(3);
      creeperStats.coinvolti += fallen.filter(x => Date.now() - x.t < 500 && x.id !== struck && x.pos.distanceTo(spot) < 7).length;
      debug(`creeper esploso a ${far(spot).toFixed(1)} blocchi, salute ${bot.health}`); }
    else { creeperStats.uccisi++; debug(`creeper distrutto, salute ${bot.health}`); }
    return true;
  }

  // Cammina guardandosi intorno: si ferma appena stop() dice che c'è altro da fare
  const stroll = (goal, ms, stop) => {
    const watch = setInterval(() => { if (stop()) bot.pathfinder.setGoal(null); }, 100);
    return go(goal, ms).finally(() => clearInterval(watch));
  };
  // Mangiare in mezzo alla mischia: sotto 18 di fame le ferite non guariscono più, a pancia piena mezzo cuore ogni mezzo secondo.
  // Il morso dura un secondo e mezzo e i colpi non lo interrompono; la guardia intanto si allontana
  let roaming = false, biteAt = 0, bites = 0;
  const hungry = g => Date.now() > biteAt && count(FOOD) > 0 && (bot.food < 18 || (bot.food < 20 && bot.health < (g.mangia ?? 15))) && !creeper(5) && !urgentNear();
  const urgentNear = () => { const c = creeper(7.5); return c && lit(c); };
  async function bite() {
    const f = items(FOOD).sort((a, b) => points(b) - points(a))[0];
    if (!f) return;
    biteAt = Date.now() + 2000;
    bot.clearControlStates();
    if (roaming) {
      const me = bot.entity.position;
      const push = Object.values(bot.entities).filter(e => e !== bot.entity && e.position && hostile(e) && far(e.position) < 7)
        .reduce((v, e) => { const d = me.minus(e.position); d.y = 0; return v.plus(d.scaled(1 / Math.max(0.5, d.norm() ** 2))); }, new Vec3(0, 0, 0));
      if (push.norm() > 0.01) { await bot.lookAt(me.plus(push.scaled(5 / push.norm())).offset(0, 1.6, 0), true); bot.setControlState('forward', true); }
    }
    const ok = await chew(f, urgentNear); // un creeper acceso viene prima del pasto
    debug(`morso ${ok ? 'riuscito' : 'interrotto'}, salute ${bot.health.toFixed(0)}`);
    if (ok) { bites++; biteAt = 0; }
    bot.clearControlStates();
    const sword = items(/_sword$/).sort((a, b) => tier(b.name) - tier(a.name))[0];
    if (sword) await bot.equip(sword, 'hand').catch(() => {});
  }

  // --- Folla --- troppi addosso: corre verso il lato più libero, così i mostri si mettono in fila dietro di lui, poi si rigira
  let kites = 0, kiteAt = 0, lair = null; // lair = { post, r }: da dove non allontanarsi troppo
  const pack = r => Object.values(bot.entities).filter(e => e !== bot.entity && e.isValid && e.position && hostile(e) && far(e.position) < r && Math.abs(e.position.y - bot.entity.position.y) < 3);
  // Finché sta bene combatte: scappare sempre lascia solo accumulare i mostri. Si sgancia se la folla lo sta ferendo o è enorme
  let kiteHealth = 20;
  const swamped = g => {
    if (!roaming || !g.folla || urgentNear()) return false;
    if (Date.now() < kiteAt && bot.health > kiteHealth - 5) return false;
    const n = pack(4).length;
    return n >= g.folla + 4 || (n >= g.folla && bot.health <= (g.fiato ?? 13));
  };
  // Quanti passi liberi ci sono in quella direzione: niente muri, buche profonde, acqua o lava
  function freeSteps(dir, max = 7) {
    let y = Math.floor(bot.entity.position.y + 0.1);
    const full = p => at(p)?.boundingBox === 'block';
    for (let s = 1; s <= max; s++) {
      const q = bot.entity.position.plus(dir.scaled(s));
      const p = new Vec3(Math.floor(q.x), y, Math.floor(q.z));
      if (full(p)) { if (/fence|wall/.test(at(p).name) || full(p.offset(0, 1, 0)) || full(p.offset(0, 2, 0))) return s - 1; y++; continue; }
      if (full(p.offset(0, 1, 0))) return s - 1;
      let drop = 0;
      while (drop < 3 && !full(p.offset(0, -1 - drop, 0))) { if (/lava|water|fire/.test(at(p.offset(0, -drop, 0))?.name || '')) return s - 1; drop++; }
      if (drop >= 3 || /magma|lava|cactus/.test(at(p.offset(0, -1 - drop, 0))?.name || '')) return s - 1;
      y -= drop;
    }
    return max;
  }
  async function kite(g, room = g.respiro ?? 7) {
    kites++;
    const from = bot.health;
    bot.pathfinder.setGoal(null);
    bot.deactivateItem();
    let angle = null;
    try {
      for (let t = 0; t < 80 && bot.health > 0 && !ctl.stop && !urgentNear(); t++) {
        const mobs = pack(12);
        if (!mobs.some(e => far(e.position) < room)) break;
        if (t % 3 === 0) {
          const me = bot.entity.position;
          let best = null;
          for (let i = 0; i < 16; i++) {
            const a = i * Math.PI / 8, dir = new Vec3(Math.cos(a), 0, Math.sin(a));
            const steps = freeSteps(dir);
            if (!steps) continue;
            let cost = (7 - steps) * 0.5;
            for (const e of mobs) {
              let d = Infinity;
              for (let s = 1; s <= steps; s++) d = Math.min(d, me.plus(dir.scaled(s)).distanceTo(e.position) + s * 0.3); // chi è più avanti fa in tempo a spostarsi
              cost += (e.name === 'creeper' ? 2 : 1) * (3 / Math.max(0.6, d) ** 2 + 1 / Math.max(1, me.plus(dir.scaled(steps)).distanceTo(e.position)));
            }
            if (lair) cost += Math.max(0, me.plus(dir.scaled(steps)).distanceTo(lair.post) - lair.r) * 0.4;
            if (angle !== null) cost += Math.abs(Math.atan2(Math.sin(a - angle), Math.cos(a - angle))) * 0.3; // senza zig-zag
            if (!best || cost < best.cost) best = { cost, a };
          }
          if (!best) break;
          angle = best.a;
        }
        await bot.look(Math.atan2(-Math.cos(angle), -Math.sin(angle)), 0, true);
        bot.setControlState('forward', true);
        bot.setControlState('sprint', true);
        bot.setControlState('jump', !!bot.entity.isCollidedHorizontally);
        holdLava();
        await sleep(1);
      }
    } finally { bot.clearControlStates(); }
    if (hungry(g)) await bite(); // con un po' di spazio è il momento giusto per mangiare
    kiteAt = Date.now() + 3000; // poi combatte qualche secondo, a meno che non perda molta vita
    kiteHealth = bot.health;
    debug(`sganciato, salute da ${from.toFixed(0)} a ${bot.health.toFixed(0)}, addosso ${pack(4).length}`);
  }

  // Restituisce true se il nemico è sparito, false se non ce la fa, null se si interrompe per un creeper o per sganciarsi
  let crits = 0;
  async function duel(target, g, ms = 25_000, keepSafe = []) {
    if (target.name === 'creeper') return fightCreeper(target, g, keepSafe);
    const end = Date.now() + ms;
    let last = 0; // tick dell'ultimo colpo
    let tick = 0;
    const sword = items(/_sword$/).concat(items(/_axe$/)).sort((a, b) => tier(b.name) - tier(a.name))[0];
    if (sword && bot.heldItem?.type !== sword.type) await bot.equip(sword, 'hand');
    const shield = g.scudo && worn('shield');
    try {
      while (target.isValid && Date.now() < end && bot.health > 0 && !ctl.stop) {
        const d = far(target.position);
        const boom = creeper(Math.min(7, g.allarme));
        if (boom && (lit(boom) || mine4me(boom))) return null;
        if (water(headCell()) && (bot.oxygenLevel ?? 20) < 12) return null; // prima il fiato
        if (swamped(g)) { await kite(g); return null; }
        if (hungry(g)) { await bite(); tick += 35; continue; }
        if (g.lascia?.()) return null; // chi segue si sta allontanando
        if (d > g.raggio + 6) return false;
        if (bot.health <= g.ritirata) return false;
        if (d > 6) {
          bot.clearControlStates();
          await stroll(new goals.GoalFollow(target, 3), 6000, () => urgentNear() || foe(3.2) || (creeper(6) && mine4me(creeper(6)))).catch(() => {});
          if (target.isValid && foe(3.2) && far(target.position) > 6 && foe(3.2) !== target) return null; // uno più vicino gli è addosso
          if (bot.pathfinder.goal === null) await sleep(1);
          tick += 20;
          if (far(target.position) > 6 && target.isValid && Date.now() > end - ms + 12_000) return false;
          continue;
        }
        await face(target);
        const wait = tick - last;
        // colpo critico: salta poco prima che la spada sia carica e colpisce mentre ricade, una volta e mezza il danno
        // il colpo a terra è a spazzata e ferisce anche una persona lì accanto: vicino a lei si colpisce solo in salto
        const careful = !!g.amico && friends().some(p => p.position.distanceTo(target.position) < 2.6);
        const leap = (g.critico || careful) && !water(bot.entity.position.floored());
        const falling = !bot.entity.onGround && bot.entity.velocity.y < -0.08;
        const backing = wait < g.indietro;
        bot.setControlState('back', backing);
        bot.setControlState('forward', !backing && d > g.portata - 0.4);
        bot.setControlState('sprint', !backing && d > 4);
        bot.setControlState('jump', !backing && ((d > 2 && !!bot.entity.isCollidedHorizontally) || (!!leap && bot.entity.onGround && d <= g.portata + 1.6 && wait >= g.ritmo - 7 && (careful || !(d <= g.portata + 0.4 && wait >= g.ritmo)))));
        bot.setControlState('left', !!g.laterale && d < 4 && tick % 60 < 30);
        bot.setControlState('right', !!g.laterale && d < 4 && tick % 60 >= 30);
        holdLava();
        if (d <= g.portata + 0.4 && wait >= g.ritmo && (!leap || falling || (bot.entity.onGround && (!careful || wait > g.ritmo + 25)))) {
          if (falling) crits++;
          if (shield) bot.deactivateItem();
          bot.attack(target);
          last = tick;
        } else if (shield && wait === 2) bot.activateItem(true);
        await sleep(1);
        tick++;
      }
    } finally {
      bot.clearControlStates();
      if (shield) bot.deactivateItem();
    }
    return !target.isValid;
  }

  async function retreat(g) {
    const f = foe(12);
    if (f && roaming && g.folla) await kite(g, 11);
    else if (f) await stroll(new goals.GoalInvert(new goals.GoalFollow(f, 12)), 4000, urgentNear).catch(() => {});
    if (urgentNear()) return;
    await eat(19);
  }

  // Per minatore e contadino: si difende solo se il pericolo è vicino
  const defence = { ritirata: 5, portata: 2.9, ritmo: 13, indietro: 3, scudo: 1, laterale: 0, raggio: 8, distanzaCreeper: 3.2, esplodi: 1, allarme: 9, ...fight };
  defence.ritirata = Math.max(8, defence.ritirata); // chi lavora ha più da perdere di una guardia
  // Chi può fargli male adesso: chi è vicino, un creeper in arrivo o uno scheletro che lo ha sotto tiro
  const threat = () => [creeper(7), foe(5), alert && bot.nearestEntity(e => /skeleton|stray|bogged/.test(e.name || '') && e.isValid && far(e.position) < 11)]
    .find(e => e && !(e.unreachable > Date.now() && far(e.position) > 2.8) && inSight(e)); // chi è già addosso conta sempre
  // Scavo che non resta appeso: se un colpo lo sposta il server rifiuta lo scavo e mineflayer aspetterebbe per sempre.
  // E se arriva un nemico si smette subito, prima ci si difende
  const plainDig = bot.dig;
  const ourDig = async (block, ...rest) => {
    let why = '', watch;
    const until = Date.now() + (block ? bot.digTime(block) : 0) + 2500;
    try {
      watch = setInterval(() => {
        if (why) return;
        if (Date.now() > until) why = 'scavo rifiutato';
        else if (alert && !escaping && !freeing && !diver() && water(headCell()) && (bot.oxygenLevel ?? 20) < 14) why = 'senza aria';
        else if (alert && !fighting && !escaping && !burning && !freeing && !sealing && threat()) why = 'nemico';
        if (why) bot.stopDigging();
      }, 200);
      return await Promise.race([plainDig(block, ...rest), new Promise((_, no) => { const t = setInterval(() => { if (why) { clearInterval(t); no(new Error(why)); } else if (!watch) clearInterval(t); }, 100); })]);
    } finally { clearInterval(watch); watch = null; }
  };
  bot.dig = ourDig;
  // Al centro della sua casella: a cavallo di due il server non lascia mettere i blocchi accanto
  async function center() {
    const c = bot.entity.position.floored().offset(0.5, 0, 0.5);
    for (let i = 0; i < 14; i++) {
      const p = bot.entity.position;
      if (Math.max(Math.abs(p.x - c.x), Math.abs(p.z - c.z)) < 0.18) break;
      await bot.look(Math.atan2(p.x - c.x, p.z - c.z), 0, true);
      bot.setControlState('sneak', true);
      bot.setControlState('forward', true);
      await sleep(1);
    }
    bot.clearControlStates();
  }
  // Ferito con i nemici addosso: si chiude in un guscio di blocchi, mangia e guarisce. Il pathfinder poi riapre da solo
  let shelters = 0;
  let tidy = false; // il contadino poi smonta il guscio: non scava camminando e non deve rovinare il campo
  async function shelter() {
    if (items(FILLER).reduce((n, i) => n + i.count, 0) < 6 || !bot.entity.onGround || water(headCell())) return false;
    bot.pathfinder.setGoal(null);
    bot.clearControlStates();
    await center();
    const me = bot.entity.position.floored();
    const cells = SIX.slice(2).flatMap(d => [me.plus(d), me.plus(d).plus(UP)]);
    const roof = me.offset(0, 2, 0);
    if (cells.some(water)) return false;
    const open = () => cells.filter(p => at(p)?.boundingBox !== 'block');
    const placed = [...open(), roof, ...SIX.slice(2).map(d => roof.plus(d))].filter(p => !solid(p));
    const undo = async () => {
      if (!tidy) return;
      for (const p of placed) if (FILLER.test(at(p)?.name || '')) {
        const tool = bot.pathfinder.bestHarvestTool(at(p));
        if (tool) await bot.equip(tool, 'hand').catch(() => {});
        await bot.dig(at(p), true).catch(() => {});
      }
      await pickUp(4);
    };
    const f = foe(8);
    if (f) cells.sort((a, b) => a.distanceTo(f.position) - b.distanceTo(f.position));
    const put = async p => {
      check();
      const side = SIX.find(d => solid(p.plus(d)));
      const block = items(FILLER)[0];
      if (!side || !block || bot.health <= 0) return;
      if (!air(p)) await bot.dig(at(p), true).catch(() => {}); // una pianta al posto del blocco
      if (bot.heldItem?.type !== block.type) await bot.equip(block, 'hand');
      await Promise.race([bot.placeBlock(at(p.plus(side)), side.scaled(-1)).catch(() => {}), sleep(5)]);
    };
    for (let round = 0; round < 3 && open().length; round++) for (const p of open()) await put(p);
    if (open().length) { await undo(); return false; }
    // il tetto, se c'è dove appoggiarlo; all'aperto prima un gradino sopra una parete
    if (!solid(roof)) { if (!SIX.some(d => solid(roof.plus(d)))) await put(roof.plus(SIX[2])); await put(roof); }
    shelters++;
    debug(`al riparo con salute ${bot.health.toFixed(0)}`);
    for (let i = 0; i < 90 && bot.health < 18 && !open().length && (bot.food >= 18 || count(FOOD)); i++) { check(); await eat(19); await sleep(10); }
    await undo();
    return true;
  }
  async function safe() {
    check();
    if (water(headCell())) await surface();
    if (alert && openLava(4).length) await sealLava(4);
    for (let i = 0; i < (alert ? 10 : 4); i++) {
      const f = threat();
      if (!f) break;
      debug(`difesa da ${f.name}`);
      if (bot.health <= defence.ritirata && f.name !== 'creeper') { fighting = true; try {
          if (alert && await shelter()) break;
          // il guscio non si chiude perché uno è in mezzo: scappare scavando è peggio, prima elimina quello e poi riprova
          const close = alert && foe(4);
          if (close && close.name !== 'creeper') { await duel(close, { ...defence, ritirata: 0 }, 5000); continue; }
          await retreat(defence);
        } finally { fighting = false; } break; }
      fighting = true;
      try { if (await duel(f, { ...defence, raggio: 8 }, 8_000) === false) f.unreachable = Date.now() + 15_000; } finally { fighting = false; }
    }
    await eat();
    // ferito e senza nemici in vista: si ferma a riprendersi prima di continuare
    for (let i = 0; alert && i < 30 && bot.health < 13 && (bot.food >= 18 || count(FOOD)) && !threat() && !water(headCell()); i++) { check(); await eat(19); await sleep(10); }
  }

  async function pickUp(r = 6, test = null, stop = null) {
    for (let i = 0; i < 8; i++) {
      const d = bot.nearestEntity(e => e.name === 'item' && far(e.position) < r && !e.skipped && (!test || test(e)));
      if (!d || !bot.inventory.emptySlotCount()) return;
      if (stop?.()) return;
      await (stop ? stroll(near(d.position, 0), 5000, stop) : go(near(d.position, 0), 5000)).catch(() => check());
      await sleep(3);
      if (d.isValid) d.skipped = true;
    }
  }

  // --- MINATORE ---
  const oreIds = (min, avoid = []) => bot.registry.blocksArray.filter(b => {
    const m = b.name.match(/^(?:deepslate_)?(\w+)_ore$/);
    return m && !avoid.includes(m[1]) && (ORES[m[1]] || 0) >= min;
  }).map(b => b.id);
  const lavaNear = p => SIX.some(d => at(p.plus(d))?.name === 'lava');
  // Scavare accanto all'acqua allaga la galleria (da sotto non sale)
  const wetNear = p => !diver() && [SIX[0], ...SIX.slice(2)].some(d => water(p.plus(d)));
  const canMine = b => { const t = b.harvestTools; return !t || items(/_pickaxe$/).some(i => t[i.type]); };
  // Solo i minerali scoperti (grotte e pareti delle gallerie): niente vista a raggi X attraverso la roccia
  function* first(list, n) { for (const x of list) { if (n-- <= 0) return; yield x; } }
  function visibleOre(ids, r, skip) {
    return bot.findBlocks({ matching: ids, maxDistance: r, count: 80 })
      .find(p => !skip.has(`${p}`) && !lavaNear(p) && !wetNear(p) && SIX.some(d => air(p.plus(d)) || (diver() && water(p.plus(d)))) && canMine(at(p)));
  }
  const usablePick = () => items(/_pickaxe$/).some(sound);
  // I picconi buoni si consumano solo dove servono: se ne ha uno di pietra che basta, usa quello
  const fastest = bot.pathfinder.bestHarvestTool;
  bot.pathfinder.bestHarvestTool = block => {
    const best = fastest(block);
    if (!best || !/_pickaxe$/.test(best.name)) return best;
    const t = block.harvestTools;
    // Con un piccone sano di riserva finisce prima quelli quasi rotti, così non restano mozziconi nelle casse
    const left = i => i.maxDurability - (i.durabilityUsed || 0);
    const spare = items(/_pickaxe$/).some(sound);
    return items(/^(stone|wooden)_pickaxe$/).filter(i => (sound(i) || spare) && (!t || t[i.type])).sort((a, b) => left(a) - left(b))[0] || best;
  };

  // done = tappe già fatte: si salta fin lì
  function* tunnels(o, g, done = 0, dir = [1, 0]) {
    let n = 0;
    for (const p of plan(o, g, dir)) if (++n > done) yield p;
  }
  function* plan(o, g, [dx, dz] = [1, 0]) {
    // galleria principale in una direzione (all'inizio est), rami ai due lati
    for (let k = 1; ; k++) {
      const c = o.offset(dx * k * (g.passo + 1), 0, dz * k * (g.passo + 1));
      yield c;
      for (const s of [1, -1]) {
        const side = l => c.offset(dz * s * l, 0, dx * s * l);
        for (let l = 6; l < g.ramo; l += 6) yield side(l);
        yield side(g.ramo);
        yield c;
      }
    }
  }
  // Un lago di lava: tanta lava scoperta qui attorno
  const lavaLake = () => bot.findBlocks({ matching: bot.registry.blocksByName.lava.id, maxDistance: 12, count: 300 }).filter(p => air(p.plus(UP))).length >= 25;

  // I picconi quasi rotti lasciati nelle casse: li prende e li finisce lui (al massimo 6 addosso)
  async function stubs(home) {
    const old = () => items(/_pickaxe$/).filter(i => !sound(i)).length;
    if (!items(/_pickaxe$/).some(sound)) return;
    for (const pos of stores(home)) {
      if (old() >= 6 || bot.inventory.emptySlotCount() < 12) return;
      await withChest(pos, async box => {
        for (const i of box.containerItems().filter(i => /^(stone|wooden)_pickaxe$/.test(i.name) && !sound(i))) { if (old() >= 6) break; await bot.clickWindow(i.slot, 0, 1); await sleep(3); }
      }, 1).catch(e => { check(); debug(`cassa ${pos}: ${e.message}`); });
    }
  }
  const STONE = /^(cobblestone|cobbled_deepslate|blackstone)$/;
  const PICK = /^(stick|cobblestone|cobbled_deepslate|blackstone)$/;
  async function make(name, test, table) {
    const recipe = bot.recipesAll(bot.registry.itemsByName[name].id, null, at(table)).find(x => x.delta.every(d => d.count > 0 || (test.test(bot.registry.items[d.id].name) && count(bot.registry.items[d.id].name) >= -d.count)));
    if (!recipe) return false;
    await reachTo(table);
    await bot.craft(recipe, 1, at(table));
    await sleep(4);
    return true;
  }
  // In galleria con un solo piccone buono: posa il banco che porta con sé, se ne fa altri e lo riprende
  let forgeAt = 0;
  async function fieldForge() {
    if (Date.now() < forgeAt || !count('crafting_table') || count('stick') < 2 || count(STONE) < 3) return;
    forgeAt = Date.now() + 60_000;
    const me = bot.entity.position.floored();
    const cells = SIX.slice(2).map(d => me.plus(d)).filter(p => air(p) && at(p.offset(0, -1, 0))?.boundingBox === 'block' && !/chest|furnace|dripstone/.test(at(p.offset(0, -1, 0)).name));
    if (!cells.length) { forgeAt = Date.now() + 5000; return; }
    let made = 0, cell = cells[0];
    try {
      bot.pathfinder.setGoal(null);
      await bot.equip(items('crafting_table')[0], 'hand');
      await sleep(4);
      for (cell of cells) if (await bot.placeBlock(at(cell.offset(0, -1, 0)), UP).then(() => true, e => { debug(`banco in ${cell}: ${e.message}`); return false; })) break;
      await sleep(3);
      while (at(cell)?.name === 'crafting_table' && items(/_pickaxe$/).filter(sound).length < 4 && await make('stone_pickaxe', PICK, cell)) made++;
    } catch (e) { check(); debug(`banco: ${e.message}`); }
    if (at(cell)?.name === 'crafting_table') { await bot.dig(at(cell), true).catch(() => {}); await sleep(6); await pickUp(4); }
    if (made) say(`Mi sono fatto ${made} ${made > 1 ? 'picconi' : 'piccone'} qui in galleria.`);
  }
  // Pochi picconi: se li fabbrica con il pietrisco delle casse, i bastoni e un banco da lavoro vicino
  async function forge(home) {
    const goal = 4;
    const have = () => items(/_pickaxe$/).filter(sound).length;
    if (have() >= 3) return;
    const id = n => bot.registry.itemsByName[n].id;
    const table = bot.findBlocks({ point: home, matching: bot.registry.blocksByName.crafting_table.id, maxDistance: 16, count: 1 })[0];
    if (!table) { if (!have()) say('Mi servono picconi: con un banco da lavoro vicino alle casse me li faccio da solo.'); return; }
    const fetch = async (test, n) => {
      for (const pos of stores(home)) {
        if (count(test) >= n) return;
        await withChest(pos, async box => {
          let need = n - count(test); // con la cassa aperta l'inventario del bot non si aggiorna: conta da sé
          for (const i of box.containerItems().filter(i => test.test(i.name))) { if (need <= 0) break; const k = Math.min(i.count, need); await box.withdraw(i.type, null, k).then(() => { need -= k; }, () => {}); await sleep(2); }
        }, 1).catch(e => { check(); debug(`cassa ${pos}: ${e.message}`); });
      }
    };
    const n = goal - have();
    await fetch(/^stick$/, n * 2);
    if (count('stick') < n * 2) { await fetch(/_planks$/, 4); for (let i = 0; i < 2 && count('stick') < n * 2 && await make('stick', /_planks$/, table); i++); }
    if (count('stick') >= 2) await fetch(STONE, Math.min(n, count('stick') >> 1) * 3 + 6);
    let made = 0;
    while (have() < goal && await make('stone_pickaxe', PICK, table)) made++;
    if (made) say(`Mi sono fatto ${made} ${made > 1 ? 'picconi' : 'piccone'} di pietra.`);
    else if (!have()) say('Per farmi i picconi mi mancano i bastoni: mettine qualcuno (o delle assi) nella cassa.');
  }

  async function mine(home, target, g, ms = Infinity) {
    const end = Date.now() + ms;
    const begun = Date.now();
    const skip = new Set();
    const ids = oreIds(g.valoreMinimo, g.evita);
    const crumbs = [home]; // strada fatta, per tornare
    let travel = 0;
    let steps = null;
    let dig = null; // galleria in corso: inizio, tappe fatte, misure
    let trips = 0;
    let sinceTorch = 0;
    moves(digging);
    alert = true;

    // Un blocco di minerale; al secondo tentativo si avvicina scavando invece di cercare la visuale
    const take = async (pos, retry) => {
      const type = at(pos).type;
      try {
        await step(retry ? near(pos, 2) : new goals.GoalLookAtBlock(pos, bot.world, { reach: 4 }), 15_000);
        const tool = bot.pathfinder.bestHarvestTool(at(pos));
        if (tool) await bot.equip(tool, 'hand');
        if (lavaNear(pos) || wetNear(pos)) return false;
        for (let i = 0; i < 15 && !bot.entity.onGround; i++) await sleep(1); // a mezz'aria si scava 5 volte più piano
        if (at(pos).type === type) { await bot.dig(at(pos)); await sleep(4); await pickUp(5); }
        return true;
      } catch (e) { check(); debug(`saltato: ${e.message}`); return false; }
    };
    // Tutta la vena: dopo ogni blocco controlla quelli attorno, anche in diagonale, come chi scava intorno a un minerale trovato
    const vein = async first => {
      const kind = p => at(p)?.name.replace('deepslate_', '');
      const ore = kind(first);
      const seen = new Set([`${first}`]);
      const failed = new Set();
      const queue = [first];
      while (queue.length && !why()) {
        await safe();
        // prima i più vicini; quelli non riusciti si riprovano alla fine, da un altro punto
        queue.sort((a, b) => failed.has(`${a}`) - failed.has(`${b}`) || far(a) - far(b));
        const pos = queue.shift();
        if (kind(pos) === ore && !(canMine(at(pos)) && await take(pos, failed.has(`${pos}`)))) {
          if (failed.has(`${pos}`) || lavaNear(pos) || wetNear(pos)) skip.add(`${pos}`);
          else { failed.add(`${pos}`); queue.push(pos); }
          continue;
        }
        for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) {
          const p = pos.offset(x, y, z);
          if (!seen.has(`${p}`) && !skip.has(`${p}`) && kind(p) === ore) { seen.add(`${p}`); queue.push(p); }
        }
      }
    };
    // Minerali visti ma troppo duri per i picconi che ha: li segna e li riprende quando ne avrà uno migliore
    const left = journal?.get(target)?.left || {};
    const mineral = p => at(p)?.name.match(/^(?:deepslate_)?(\w+)_ore$/)?.[1];
    const base = p => p.distanceTo(home) < 10; // le pareti della stanza delle casse non si toccano
    const seen = (ok = () => true) => visibleOre(ids, g.vista, { has: k => { const p = new Vec3(...k.match(/-?\d+/g).map(Number)); return skip.has(k) || base(p) || !ok(p) || hot(p); } });
    // minerali vicino alla lava: non valgono il rischio
    const hot = p => bot.findBlocks({ point: p, matching: bot.registry.blocksByName.lava.id, maxDistance: count('water_bucket') ? 2 : 4, count: 1 }).length > 0;
    const note = () => {
      for (const p of bot.findBlocks({ matching: ids, maxDistance: g.vista, count: 80 })) {
        if (!left[`${p.x},${p.y},${p.z}`] && !canMine(at(p)) && !base(p) && !lavaNear(p) && SIX.some(d => air(p.plus(d)))) left[`${p.x},${p.y},${p.z}`] = mineral(p);
      }
      for (const k in left) { const p = new Vec3(...k.split(',').map(Number)); if (far(p) < g.vista && at(p) && !mineral(p)) delete left[k]; }
    };
    const NAMES = { redstone: 'redstone', gold: 'oro', diamond: 'diamanti', emerald: 'smeraldi', iron: 'ferro', lapis: 'lapislazzuli', copper: 'rame', coal: 'carbone' };
    // Una torcia ai suoi piedi, se lì vicino non ce n'è già una
    const lamp = async () => {
      const torch = items('torch')[0];
      const floor = bot.entity.position.floored().offset(0, -1, 0);
      if (!torch || at(floor)?.boundingBox !== 'block' || !air(floor.plus(UP))) return false;
      if (bot.findBlocks({ matching: b => /^(wall_)?torch$/.test(b.name), maxDistance: 8, count: 1 }).length) return true;
      await bot.equip(torch, 'hand');
      return bot.placeBlock(at(floor), UP).then(() => true, () => false);
    };
    const step = async (goal, t) => { await go(goal, t); crumbs.push(bot.entity.position.floored()); };
    // Scavo lontano dalla base (per esempio il carbone in alto): avanti e indietro con il teletrasporto
    const remote = !!warp && target.distanceTo(home) > 24;
    const outbound = async () => {
      const from = Date.now();
      if (remote && far(target) > 12 && await warp(target)) { crumbs.splice(0); crumbs.push(bot.entity.position.floored()); return; }
      // una tappa alla volta: il percorso intero sarebbe troppo lungo da calcolare
      for (let i = 0, bad = 0; i < 80 && bad < 5; i++) {
        await safe();
        const p = bot.entity.position;
        const flat = Math.hypot(target.x - p.x, target.z - p.z);
        if (flat < 3 && Math.abs(target.y - p.y) < 2) break;
        try {
          if (flat > 24) await step(new goals.GoalNearXZ(p.x + (target.x - p.x) / flat * 20, p.z + (target.z - p.z) / flat * 20, 3), 25_000);
          else if (Math.abs(target.y - p.y) > 10) await step(new goals.GoalY(Math.round(p.y + Math.sign(target.y - p.y) * 8)), 40_000);
          else await step(near(target, 2), 40_000);
          bad = 0;
        } catch (e) { check(); debug(`viaggio: ${e.message}`); bad++; if (bad >= 5) throw new Error(`Non riesco ad arrivare: ${e.message}`); await go(near(p.offset(Math.random() * 12 - 6, 0, Math.random() * 12 - 6), 2), 10_000).catch(() => check()); }
      }
      travel = Math.max(travel, Date.now() - from);
    };
    const back = async () => {
      if (remote && far(home) > 12 && await warp(home)) { crumbs.splice(0); crumbs.push(home); return; }
      let path = crumbs.splice(0).filter((p, i, a) => !i || p.distanceTo(a[i - 1]) > 1);
      let lost = 0; // tappe fallite di fila
      const rescue = async () => {
        if (!warp || !await warp(home)) return false;
        say('Non trovavo la strada di casa: sono tornato con il teletrasporto.');
        return true;
      };
      while (path.length) {
        await safe();
        // scorciatoia: il punto più vecchio già vicino
        const i = path.findIndex(p => far(p) < 14);
        const k = i >= 0 ? i : path.length - 1;
        await go(near(path[k], 1), 30_000).then(() => { lost = 0; }, () => { check(); lost++; });
        path = path.slice(0, k);
        if (lost >= 3 && await rescue()) { crumbs.push(home); return; }
      }
      try { await insist(home, 3, warp && far(home) > 24 ? 1 : 6); } catch (e) { check(); if (!await rescue()) throw e; }
      crumbs.push(home);
    };
    const why = () => (ctl.recall ? 'mi hai richiamato' : !usablePick() ? 'il piccone è quasi rotto' : bot.inventory.emptySlotCount() < 3 ? "l'inventario è pieno"
      : bot.health < 7 ? 'sono ferito' : bot.food < 6 && !count(FOOD) ? 'non ho più cibo' : worth(countItems(bot), LOOT) >= (g.bottino || Infinity) ? 'metto al sicuro il bottino' : Date.now() + Math.max(travel * 1.3, far(home) * 400) + 25_000 > end ? 'il tempo è finito' : '');
    // Butta il pietrisco in eccesso: ne tiene un po' per tappare la lava, il resto resta in galleria
    const throwRubble = async () => {
      const order = n => (n === 'cobblestone' ? 0 : n === 'cobbled_deepslate' ? 1 : 2);
      let kept = 0, tossed = 0;
      for (const i of items(RUBBLE).sort((a, b) => order(a.name) - order(b.name))) {
        if (kept < 32) { kept += i.count; continue; }
        tossed += i.count;
        await bot.tossStack(i);
      }
      if (tossed) debug(`butto via ${tossed} blocchi di pietrisco`);
    };
    // cosa tenere: attrezzi del mestiere, il resto va in cassa. Il pietrisco resta addosso e si butta prima di uscire
    const keep = n => (/_(pickaxe|sword|helmet|chestplate|leggings|boots)$/.test(n) || /_door$/.test(n) || n === 'shield' || n === 'torch' || n === 'stick' || n === 'crafting_table' || /^(water_)?bucket$/.test(n) || FOOD.test(n) || RUBBLE.test(n) ? 999 : 0);

    // Alla base: posa tutto tranne i minerali da cuocere, riempie le fornaci, poi posa il resto
    const settleLoot = async () => {
      if (ovens(home).length) {
        await store(home, n => (RAW.test(n) || COAL.test(n) ? 999 : keep(n)));
        await smelt(home).catch(e => { check(); debug(`fornaci: ${e.message}`); });
      }
      if (!await store(home, keep) && bot.inventory.emptySlotCount() < 6) throw new Error('Mi fermo: le casse qui vicino sono piene. Mettine un\'altra e riparto da solo.');
    };
    while (!trips || Date.now() + travel * 2 + 60_000 < end) {
      check();
      await takeKit(home, 'minatore');
      if (!trips) { await settleLoot(); await takeKit(home, 'minatore', 2); }
      await forge(home).catch(e => { check(); debug(`picconi: ${e.message}`); });
      await stubs(home);
      if (!usablePick()) throw new Error('Nelle casse non c\'è un piccone utilizzabile.');
      await throwRubble(); // appena prima di uscire, così non lo riprende
      await outbound();
      // Il diario della miniera: dopo un richiamo, una morte o un riavvio riprende la stessa galleria da dove era arrivato
      if (!dig) {
        const old = journal?.get(target);
        dig = old ? { o: new Vec3(...old.o), n: old.n, g: { passo: old.passo, ramo: old.ramo }, dir: old.verso || [1, 0], root: new Vec3(...(old.radice || old.o)), arm: old.braccio || 0 }
          : { o: bot.entity.position.floored(), n: 0, g, dir: [1, 0], root: bot.entity.position.floored(), arm: 0 };
        steps = tunnels(dig.o, dig.g, Math.max(0, dig.n - 1), dig.dir); // l'ultima tappa può essere rimasta a metà
        dig.n = Math.max(0, dig.n - 1);
      }
      if (!count('water_bucket')) say('Non ho un secchio d\'acqua: mettine uno nella cassa, è quello che mi salva se cado nella lava.');
      if (dig.n > 5 || dig.arm) {
        const pitch = dig.g.passo + 1;
        const last = [...first(plan(dig.o, dig.g, dig.dir), dig.n)].at(-1) || dig.o;
        say(`Torno alla mia galleria: ero arrivato a ${last}.`);
        // con le torce fa tappe più corte e illumina la strada; prima la galleria principale, poi quella laterale
        const hop = count('torch') ? Math.max(pitch, 9) : pitch * 3;
        const route = [];
        for (let x = dig.root.x; x < dig.o.x; x += hop) route.push(new Vec3(x, dig.o.y, dig.root.z));
        const deep = (last.x - dig.o.x) * dig.dir[0] + (last.z - dig.o.z) * dig.dir[1];
        for (let k = 0; k < Math.max(1, deep); k += hop) route.push(dig.o.offset(dig.dir[0] * k, 0, dig.dir[1] * k));
        for (const path of route) {
          if (count(RUBBLE) > 100) await throwRubble(); // anche per strada, o arriva in fondo già pieno
          if (why()) break;
          await step(near(path, 1), 25_000).catch(e => { check(); debug(`rientro in galleria: ${e.message}`); });
          await lamp();
          note();
          // quello che era rimasto indietro lungo la galleria, prima di scavare oltre
          // solo vicino alla galleria e per poco: inseguendo i minerali di una grotta non tornerebbe più
          const until = Date.now() + 90_000;
          const close = p => Math.abs(p.y - path.y) <= 5 && Math.abs(p.x - path.x) <= 12 && Math.abs(p.z - path.z) <= 12;
          for (let p; !why() && Date.now() < until && (p = seen(close));) await vein(p);
          journal?.set(target, { left });
        }
      }
      say(`Sono alla miniera (${bot.entity.position.floored()}), comincio a scavare.`);
      let blocked = 0;
      let turned = '';
      // Lago di lava o roccia che non si passa: galleria nuova di lato a quella principale, vicino a casa
      const turnAway = reason => {
        const arm = dig.arm + 1;
        const pitch = dig.g.passo + 1;
        const o = dig.root.offset(pitch * (4 + 3 * Math.floor((arm - 1) / 2)), 0, 0);
        dig = { o, n: 0, g: dig.g, dir: [0, arm % 2 ? -1 : 1], root: dig.root, arm };
        steps = tunnels(dig.o, dig.g, 0, dig.dir);
        save();
        turned = reason;
        say(`${reason}: lascio questa galleria e ne apro una nuova da ${o}, verso ${arm % 2 ? 'nord' : 'sud'}.`);
      };
      const save = () => journal?.set(target, { o: [dig.o.x, dig.o.y, dig.o.z], n: dig.n, passo: dig.g.passo, ramo: dig.g.ramo, verso: dig.dir, radice: [dig.root.x, dig.root.y, dig.root.z], braccio: dig.arm, left });
      while (!why()) {
        if (lavaLake()) { turnAway('Qui c\'è un lago di lava'); break; }
        await safe();
        if (count(RUBBLE) > 100) await throwRubble(); // libera lo zaino senza riportarlo a casa
        if (items(/_pickaxe$/).filter(sound).length < 2) await fieldForge();
        note();
        const pos = seen();
        if (pos) {
          debug(`minerale ${at(pos).name} ${pos}`);
          await vein(pos);
          continue;
        }
        const next = steps.next().value;
        debug(`galleria verso ${next}`);
        const from = bot.entity.position.clone();
        try { await step(near(next, 1), 25_000); blocked = 0; } catch (e) { debug(`galleria: ${e.message}`); // acqua, lava o vuoto: salta il ramo
          check();
          if (++blocked >= 8) { turnAway('Da qui non riesco ad andare avanti'); break; }
        }
        dig.n++;
        save();
        sinceTorch += from.distanceTo(bot.entity.position);
        if (sinceTorch > 9 && await lamp()) sinceTorch = 0;
      }
      say(`Torno alla base: ${why() || turned.toLowerCase() || 'zona bloccata'}.`);
      const tally = Object.values(left).reduce((m, n) => ({ ...m, [n]: (m[n] || 0) + 1 }), {});
      if (Object.keys(tally).length) say(`Ho lasciato indietro: ${Object.entries(tally).map(([n, k]) => `${k} ${NAMES[n] || n}`).join(', ')}. Con un piccone migliore nella cassa li prendo al prossimo giro.`);
      await throwRubble(); // lo lascia in galleria, non nelle casse
      await back();
      await settleLoot();
      trips++;
      say('Ho depositato tutto nella cassa.');
      if (ctl.recall) break;
    }
    return { trips, minutes: (Date.now() - begun) / 60_000 };
  }

  // --- CONTADINO ---
  // L'interno del recinto: tutto ciò che si raggiunge a piedi da accanto alla cassa senza attraversare staccionate.
  // La cassa può far parte del bordo: allora un lato è dentro e l'altro fuori
  function enclosure(home) {
    for (const d of SIX.slice(2)) {
      const inside = region(home.plus(d), home);
      if (inside) return inside;
    }
    return null;
  }
  function region(start, home) {
    const y = home.y;
    const wall = p => { const b = at(p); return !b || (b.boundingBox === 'block' && !/farmland/.test(b.name) && !GOURD.test(b.name)) || /fence|wall|gate/.test(b.name); };
    const seen = new Map();
    if (wall(start)) return null;
    const queue = [start];
    seen.set(`${start.x},${start.z}`, start);
    while (queue.length) {
      const p = queue.shift();
      for (const d of SIX.slice(2)) {
        const q = p.plus(d);
        const key = `${q.x},${q.z}`;
        if (seen.has(key) || wall(q)) continue;
        if (Math.abs(q.x - home.x) > 45 || Math.abs(q.z - home.z) > 45) return null; // recinto aperto
        seen.set(key, q);
        queue.push(q);
      }
    }
    return [...seen.values()].map(p => p.offset(0, y - p.y, 0));
  }

  const solid = p => at(p)?.boundingBox === 'block';
  const clearTop = p => { const b = at(p); return b && b.boundingBox !== 'block' && !/water|lava/.test(b.name); };
  // Quanto lavoro serve per spianare un quadrato; da 1000 in su il posto non va bene
  // Quanto lavoro serve per spianare: scava fino a TALL blocchi sopra il campo e riempie le buche profonde uno.
  // Un pendio più alto o un burrone si scartano; la terra per riempire deve bastare
  const TALL = 4;
  function siteWork(c, R, home) {
    let work = 0, holes = 0, soil = count('dirt');
    for (let x = -R; x <= R; x++) for (let z = -R; z <= R; z++) {
      const p = c.offset(x, 0, z);
      const b = at(p);
      if (!b || /water|lava/.test(b.name) || /water|lava/.test(at(p.offset(0, -1, 0))?.name || 'lava')) { work += 1000; continue; }
      if (p.equals(home) || /_fence$/.test(b.name)) continue;
      if (/chest|barrel|composter/.test(b.name)) { if (Math.max(Math.abs(x), Math.abs(z)) === R) work += 1000; continue; }
      if (/water|lava/.test(at(p.offset(0, 1, 0))?.name || '')) { work += 1000; continue; }
      for (let y = 0; y < TALL; y++) if (!clearTop(p.offset(0, y, 0))) { work++; if (/^(dirt|grass_block)$/.test(at(p.offset(0, y, 0)).name)) soil++; }
      if (solid(p.offset(0, TALL, 0))) work += 1000;
      if (!solid(p.offset(0, -1, 0))) { work += solid(p.offset(0, -2, 0)) ? 2 : 1000; holes++; }
    }
    return holes > soil ? work + 1000 : work;
  }
  const ringOf = (c, R) => { const out = []; for (let x = -R; x <= R; x++) for (let z = -R; z <= R; z++) if (Math.max(Math.abs(x), Math.abs(z)) === R) out.push(c.offset(x, 0, z)); return out; };
  // I campi già fatti: acqua al centro e staccionate tutto intorno
  function fieldsIn(cells, home) {
    const out = [];
    for (const c of [home, ...cells]) { // il primo campo ha la cassa al centro, sopra l'acqua
      if (at(c.offset(0, -1, 0))?.name !== 'water') continue;
      for (let R = 2; R <= 5; R++) {
        const ring = ringOf(c, R);
        if (ring.filter(p => /_fence$/.test(at(p)?.name || '')).length >= ring.length * 0.7) { out.push({ c, R }); break; }
      }
    }
    return out;
  }
  // --- Acqua per i campi ---
  const source = p => { const b = at(p); return b?.name === 'water' && Number(b.getProperties().level) === 0; };
  // Accanto a una buca, dal lato più vicino dove si sta in piedi
  const beside = async hole => {
    const spots = SIX.slice(2).map(d => hole.plus(d).plus(UP)).filter(q => solid(q.offset(0, -1, 0)) && clearTop(q)).sort((a, b) => far(a) - far(b));
    for (const q of spots) { try { return await go(new goals.GoalBlock(q.x, q.y, q.z), 8000); } catch { check(); } }
    return go(near(hole.offset(0, 1, 0), 2), 8000);
  };
  async function useOn(item, hole) {
    await bot.equip(items(item)[0], 'hand');
    await bot.lookAt(hole.offset(0.5, item === 'bucket' ? 0.8 : 0.1, 0.5), true);
    await sleep(2);
    bot.activateItem();
    await sleep(8);
    bot.deactivateItem();
  }
  async function digHole(hole) {
    await beside(hole);
    if (solid(hole)) { await bot.dig(at(hole), true); await sleep(4); }
  }
  async function pour(hole) { await digHole(hole); await useOn('water_bucket', hole); }
  // Pozzo infinito di 2x2 con la cassa sopra una delle quattro caselle: acqua in due angoli opposti e le altre si riempiono da sole.
  // Si attinge dall'angolo opposto alla cassa
  // Un solo blocco d'acqua sotto la cassa: si scava una buca accanto, da lì si apre sotto, si versa e si richiude la buca.
  // Così al centro è occupata una casella sola
  async function waterUnder(hole) {
    for (const d of SIX.slice(2)) {
      const side = hole.plus(d);
      if (!air(side.plus(UP)) || !solid(side.offset(0, -1, 0))) continue;
      await digHole(side);
      await go(new goals.GoalBlock(side.x, side.y, side.z), 8000); // dentro la buca: da qui vede sotto la cassa
      if (solid(hole)) { await bot.dig(at(hole), true); await sleep(4); }
      await useOn('water_bucket', hole);
      await sleep(4);
      const wetNow = source(hole);
      await beside(side);
      for (let i = 0; i < 3 && !solid(side) && count('dirt'); i++) {
        await bot.equip(items('dirt')[0], 'hand');
        await bot.placeBlock(at(side.offset(0, -1, 0)), UP).catch(() => {});
        await sleep(4);
      }
      debug(`acqua sotto la cassa: ${wetNow ? 'sì' : 'no'}, buca richiusa: ${solid(side) ? 'sì' : 'no'}`);
      return;
    }
  }
  const CORNERS = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
  const pool = (mid, [x, z]) => ({ mid, a: mid.offset(x, 0, 0), b: mid.offset(0, 0, z), far: mid.offset(x, 0, z) });
  const well = mid => CORNERS.map(k => pool(mid, k)).find(w => [w.mid, w.a, w.b, w.far].every(source));
  async function makeWell(mid) {
    const w = CORNERS.map(k => pool(mid, k)).find(q => [q.a, q.b, q.far].every(p => !/chest|barrel|composter/.test(at(p.plus(UP))?.name || '')));
    if (!w) return pour(mid.offset(1, 0, 0));
    for (const p of [w.a, w.b, w.far]) await digHole(p);
    await beside(w.a);
    if (solid(mid)) { await bot.dig(at(mid), true); await sleep(4); } // sotto la cassa, passando dalla buca accanto
    for (const p of [w.a, w.b]) if (count('water_bucket')) { await beside(p); await useOn('water_bucket', p); }
    await sleep(30);
    debug(`pozzo sotto la cassa ${well(mid) ? 'pronto' : 'non riuscito'}`);
    await fillBuckets(mid);
  }
  async function fillBuckets(mid) {
    for (let i = 0; i < 4 && count('bucket') && well(mid); i++) {
      const from = well(mid).far;
      await beside(from);
      await useOn('bucket', from);
      await sleep(15); // il tempo di riempirsi di nuovo
    }
    debug(`secchi pieni ${count('water_bucket')}, pozzo ancora pieno: ${!!well(mid)}`);
  }

  // Un altro campo accanto a quelli che ha, se nelle casse c'è tutto: staccionate e un secchio d'acqua (mai campi a secco)
  async function extend(home, g, fields) {
    const sites = [];
    for (const { c, R } of fields) for (const d of SIX.slice(2)) {
      const c2 = c.plus(d.scaled(2 * R));
      if (fields.some(f => Math.max(Math.abs(f.c.x - c2.x), Math.abs(f.c.z - c2.z)) < f.R + R)) continue;
      // si passa dal cancelletto, se è su questo lato: toglierlo non rompe il recinto e poi torna sul lato esterno
      const side = ringOf(c, R).filter(p => (d.x ? p.x === c.x + d.x * R && Math.abs(p.z - c.z) < R : p.z === c.z + d.z * R && Math.abs(p.x - c.x) < R));
      const own = side.find(p => /_fence_gate$/.test(at(p)?.name || ''));
      const gate = own || c.plus(d.scaled(R));
      if (!/_fence(_gate)?$/.test(at(gate)?.name || '')) continue;
      const work = siteWork(c2, R, home) + (ringOf(c2, R).some(p => p.equals(home)) ? 30 : 0); // meglio lasciare la cassa raggiungibile da fuori
      if (work < (2 * R + 1) ** 2 * 1.5) sites.push({ c: c2, R, d, gate, own: !!own, from: c, work, fences: ringOf(c2, R).filter(p => !/_fence|chest|barrel/.test(at(p)?.name || '')).length });
    }
    const site = sites.sort((a, b) => b.own - a.own || a.work - b.work)[0];
    if (!site) return 'spazio';
    await takeKit(home, 'contadino');
    const full = fields.map(f => f.c.offset(0, -1, 0)).find(well);
    if (!count('water_bucket') && full) await fillBuckets(full);
    if (!count('water_bucket')) return 'acqua';
    if (count(/_fence$/) < site.fences) return 'staccionate';
    await go(near(site.gate, 2), 15_000);
    await bot.dig(at(site.gate), true);
    await sleep(5);
    await pickUp(4);
    const ok = await buildField(home, g, site);
    if (!ok || !enclosure(home)) { // non si chiude: richiude il passaggio e torna al campo di prima
      await go(near(site.from, 1), 20_000).catch(() => check());
      const f = items(/_fence_gate$/)[0] || items(/_fence$/)[0];
      if (f && !/_fence/.test(at(site.gate)?.name || '')) { const q = site.gate.minus(site.d); await go(new goals.GoalBlock(q.x, q.y, q.z), 8000).catch(() => check()); await bot.equip(f, 'hand'); await bot.placeBlock(at(site.gate.offset(0, -1, 0)), UP).catch(() => {}); }
      return 'recinto';
    }
    return '';
  }

  // Senza recinto se lo costruisce: spiana, chiude con la staccionata, mette l'acqua al centro.
  // La cassa sta al centro sopra l'acqua, mai sul bordo: il contadino deposita senza uscire e il recinto non ha punti deboli.
  // Con ext = { c, R, gate } costruisce un campo accanto a uno esistente: un lato è in comune e gate è il passaggio
  async function buildField(home, g, ext = null) {
    const fences = count(/_fence$/);
    const y = home.y;
    let best = ext;
    // il più grande possibile con le staccionate che ha: un anello di raggio R ne usa 8R
    for (let R = Math.min(g.raggio, Math.floor(fences / 8)); R >= 2 && !best; R--) {
      const work = siteWork(home, R, home);
      if (work < (2 * R + 1) ** 2 * 0.5) best = { c: home, R, work };
    }
    if (!best) throw new Error(fences < 16 ? 'Per costruire il recinto servono almeno 16 staccionate nella cassa.' : 'Qui il terreno è troppo irregolare: sposta la cassa in un posto più piano.');
    const { c, R } = best;
    say(`Costruisco un campo di ${2 * R - 1}x${2 * R - 1} caselle intorno a ${c}.`);
    moves(gentle);
    const ring = p => Math.max(Math.abs(p.x - c.x), Math.abs(p.z - c.z));
    const all = [];
    for (let x = -R; x <= R; x++) for (let z = -R; z <= R; z++) all.push(c.offset(x, 0, z));
    // a serpentina, partendo dal lato più vicino: niente avanti e indietro
    const near0 = bot.entity.position;
    const flip = v => (near0.x > c.x ? -v : v);
    const order = () => all.slice().sort((a, b) => flip(a.x - b.x) || ((a.x - c.x) % 2 ? b.z - a.z : a.z - b.z));
    // il recinto si fa camminando lungo il perimetro, da un pezzo al suo vicino
    const turnOf = p => { const x = p.x - c.x, z = p.z - c.z; return z === -R ? x + R : x === R ? 2 * R + z + R : z === R ? 4 * R + R - x : 6 * R + R - z; };
    const around = list => { if (!list.length) return list; const first = turnOf(list.slice().sort((a, b) => far(a) - far(b))[0]); return list.sort((a, b) => (turnOf(a) - first + 8 * R) % (8 * R) - (turnOf(b) - first + 8 * R) % (8 * R)); };
    const door = ext ? c.plus(ext.d.scaled(R)).offset(ext.d.z ? 1 : 0, 0, ext.d.x ? 1 : 0) : c.offset(1, 0, -R);
    // chi costruisce resta all'interno
    const reach = async p => {
      const inner = new Vec3(Math.max(c.x - R + 1, Math.min(c.x + R - 1, p.x)), y, Math.max(c.z - R + 1, Math.min(c.z + R - 1, p.z)));
      if (ring(bot.entity.position.floored()) >= R) await go(near(c, 1), 12_000).catch(() => check());
      if (far(p) > 3.5) await go(near(inner, 1), 12_000);
    };
    const put = async (name, p) => {
      const item = items(name)[0];
      if (!item) return false;
      if (bot.heldItem?.name !== item.name) await bot.equip(item, 'hand');
      const side = [new Vec3(0, -1, 0), ...SIX.slice(2)].find(d => solid(p.plus(d)) && !/chest/.test(at(p.plus(d)).name));
      if (!side) return false;
      await bot.placeBlock(at(p.plus(side)), side.scaled(-1));
      return true;
    };
    let dug = 0;
    const plan = order(); // prima si scava, poi si riempie: così c'è la terra per le buche
    for (const p of [...plan, ...plan.filter(q => !solid(q.offset(0, -1, 0)))]) { // spiana
      check();
      try {
        for (let up = TALL - 1; up >= 0; up--) {
          const q = p.offset(0, up, 0);
          const b = at(q);
          if (b.name === 'air' || b.name === 'cave_air' || /chest|barrel|composter|fence/.test(b.name)) continue;
          await reach(p);
          const tool = bot.pathfinder.bestHarvestTool(b);
          if (tool) await bot.equip(tool, 'hand');
          await bot.dig(at(q), true);
          if (++dug % 12 === 0) await pickUp(5);
        }
        if (!solid(p.offset(0, -1, 0)) && !count('dirt')) await pickUp(8);
        if (!solid(p.offset(0, -1, 0))) { await reach(p); await put('dirt', p.offset(0, -1, 0)); }
      } catch (e) { check(); debug(`spianare ${p}: ${e.message}`); }
    }
    const missing = () => all.filter(p => ring(p) === R && !(ext && p.equals(ext.gate)) && !/_fence/.test(at(p)?.name || ''));
    for (let round = 0; round < 3 && missing().length; round++) {
      for (const p of around(missing())) {
        check();
        try {
          await reach(p);
          if (bot.entity.position.floored().equals(p)) await go(near(c.offset(1, 0, 0), 1), 8000);
          // un cancelletto, se c'è, serve al giocatore per entrare: il contadino non esce mai
          // Si orienta secondo lo sguardo di chi lo mette: bisogna stargli dritti davanti
          if (p.equals(door) && count(/_fence_gate$/)) { const q = p.minus(ext ? ext.d : new Vec3(0, 0, -1)); await go(new goals.GoalBlock(q.x, q.y, q.z), 8000); }
          if (!(p.equals(door) && await put(/_fence_gate$/, p))) await put(/_fence$/, p);
        } catch (e) { check(); debug(`staccionata ${p}: ${e.message}`); }
      }
    }
    // acqua: raggiunge 4 caselle per lato. Con due secchi il primo campo fa anche da pozzo infinito
    const hole = c.offset(0, -1, 0);
    if (at(hole)?.name !== 'water' && count('water_bucket')) {
      try {
        if (ext) await pour(hole);
        else if (FIELDS > 1 && count('water_bucket') >= 2) await makeWell(hole);
        else await waterUnder(hole);
      } catch (e) { check(); debug(`acqua: ${e.message}`); }
    }
    if (at(hole)?.name !== 'water') say('Manca l\'acqua al centro: mettimi due secchi pieni nella cassa.');
    // una torcia su ogni angolo del recinto: con la luce i mostri non nascono nel campo
    for (const [x, z] of [[-R, -R], [-R, R], [R, -R], [R, R]]) {
      const post = c.offset(x, 0, z);
      if (!count('torch') || !/_fence$/.test(at(post)?.name || '') || !air(post.plus(UP))) continue;
      try { await go(near(post, 2), 8000); await bot.equip(items('torch')[0], 'hand'); await bot.placeBlock(at(post), UP); } catch (e) { check(); debug(`torcia: ${e.message}`); }
    }
    await pickUp(8);
    if (missing().length) say(`Mancano ${missing().length} staccionate per chiudere il recinto.`);
    return missing().length === 0;
  }

  // --- Composter --- i semi in più diventano farina d'ossa
  const composter = home => bot.findBlocks({ point: home, matching: bot.registry.blocksByName.composter.id, maxDistance: 12, count: 1 })[0];
  // Lo mette sopra la cassa, che si apre lo stesso: tutto in una casella. Va bene anche se il giocatore ha messo la cassa sopra il composter
  async function placeComposter(home) {
    if (composter(home) || !count('composter')) return;
    if (!air(home.plus(UP))) return;
    try {
      await beside(home.minus(UP));
      await bot.equip(items('composter')[0], 'hand');
      bot.setControlState('sneak', true); // altrimenti aprirebbe la cassa
      await sleep(3);
      await bot.placeBlock(at(home), UP);
    } catch (e) { check(); debug(`composter: ${e.message}`); } finally { bot.setControlState('sneak', false); }
  }
  // Riempie e svuota il composter con quello che avanza; restituisce quanta farina ha ottenuto
  async function compost(home, spare) {
    const c = composter(home);
    if (!c) return 0;
    let made = 0;
    const level = () => Number(at(c)?.getProperties?.().level ?? 0);
    await beside((c.x === home.x && c.z === home.z ? home : c).minus(UP)); // da qui la farina che salta fuori si raccoglie da sola
    for (let i = 0; i < 80; i++) {
      check();
      if (threat()) break;
      if (level() === 7) { await sleep(22); if (level() === 7) break; continue; } // sta maturando
      const s = level() === 8 ? bot.heldItem : spare();
      if (level() < 8 && !s) break;
      if (s && bot.heldItem?.type !== s.type) await bot.equip(s, 'hand');
      const ready = level() === 8;
      if (ready) made++;
      await bot.activateBlock(at(c));
      await sleep(ready ? 14 : 2);
    }
    return made;
  }

  // Rinato o portato fuori dal suo recinto: rientra dal cancelletto e lo richiude, altrimenti entrano gli animali
  async function enter(home) {
    if (at(home.minus(UP))?.name === 'composter') home = home.minus(UP);
    const outside = () => { const c = enclosure(home), me = bot.entity.position.floored(); return c && !c.some(p => p.x === me.x && p.z === me.z) && !(me.x === home.x && me.z === home.z) ? c : null; };
    moves(gentle);
    if (far(home) > 14) await insist(home, 12);
    const cells = outside();
    if (!cells) return true;
    const isGate = p => /_fence_gate$/.test(at(p)?.name || '');
    const open = p => String(at(p)?.getProperties?.().open) === 'true';
    const doors = cells.flatMap(p => SIX.slice(2).map(d => ({ gate: p.plus(d), inner: p, deep: p.minus(d) }))).filter(x => isGate(x.gate)).sort((a, b) => far(a.gate) - far(b.gate));
    if (!doors.length) { say('Sono fuori dal recinto e non c\'è un cancelletto: mettine uno, così rientro.'); return false; }
    const { gate, inner, deep } = doors[0];
    const outer = gate.plus(gate.minus(inner));
    const before = gentle.canOpenDoors;
    try {
      await go(near(outer, 1), 40_000);
      gentle.canOpenDoors = true;
      if (!open(gate)) { await bot.lookAt(gate.offset(0.5, 0.5, 0.5), true); await bot.activateBlock(at(gate)); await sleep(4); }
      const spot = cells.some(p => p.x === deep.x && p.z === deep.z) ? deep : inner;
      await go(near(spot, 0), 10_000);
    } finally {
      gentle.canOpenDoors = before;
      if (open(gate) && far(gate) < 4.5 && far(gate.offset(0.5, 0, 0.5)) > 0.9) { await bot.lookAt(gate.offset(0.5, 0.5, 0.5), true).catch(() => {}); await bot.activateBlock(at(gate)).catch(() => {}); await sleep(3); }
    }
    return !outside();
  }

  // Fissa il punto di rinascita vicino a home: con il comando se il mondo glielo permette, altrimenti con un letto già lì
  async function settle(home) {
    const reply = (test, ms) => new Promise(done => {
      const end = v => { clearTimeout(t); bot.removeListener('message', on); done(v); };
      const on = m => { const k = JSON.stringify(m.json ?? m); if (test.test(k)) end(/spawnpoint\.success|set_spawn|Respawn point set|Set spawn point/i.test(k)); };
      const t = setTimeout(() => end(null), ms);
      bot.on('message', on);
    });
    if (!await enter(home).catch(() => { check(); return false; })) return false;
    if (far(home) > 3.5) await insist(home, 2, 3);
    let heard = reply(/spawnpoint|set_spawn|command\.unknown|command\.context|Set spawn point|Unknown or incomplete/i, 3000);
    const here = bot.entity.position.offset(0, 0.2, 0).floored(); // sulla terra zappata i piedi stanno appena sotto
    bot.chat(`/spawnpoint ${bot.username} ${here.x} ${here.y} ${here.z}`);
    if (await heard) return true;
    const bed = bot.findBlocks({ point: home, matching: b => /_bed$/.test(b.name), maxDistance: 8, count: 1 })[0];
    if (!bed) return false;
    await insist(bed, 2, 2);
    heard = reply(/set_spawn|Respawn point set/i, 3000);
    await bot.activateBlock(at(bed)); // di giorno fissa solo il punto, di notte si coricherebbe
    const ok = await heard;
    if (bot.isSleeping) await bot.wake().catch(() => {});
    return !!ok;
  }

  async function farm(home, g, ms = Infinity) {
    const end = Date.now() + ms;
    if (at(home.minus(UP))?.name === 'composter') home = home.minus(UP); // cassa sopra il composter: il campo si misura da terra
    moves(gentle);
    alert = true;
    tidy = true;
    const stats = { harvested: 0, planted: 0, tilled: 0 };
    progress.farm = stats; // leggibile anche se il lavoro viene interrotto
    let mark = Date.now();
    const time = {}; // secondi spesi per attività
    stats.tempi = time;
    const lap = k => { time[k] = Math.round(((time[k] || 0) + (Date.now() - mark) / 1000) * 10) / 10; mark = Date.now(); };
    for (let i = 0; i < 3 && !(await enter(home).catch(e => { check(); debug(`rientro: ${e.message}`); return false; })); i++) await sleep(40);
    fenced(home);
    await takeKit(home, 'contadino');
    const nearest = list => list.sort((a, b) => far(a) - far(b));
    // Più contadini nello stesso campo: a ognuno la sua parte di file. Chi l'ha finita aiuta nell'altra
    const split = (list, where = p => p) => {
      const crew = [bot.username, ...Object.values(bot.players).filter(p => p.entity && p.username !== bot.username && /^contadino\d?$/i.test(p.username) && p.entity.position.distanceTo(home) < 45).map(p => p.username)].sort();
      if (crew.length < 2) return list;
      const xs = [...new Set(cells.map(p => p.x))].sort((a, b) => a - b);
      const own = list.filter(e => crew[Math.floor(Math.max(0, xs.indexOf(Math.floor(where(e).x))) * crew.length / xs.length)] === bot.username);
      return own.length ? own : list;
    };
    const farmland = () => bot.findBlocks({ point: home, matching: bot.registry.blocksByName.farmland.id, maxDistance: 45, count: 900 }).filter(p => Math.abs(p.y + 1 - home.y) <= 2).map(p => p.plus(UP));
    const oldFences = () => bot.findBlocks({ point: home, matching: b => /_fence$/.test(b.name), maxDistance: 12, count: 120 });
    let closed = enclosure(home);
    stats.closed = !!closed;
    // Campo già fatto da qualcun altro (il suo ha la cassa al centro sopra l'acqua): lo cura com'è, senza cambiarne il disegno
    const given = farmland().length >= 4 && at(home.offset(0, -1, 0))?.name !== 'water';
    const memory = new Map(); // casella -> pianta che c'era: si ripianta la stessa
    const SEED_OF = { melon_stem: 'melon_seeds', attached_melon_stem: 'melon_seeds', pumpkin_stem: 'pumpkin_seeds', attached_pumpkin_stem: 'pumpkin_seeds' };
    const learn = p => { const n = at(p)?.name, s = SEED_OF[n] || CROPS[n]?.[0]; if (s) memory.set(`${p}`, s); };
    let plot = [], fruit = new Set();
    if (given) {
      plot = farmland();
      plot.forEach(learn);
      const tilled = new Set(plot.map(String));
      // accanto ai gambi le caselle non zappate sono per i frutti; una zolla calpestata in mezzo al campo invece si rizappa
      const sides = p => SIX.slice(2).map(d => p.plus(d));
      for (const p of plot) if (STEM.test(at(p)?.name || '')) for (const q of sides(p)) if (!tilled.has(`${q}`) && (at(q)?.name === 'air' || GOURD.test(at(q)?.name || ''))) fruit.add(`${q}`);
      const bare = new Map(plot.flatMap(sides).filter(q => !tilled.has(`${q}`) && !fruit.has(`${q}`) && at(q)?.name === 'air' && /^(dirt|grass_block)$/.test(at(q.offset(0, -1, 0))?.name || '') && sides(q).filter(x => tilled.has(`${x}`)).length >= 3).map(q => [`${q}`, q]));
      plot.push(...bare.values(), ...[...fruit].map(t => new Vec3(...t.match(/-?\d+/g).map(Number))));
      gentle.canOpenDoors = true; // la cassa può stare fuori dal recinto
    }
    // Cancelletti trovati chiusi: dopo essere passato li richiude, altrimenti entrano gli animali
    const gates = given ? bot.findBlocks({ point: home, matching: b => /_fence_gate$/.test(b.name), maxDistance: 24, count: 12 }).filter(p => at(p).getProperties().open === false || at(p).getProperties().open === 'false') : [];
    const shut = async () => {
      for (const p of gates) {
        const open = at(p)?.getProperties?.().open;
        const d = far(p.offset(0.5, 0, 0.5));
        if ((open === true || open === 'true') && d > 1.1 && d < 4) { await bot.activateBlock(at(p)).catch(() => {}); stats.cancelli = (stats.cancelli || 0) + 1; await sleep(3); }
      }
    };
    // Senza ricordo (casella vuota): come la pianta più vicina nella stessa fila, altrimenti la più vicina
    const same = p => {
      if (!memory.has(`${p}`)) {
        const known = [...memory].filter(([, s]) => !GOURD_SEEDS.test(s)).map(([t, s]) => { const [x, , z] = t.match(/-?\d+/g).map(Number); const a = Math.abs(x - p.x), b = Math.abs(z - p.z); return [a + b + (a && b ? 3 : 0), s]; }).sort((a, b) => a[0] - b[0])[0];
        if (known) memory.set(`${p}`, known[1]);
      }
      return memory.get(`${p}`);
    };
    // tra due mura naturali non c'è un vero recinto: serve almeno una staccionata
    if (!(closed && oldFences().length) && !farmland().length && oldFences().length < 4) {
      stats.closed = await buildField(home, g);
      closed = enclosure(home);
      moves(gentle);
    }
    // senza recinto chiuso cura solo i campi già zappati lì vicino
    const around = () => { // cassa fuori dal recinto: coltiva le caselle intorno alla staccionata
      const out = new Map();
      for (const f of oldFences()) for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) {
        const p = f.offset(x, 0, z);
        if (air(p) || CROPS[at(p)?.name]) out.set(`${p}`, p);
      }
      for (const p of farmland()) out.set(`${p}`, p);
      return [...out.values()];
    };
    lap('recinto');
    let cells = given ? plot : closed || around();
    let fields = closed && !given ? fieldsIn(cells, home) : [];
    // Campo grande recintato dal giocatore: zucche e angurie solo se ci sono i semi, in quattro file sul lato lontano dal cancelletto,
    // dove i frutti non chiudono il passaggio. Restituisce la fila di partenza e il verso
    const strip = () => {
      if (given || !closed || fields.length) return null;
      const xs = cells.map(p => p.x), lo = Math.min(...xs), hi = Math.max(...xs);
      if (hi - lo < 11) return null;
      const door = bot.findBlocks({ point: home, matching: b => /_fence_gate$/.test(b.name), maxDistance: 32, count: 8 }).filter(q => q.x >= lo - 1 && q.x <= hi + 1)[0];
      return door && door.x - lo < hi - door.x ? { x: hi, d: -1 } : { x: lo, d: 1 };
    };
    let band = strip();
    const wanted = () => (g.zucche > 0 || !!band) && (count(GOURD_SEEDS) > 0 || cells.some(p => STEM.test(at(p)?.name || '')));
    let gourds = wanted();
    // Ogni fila un tipo solo: la prima zucche, l'ultima angurie. Se di un tipo non c'è né seme né pianta, tutte e due le file dell'altro
    const lineSeed = p => {
      const own = p.x === band.x ? 'pumpkin' : 'melon', other = own === 'melon' ? 'pumpkin' : 'melon';
      const has = n => count(`${n}_seeds`) > 0 || cells.some(q => new RegExp(`^(attached_)?${n}_stem$`).test(at(q)?.name || ''));
      return `${has(own) ? own : other}_seeds`;
    };
    // Fa posto subito: taglia quello che cresce nelle quattro file, anche acerbo, e i gambi finiti nella fila sbagliata
    const clearBand = async () => {
      const wrong = p => {
        const role = roleOf(p), n = at(p)?.name || '';
        if (role === 'frutto') return !!CROPS[n] || STEM.test(n);
        if (role !== 'gambo') return false;
        const s = lineSeed(p);
        return count(s) > 0 && (!!CROPS[n] || (STEM.test(n) && !n.includes(s.replace('_seeds', ''))));
      };
      const list = split(cells.filter(wrong));
      if (list.length > 6) say(`Faccio posto a zucche e meloni: libero ${list.length} caselle.`);
      while (list.length && !threat()) {
        const p = nearest(list).shift();
        if (!wrong(p)) continue;
        try { await go(near(p, 3), 10_000); await shut(); await bot.dig(at(p), true); await sleep(1); if (roleOf(p) === 'gambo') await plant(p); } catch { check(); }
        if (drops(4.5).length >= 6) await gather(4.5, 6);
      }
    };
    // Zucche e angurie: una fila di piante e accanto una fila libera e non zappata, dove spuntano i frutti
    const roleOf = p => {
      if (given) return fruit.has(`${p}`) ? 'frutto' : GOURD_SEEDS.test(memory.get(`${p}`) || '') ? 'gambo' : 'coltura';
      if (!gourds) return 'coltura';
      if (band) {
        const k = (p.x - band.x) * band.d;
        if (k < 0 || k > 3) return 'coltura';
        const dirt = q => /^(dirt|grass_block|farmland)$/.test(at(q.offset(0, -1, 0))?.name || '');
        const stem = k === 0 || k === 3;
        return dirt(p) && dirt(p.offset((k === 0 || k === 2 ? 1 : -1) * band.d, 0, 0)) ? (stem ? 'gambo' : 'frutto') : 'coltura';
      }
      const f = fields.find(x => Math.max(Math.abs(p.x - x.c.x), Math.abs(p.z - x.c.z)) < x.R);
      if (!f || f.R < 4 || p.z === f.c.z) return 'coltura'; // la fila centrale resta libera per passare
      const k = f.R - 1 - (p.x - f.c.x); // file contate dal bordo
      if (k >= 2 * g.zucche) return 'coltura';
      // Dal bordo: pianta, vuota, vuota, pianta. Così ogni pianta tocca una sola casella libera e non ruba quella dell'altra.
      // Se una delle due caselle della coppia è acqua o composter, lì si semina grano e carote
      const soil = q => /^(dirt|grass_block|farmland)$/.test(at(q.offset(0, -1, 0))?.name || '');
      const stem = k % 4 === 0 || k % 4 === 3;
      const other = p.offset(k % 4 < 2 ? (stem ? -1 : 1) : (stem ? 1 : -1), 0, 0);
      return soil(p) && soil(other) ? (stem ? 'gambo' : 'frutto') : 'coltura';
    };
    say(given ? `Il campo c'è già: curo ${cells.length} caselle com'erano.` : closed ? `Il recinto è chiuso: curo ${cells.length} caselle.` : `Curo ${cells.length} caselle intorno alla staccionata.`);
    if (!cells.length) throw new Error('Non trovo un posto da coltivare.');
    const ripe = p => { const b = at(p); if (GOURD.test(b?.name || '')) return true; const c = CROPS[b?.name]; return c && Number(b.getProperties().age) >= c[1]; };
    const wet = p => { // l'acqua deve stare entro 4 caselle
      for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) for (let y = -1; y <= 0; y++) if (at(p.offset(x, y, z))?.name === 'water') return true;
      return false;
    };
    const seed = first => (first && items(first)[0]) || items(SEEDS).sort((a, b) => count(b.name) - count(a.name))[0];
    // Le piante uguali affiancate crescono a metà velocità: grano nelle file pari, il resto nelle dispari
    // Metà e metà: nelle file dispari, tra quelle che ha, la pianta che nel campo è più scarsa
    const grown = n => cells.filter(p => CROPS[at(p)?.name]?.[0] === n).length;
    // Campo grande recintato dal giocatore: ogni fila una coltura, a rotazione, così tutte hanno lo stesso spazio
    const PLANTS = { wheat_seeds: 'grano', carrot: 'carote', potato: 'patate', beetroot_seeds: 'barbabietole' };
    const kinds = new Set();
    let lane = null; // x della fila -> seme
    const share = () => {
      if (given || !closed || fields.length || !g.alterna) { lane = null; return; }
      const before = kinds.size;
      const fresh = Object.keys(PLANTS).filter(n => !kinds.has(n) && (count(n) > 0 || grown(n) > 0));
      fresh.forEach(n => kinds.add(n));
      const list = Object.keys(PLANTS).filter(n => kinds.has(n));
      const xs = [...new Set(cells.filter(p => roleOf(p) === 'coltura').map(p => p.x))].filter(x => !(gourds && band && (x - band.x) * band.d >= 0 && (x - band.x) * band.d < 4)).sort((a, b) => a - b);
      lane = list.length ? new Map(xs.map((x, i) => [x, list[i % list.length]])) : null;
      if (before && fresh.length) say(`Coltura nuova: ${fresh.map(n => PLANTS[n]).join(' e ')}. Divido il campo in parti uguali tra ${list.map(n => PLANTS[n]).join(', ')}.`);
    };
    // Una coltura con meno spazio del dovuto: le libera le sue file subito, una alla volta, finché ha semi in mano
    const balance = async () => {
      for (const n of lane ? kinds : []) {
        const mine = cells.filter(p => lane.get(p.x) === n && roleOf(p) === 'coltura');
        if (!count(n) || grown(n) >= mine.length * 0.9) continue;
        const swap = mine.filter(p => CROPS[at(p)?.name] && CROPS[at(p).name][0] !== n).sort((a, b) => a.x - b.x || a.z - b.z).slice(0, count(n));
        for (const p of split(swap)) {
          if (threat() || !count(n)) break;
          if (!CROPS[at(p)?.name] || CROPS[at(p).name][0] === n) continue; // ci ha già pensato l'altro contadino
          try { await go(near(p, 3), 10_000); await shut(); await bot.dig(at(p), true); await sleep(1); await plant(p); } catch { check(); }
          if (drops(4.5).length >= 6) await gather(4.5, 6);
        }
      }
    };
    const turn = p => {
      if (lane) return items(lane.get(p.x) || '')[0];
      if (Math.abs(p.x) % 2 === 0) return items('wheat_seeds')[0];
      const kinds = [...new Map(items(/^(carrot|potato|beetroot_seeds)$/).map(i => [i.name, i])).values()];
      return kinds.length > 1 ? kinds.map(i => [i, grown(i.name)]).sort((a, b) => a[1] - b[1])[0][0] : kinds[0];
    };
    // File del grano occupate da altro perché mancavano i semi: finché ce ne sono, i semi di grano si tengono tutti
    const usurped = () => (given || !g.alterna ? 0 : cells.filter(p => (lane ? lane.get(p.x) === 'wheat_seeds' : Math.abs(p.x) % 2 === 0) && CROPS[at(p)?.name] && at(p).name !== 'wheat').length);
    let owed = 0;
    async function plant(p, first) {
      const role = roleOf(p);
      if (role === 'frutto') return;
      const gourd = role === 'gambo' && (band ? items(lineSeed(p))[0] : items(p.z % 2 ? 'melon_seeds' : 'pumpkin_seeds')[0] || items(GOURD_SEEDS)[0]);
      if (role === 'gambo' && !gourd) return;
      const s = (given && items(memory.get(`${p}`) || same(p) || '')[0]) || gourd || (!given && g.alterna && turn(p)) || seed(first);
      if (!s || (!given && !wet(p.offset(0, -1, 0))) || at(p.offset(0, -1, 0))?.name !== 'farmland' || at(p)?.name !== 'air') return;
      await go(near(p, 3), 10_000);
      await shut();
      if (bot.heldItem?.name !== s.name) await bot.equip(s, 'hand');
      await bot.placeBlock(at(p.offset(0, -1, 0)), UP).then(() => stats.planted++).catch(() => {});
    }
    const keep = n => (/_(hoe|shovel)$/.test(n) || n === 'bone_meal' ? 999 : n === 'wheat_seeds' && owed > 5 ? 192 : /^(water_)?bucket$/.test(n) ? 2 : GOURD_SEEDS.test(n) ? 24 : /_(sword|helmet|chestplate|leggings|boots)$/.test(n) || n === 'shield' ? 999 : n === 'torch' ? 16 : n === 'composter' ? 1 : /_axe$/.test(n) ? 1 : SEEDS.test(n) ? Math.max(g.riserva, Math.min(64, empty)) : MEAL.test(n) ? 64 : 0);

    // Nove grani in una balla di fieno, nove fette in un'anguria: occupano nove volte meno. Serve un banco da lavoro nel campo:
    // sotto una cassa non toglie posto
    const PRESS = [['wheat', 'hay_block', 'balle di fieno'], ['melon_slice', 'melon', 'angurie intere']];
    let baleAt = 0;
    async function bale() {
      if (Date.now() < baleAt || threat()) return;
      baleAt = Date.now() + 30_000;
      const table = bot.findBlocks({ point: home, matching: bot.registry.blocksByName.crafting_table.id, maxDistance: 16, count: 5 }).find(p => Math.abs(p.y - home.y) <= 1 && (!yard || yard.some(c => Math.hypot(c.x - p.x, c.z - p.z) <= 2)));
      if (!table) return;
      const most = 126; // poche alla volta, così il campo non aspetta
      const left = Object.fromEntries(PRESS.map(([from]) => [from, 64])); // da lasciare sfusi nelle casse
      for (const pos of stores(home)) {
        if (PRESS.every(([from]) => count(from) >= most) || bot.inventory.emptySlotCount() < 6) break;
        await withChest(pos, async box => {
          for (const [from] of PRESS) {
            const have = box.containerItems().filter(i => i.name === from).reduce((t, i) => t + i.count, 0);
            const take = Math.min(have - left[from], most - count(from));
            left[from] = Math.max(0, left[from] - have);
            if (take > 0) await box.withdraw(bot.registry.itemsByName[from].id, null, take).catch(() => {});
          }
        }, 1).catch(() => check());
      }
      if (!PRESS.some(([from]) => count(from) >= 9)) return;
      await go(near(table, 2), 10_000);
      for (const [from, to, label] of PRESS) {
        let made = 0;
        while (count(from) >= 9 && bot.inventory.emptySlotCount() && !threat()) {
          check();
          const recipe = bot.recipesFor(bot.registry.itemsByName[to].id, null, 1, at(table))[0];
          if (!recipe) break;
          try { await bot.craft(recipe, 1, at(table)); made++; } catch (e) { check(); debug(`${label}: ${e.message}`); baleAt = Date.now() + 300_000; break; }
        }
        stats[to] = (stats[to] || 0) + made;
        if (made) console.log(`Fatte ${made} ${label}.`);
      }
    }
    // Casse del campo piene: porta il raccolto nel magazzino, con il teletrasporto. Nel campo ne lascia un po' per ripiantare
    let hauled = 0;
    async function haul() {
      const room = depot?.(home);
      if (!room || !warp || Date.now() < hauled) return false;
      hauled = Date.now() + 120_000;
      const CROP = /^(hay_block|wheat|carrot|potato|beetroot|melon_slice|melon|pumpkin)$/;
      const spot = bot.entity.position.offset(0, 0.2, 0).floored(); // la terra zappata è un po' più bassa di un blocco
      let total = 0;
      for (let trip = 0; trip < 3; trip++) {
        const left = { carrot: 128, potato: 128, beetroot: 128 };
        for (const pos of stores(home)) {
          await withChest(pos, async box => {
            for (const n of new Set(box.containerItems().map(i => i.name).filter(n => CROP.test(n)))) {
              const have = box.containerItems().filter(i => i.name === n).reduce((t, i) => t + i.count, 0);
              const size = bot.registry.itemsByName[n].stackSize;
              const take = Math.min(have - (left[n] || 0), Math.max(0, box.items().length ? 36 - box.items().length - 3 : 33) * size);
              left[n] = Math.max(0, (left[n] || 0) - have);
              if (take > 0) await box.withdraw(bot.registry.itemsByName[n].id, null, take).catch(() => {});
            }
          }, 1).catch(() => check());
          packed.delete(`${pos}`);
          if (bot.inventory.emptySlotCount() <= 4) break;
        }
        const mine = n => (CROP.test(n) ? Math.min(keep(n), 64) : 999);
        const load = () => bot.inventory.items().filter(i => CROP.test(i.name)).reduce((t, i) => t + i.count, 0);
        const before = load();
        if (!before || !await warp(room)) break;
        let ok = false;
        try { yard = null; ok = await store(chestsNear(room)[0] || room, mine, true); } finally {
          await warp(spot).catch(() => {});
          fenced(home);
        }
        total += before - load();
        if (!ok || before < 1000) break; // magazzino pieno, o nel campo ne resta poco
      }
      if (total) say(`Le casse del campo erano piene: ho portato ${total} pezzi di raccolto nel magazzino.`);
      if (total) await store(home, keep, true);
      return total > 0;
    }

    // caselle da coltivare ancora vuote: finché ce ne sono i semi non si depositano e non si apre un altro campo
    const vacant = () => cells.filter(p => roleOf(p) === 'coltura' && (at(p)?.name === 'air' || WEED.test(at(p)?.name || '')) && /^(farmland|dirt|grass_block)$/.test(at(p.offset(0, -1, 0))?.name || '') && wet(p.offset(0, -1, 0)));
    let empty = 0, reseed = 0, stock = 0;
    const skipped = new Map(); // caselle vuote già provate da poco
    // Da trasformare in farina d'ossa: i semi in più e le verdure prese apposta dalle casse (quelle appena raccolte no)
    const rot = {}; // verdura -> quante ne aveva addosso prima di prenderle
    const spare = () => bot.inventory.items().find(i => (i.name === 'beetroot_seeds' && count(i.name) > keep(i.name)) || count(i.name) > (rot[i.name] ?? Infinity));
    // Raccolto a terra: solo quello dentro il campo (o subito accanto), il più vicino per primo. Un oggetto non preso si riprova dopo poco
    const around1 = () => new Set(cells.flatMap(p => [-1, 0, 1].flatMap(x => [-1, 0, 1].map(z => `${p.x + x},${p.z + z}`))));
    let inField = around1();
    const drops = r => Object.values(bot.entities).filter(e => e.name === 'item' && e.isValid && far(e.position) < r && Math.abs(e.position.y - home.y) < 3
      && !(e.later > Date.now()) && inField.has(`${Math.floor(e.position.x)},${Math.floor(e.position.z)}`));
    async function gather(r, most = 60) {
      for (let i = 0; i < most && bot.inventory.emptySlotCount() && !threat(); i++) {
        const d = nearest(split(drops(r), e => e.position))[0];
        if (!d) return;
        check();
        await go(new goals.GoalNear(d.position.x, d.position.y, d.position.z, 1), 4000).catch(() => check());
        for (let t = 0; t < 12 && d.isValid; t++) { // appena caduto non si può prendere per mezzo secondo: intanto ci va sopra
          const me = bot.entity.position;
          if (Math.hypot(d.position.x - me.x, d.position.z - me.z) > 0.6) { await bot.look(Math.atan2(me.x - d.position.x, me.z - d.position.z), 0, true); bot.setControlState('forward', true); } else bot.setControlState('forward', false);
          await sleep(1);
        }
        bot.setControlState('forward', false);
        if (d.isValid) d.later = Date.now() + 4000;
      }
    }
    if (!given) await placeComposter(home).catch(() => check());
    if (drops(20).length) await gather(20).catch(() => check()); // dopo una morte: le sue cose sono ancora nel campo
    let refill = 0;
    let restock = Date.now() + 60_000, visited = false;
    let nextField = 0;
    let told = '';
    let checked = Date.now();
    while (Date.now() < end) {
      check();
      await safe();
      moves(gentle);
      if (!given && Date.now() - checked > 5000) {
        checked = Date.now();
        await enter(home).catch(e => { check(); debug(`rientro: ${e.message}`); }); // un giocatore l'ha portato fuori
        // Il giocatore ha spostato la staccionata: il campo è quello di adesso. Se in quel momento è aperta aspetta che la richiuda
        const now = enclosure(home);
        const known = new Set(cells.map(String));
        if (closed && now && (now.length !== cells.length || now.some(p => !known.has(`${p}`)))) {
          cells = now;
          fields = fieldsIn(cells, home);
          band = strip();
          inField = around1();
          fenced(home);
          stats.avvisato = false;
          const dry = cells.filter(p => at(p)?.name === 'air' && /^(farmland|dirt|grass_block)$/.test(at(p.offset(0, -1, 0))?.name || '') && !wet(p.offset(0, -1, 0))).length;
          say(`Il recinto è cambiato: ora curo ${cells.length} caselle.${dry > 5 ? ` ${dry} sono a più di 4 blocchi dall'acqua: mettine altra e le coltivo.` : ''}`);
        }
      }
      // zappa rotta: ne prende un'altra dalla cassa; se non ce ne sono riprova ogni minuto
      if (!count(/_hoe$/) && Date.now() > refill) {
        refill = Date.now() + 60_000;
        await takeKit(home, 'contadino');
        say(count(/_hoe$/) ? 'Ho preso una zappa nuova dalla cassa.' : 'Ho finito le zappe: mettine altre nella cassa.');
      }
// Quello che il giocatore ha aggiunto dopo: subito se qualcuno è passato dalla cassa, altrimenti una volta al minuto
      visited ||= Object.values(bot.players).some(p => p.entity && p.username !== bot.username && p.entity.position.distanceTo(home) < 6);
      if (chestsNear(home).length && (Date.now() > restock || (visited && Date.now() > restock - 50_000))) {
        restock = Date.now() + 60_000;
        visited = false;
        const meal = count('bone_meal');
        await takeKit(home, 'contadino', 3);
        if (count('bone_meal') > meal) say(`Ho preso ${count('bone_meal') - meal} farina d'ossa dalla cassa.`);
      }
      if (!gourds && band && wanted()) { gourds = true; say('Ho i semi di zucca o melone: preparo quattro file dal lato lontano dal cancelletto.'); }
      if (gourds && band) await clearBand();
      share();
      await balance();
      empty = vacant().length;
      owed = usurped();
      if (!count(SEEDS) && Date.now() > reseed && empty) { reseed = Date.now() + 45_000; await takeKit(home, 'contadino'); }
      const ready = split(cells.filter(ripe));
      if (ready.length >= g.minimoMaturi) {
        while (ready.length && Date.now() < end) {
          const p = nearest(ready).shift();
          if (!ripe(p)) continue; // già raccolta dall'altro contadino
          const crop = at(p).name;
          try {
            await go(near(p, 3), 10_000);
            await shut();
            if (GOURD.test(crop)) { const axe = items(/_axe$/)[0]; if (axe && bot.heldItem?.type !== axe.type) await bot.equip(axe, 'hand'); stats.frutti = (stats.frutti || 0) + 1; }
            await bot.dig(at(p), true);
            stats.harvested++;
            await sleep(2);
            await plant(p, CROPS[crop]?.[0]);
            // una casella rimasta vuota lì vicino (pianta rotta o calpestata): la ripara adesso, senza aspettare la fine del giro
            const gap = nearest(cells.filter(q => far(q) < 5 && at(q)?.name === 'air' && at(q.offset(0, -1, 0))?.name === 'farmland' && roleOf(q) !== 'frutto' && !(skipped.get(`${q}`) > Date.now())))[0];
            if (gap) { skipped.set(`${gap}`, Date.now() + 20_000); await plant(gap); }
            if (drops(4.5).length >= 4) await gather(4.5, 6); // raccoglie mentre miete, senza tornare indietro dopo
          } catch { check(); }
        }
      }
      if (drops(20).length) await gather(20);
      lap('raccolta');
      // Erba nelle caselle da coltivare: va tolta prima di zappare (e ogni tanto dà semi)
      for (const p of nearest(split(cells.filter(p => WEED.test(at(p)?.name || '') && /^(dirt|grass_block|farmland)$/.test(at(p.offset(0, -1, 0))?.name || ''))))) {
        if (Date.now() > end) break;
        if (!WEED.test(at(p)?.name || '')) continue;
        try {
          await go(near(p, 3), 10_000);
          await bot.dig(at(p), true);
          stats.erba = (stats.erba || 0) + 1;
          await sleep(1);
        } catch { check(); }
      }
      const hoe = items(/_hoe$/)[0];
      if (hoe) {
        const soil = nearest(cells.filter(p => roleOf(p) !== 'frutto' && (roleOf(p) !== 'gambo' || count(GOURD_SEEDS)) && /^(dirt|grass_block)$/.test(at(p.offset(0, -1, 0))?.name || '') && air(p) && (p.distanceTo(home) > 1.5 || at(home.offset(0, -1, 0))?.name === 'water') && wet(p.offset(0, -1, 0)))).slice(0, g.zappa);
        for (const p of split(soil)) {
          if (count(SEEDS) <= stats.tilled - stats.planted || !count(/_hoe$/)) break; // inutile zappare senza semi
          try {
            await go(near(p, 3), 10_000);
            if (!/_hoe$/.test(bot.heldItem?.name || '')) await bot.equip(items(/_hoe$/)[0], 'hand');
            await bot.activateBlock(at(p.offset(0, -1, 0)), UP);
            await sleep(3);
            if (at(p.offset(0, -1, 0))?.name === 'farmland') { stats.tilled++; await plant(p); }
          } catch { check(); }
        }
      }
      for (const p of nearest(split(cells.filter(p => at(p.offset(0, -1, 0))?.name === 'farmland' && at(p)?.name === 'air')))) {
        if (!(count(SEEDS) || count(GOURD_SEEDS)) || Date.now() > end) break;
        await plant(p).catch(() => check());
      }
      lap('semina');
      // Il di più diventa farina d'ossa: nelle casse lascia 96 semi di grano (servono anche alle galline), 16 degli altri e due stack di ogni verdura; il grano non lo tocca
      if (composter(home) && vacant().length <= cells.length * 0.05) {
        if (!spare() && Date.now() > stock) {
          stock = Date.now() + 120_000;
          const left = { wheat_seeds: 96, beetroot_seeds: 16, carrot: 128, potato: 128, beetroot: 128 };
          if (owed > 5) delete left.wheat_seeds;
          let room = 128;
          for (const pos of stores(home)) {
            if (room <= 0) break;
            await withChest(pos, async box => {
              for (const n of Object.keys(left)) {
                const have = box.containerItems().filter(i => i.name === n).reduce((t, i) => t + i.count, 0);
                const extra = Math.min(have - left[n], room);
                left[n] = Math.max(0, left[n] - have);
                if (extra <= 0) continue;
                if (n !== 'beetroot_seeds') rot[n] ??= count(n); // i semi di grano passano prima dalla cassa: servono alle galline
                await box.withdraw(bot.registry.itemsByName[n].id, null, extra).then(() => { room -= extra; }, () => {});
              }
            }, 1).catch(() => check());
          }
        }
        if (spare()) {
          const made = await compost(home, spare).catch(e => { check(); debug(`compost: ${e.message}`); return 0; });
          stats.farina = (stats.farina || 0) + made;
          if (made) say(`Ho fatto ${made} farina d'ossa con il composter.`);
        }
        for (const n in rot) delete rot[n]; // quello che è avanzato torna in cassa
        lap('compost');
      }
      // concime sulle piante non ancora mature
      for (const p of split(cells.filter(p => CROPS[at(p)?.name] && !ripe(p))).slice(0, 8)) {
        const meal = items('bone_meal')[0];
        if (!meal) break;
        await go(near(p, 3), 10_000).catch(() => check());
        await bot.equip(meal, 'hand');
        await bot.activateBlock(at(p)).then(() => { stats.concimate = (stats.concimate || 0) + 1; }).catch(() => {});
        await sleep(2);
      }
      await bale().catch(e => { check(); debug(`balle: ${e.message}`); });
      if (bot.inventory.items().some(i => i.count > keep(i.name))) {
        const done = await store(home, keep, !!depot?.(home));
        const all = stores(home), room = all.filter(p => !waits(packed, p)).length;
        if ((!done || room <= Math.floor(all.length / 4)) && !await haul() && !done) await store(home, keep);
      }
      await go(near(home, 2), 10_000).catch(() => check());
      await shut();
      lap('cassa');
      // tutto seminato: invece di aspettare e basta, ingrandisce la fattoria
      if (fields.length && fields.length < FIELDS && Date.now() > nextField && (bot.time.timeOfDay < 10_500 || bot.time.timeOfDay > 23_500) && !foe(16) && end - Date.now() > 150_000 && vacant().length <= 2) {
        const lack = await extend(home, g, fields).catch(e => { check(); debug(`campo nuovo: ${e.message}`); return 'errore'; });
        nextField = Date.now() + (lack ? 90_000 : 0);
        if (lack && lack !== told) { told = lack; say(lack === 'acqua' ? 'Per un altro campo mi serve acqua: con due secchi pieni nella cassa faccio un pozzo infinito.' : lack === 'staccionate' ? 'Per un altro campo mi servono altre staccionate nella cassa.' : `Non riesco ad aggiungere un campo (${lack}).`); }
        cells = enclosure(home) || cells;
        fields = fieldsIn(cells, home);
        stats.closed = !!enclosure(home);
        moves(gentle);
        lap('campi');
      }
      if (given) { stats.rispettate = `${[...memory].filter(([t, s]) => { const q = new Vec3(...t.match(/-?\d+/g).map(Number)), n = at(q)?.name; return (SEED_OF[n] || CROPS[n]?.[0]) === s; }).length}/${memory.size}`; stats.vuote = vacant().length; }
      stats.aTerra = drops(20).length;
      stats.campi = fields.length;
      stats.cassa = fields.some(f => f.c.equals(home)) ? 'centro' : 'altrove';
      if (process.env.DEBUG_RUOLI && stats.disegno !== `${fields.length}${empty > 2}`) {
        stats.disegno = `${fields.length}${empty > 2}`;
        const sign = p => { const n = at(p)?.name || '?'; return /chest|composter/.test(n) ? (/chest|composter/.test(at(p.plus(UP))?.name || '') ? (at(p.offset(0, -1, 0))?.name === 'water' ? '@' : 'P') : 'C') : /gate/.test(n) ? (/north|south/.test(at(p).getProperties().facing) === (/_fence/.test(at(p.offset(1, 0, 0))?.name || '') && /_fence/.test(at(p.offset(-1, 0, 0))?.name || '')) ? 'G' : 'g') : /fence/.test(n) ? '#' : at(p.offset(0, -1, 0))?.name === 'water' ? '~' : STEM.test(n) ? 'S' : CROPS[n] ? 'v' : GOURD.test(n) ? 'O' : at(p.offset(0, -1, 0))?.name === 'farmland' ? '.' : n === 'air' ? ' ' : 'x'; };
        for (let z = -16; z <= 16; z++) debug(Array.from({ length: 33 }, (_, x) => sign(home.offset(x - 16, 0, z))).join(''));
      }
      if (!stats.avvisato && !vacant().length && !cells.some(ripe)) { stats.avvisato = true; say('Tutto seminato: ora aspetto che cresca, poi raccolgo. Con la farina d\'ossa nella cassa faccio prima.'); }
      for (let i = 0; i < g.attesa && Date.now() < end; i++) { check(); await sleep(20); }
      lap('attesa');
    }
    return stats;
  }

  // --- MAGAZZINIERE ---
  // Riordina le casse della stanza: una categoria per cassa, oggetti uguali insieme, pile unite e in fila.
  // Sposta le pile con il maiusc+clic: i conti li fa il server, quindi non può perdere né duplicare niente
  let shelves = null; // cassa -> categorie, per "magazziniere elenco"
  // once: una stanza del giro; finisce quando è in ordine e dice cosa ha fatto invece di scriverlo in chat
  async function tidyUp(home, ledger, ms = Infinity, once = false) {
    let found = 0;
    const end = Date.now() + ms;
    // Una cassa doppia ha sempre lo stesso nome, da qualunque lato la si trovi
    const key = p => {
      const { type, facing } = at(p)?.getProperties() || {};
      const [x, z] = type === 'right' ? { north: [-1, 0], east: [0, -1], south: [1, 0], west: [0, 1] }[facing] : [0, 0];
      return `${p.x + x},${p.y},${p.z + z}`;
    };
    const foods = bot.registry.foodsByName;
    const POCKET = 27; // pile portate al massimo per giro
    const shelf = new Map(); // quello che ha visto nelle casse
    const later = new Map(); // casse occupate o irraggiungibili
    const trips = new Map(); // oggetto@cassa -> quante volte l'ha tolto da lì di recente
    const picked = (names, c) => { for (const name of names) { const n = `${name}@${c.key}`; const old = trips.get(n); trips.set(n, { n: old && Date.now() - old.t < 600_000 ? old.n + 1 : 1, t: Date.now() }); } };
    let told = false, dirty = true, seenAt = 0, stuck = 0, greeted = false;
    const simple = i => ({ slot: i.slot, name: i.name, count: i.count, stack: i.stackSize, odd: !!i.components?.length });
    // Le casse della stanza: vicine una all'altra. Quelle di altri bot, più lontane, restano fuori
    // Dentro un recinto (un campo, una stalla) sono invece tutte quelle che si toccano da lì, anche se lontane tra loro
    const room = () => {
      const here = fencedChests(bot.entity.position.offset(0, 0.2, 0).floored(), home);
      if (here.some(p => p.equals(home))) return here;
      const all = stores(home), out = [home];
      for (let k = 0; k < out.length; k++) for (const p of all) if (!out.some(q => q.equals(p)) && Math.abs(p.y - out[k].y) <= 2 && Math.hypot(p.x - out[k].x, p.z - out[k].z) <= 7.5) out.push(p);
      // Quelle appese al soffitto non si toccano: dal pavimento non ci arriva
      const low = Math.min(...out.map(p => p.y));
      return out.filter(p => p.y - low <= 4 && all.some(q => q.equals(p)));
    };
    const visit = (p, fn) => withChest(p, async box => {
      await fn(box);
      await sleep(2);
    }, 1);
    const look = p => visit(p, async box => { shelf.set(key(p), { key: key(p), pos: p, size: box.inventoryStart, items: box.containerItems().map(simple) }); });
    const refresh = async p => { try { await look(p); return true; } catch (e) { check(); shelf.delete(key(p)); later.set(key(p), Date.now() + 60_000); debug(`cassa ${p}: ${e.message}`); return false; } };
    const shift = async slot => { await bot.clickWindow(slot, 0, 1); await sleep(3); };
    const carried = () => bot.inventory.items().map(simple);
    // Mette giù quello che porta: ogni pila nella sua cassa, o in mancanza d'altro dove c'è posto
    const drop = async (p, test) => {
      await visit(p, async box => { for (const i of box.items().filter(test)) await shift(i.slot); }).catch(e => { check(); later.set(key(p), Date.now() + 60_000); debug(`posare in ${p}: ${e.message}`); });
      await refresh(p);
    };
    const someone = () => Object.values(bot.players).some(p => p.entity && p.username !== bot.username && [...shelf.values()].some(c => p.entity.position.distanceTo(c.pos) < 5));
    moves(gentle);
    while (Date.now() < end) {
      check();
      const around = room();
      if (someone()) dirty = true;
      // Riguarda le casse se qualcuno è passato di lì, altrimenti ogni 3 minuti
      if (!shelf.size || (dirty && Date.now() - seenAt > 15_000) || Date.now() - seenAt > 180_000) {
        const before = JSON.stringify([...shelf.values()].map(c => c.items));
        for (const k of [...shelf.keys()]) if (!around.some(p => key(p) === k)) shelf.delete(k);
        for (const p of around) { check(); if (!(later.get(key(p)) > Date.now())) await refresh(p); }
        seenAt = Date.now();
        dirty = false;
        if (JSON.stringify([...shelf.values()].map(c => c.items)) !== before) stuck = 0;
      }
      if (!shelf.size) throw new Error('Non arrivo a nessuna cassa: portami dentro la stanza del magazzino.');
      const chests = [...shelf.values()];
      const { labels, allowed } = planShelves(chests, ledger?.get(home) || {}, carried(), foods);
      shelves = labels;
      ledger?.set(home, Object.fromEntries([...labels]));
      // Un oggetto tolto già 3 volte dalla stessa cassa resta dov'è per 10 minuti: meglio una pila fuori posto che un giro senza fine
      const wrong = c => c.items.filter(i => !allowed.get(i.name)?.includes(c.key) && !(trips.get(`${i.name}@${c.key}`)?.n >= 3 && Date.now() - trips.get(`${i.name}@${c.key}`).t < 600_000));
      const bag = carried();
      if (bag.length) {
        // la cassa per cui porta più pile e che ha ancora posto
        const fits = c => bag.filter(i => allowed.get(i.name)?.includes(c.key) && (c.items.length < c.size || c.items.some(x => x.name === i.name && x.count < x.stack))).length;
        const best = chests.map(c => [c, fits(c)]).filter(([, n]) => n).sort((a, b) => b[1] - a[1])[0]?.[0];
        if (best) { await drop(best.pos, i => allowed.get(i.name)?.includes(best.key)); if (carried().reduce((t, i) => t + i.count, 0) < bag.reduce((t, i) => t + i.count, 0)) continue; }
        // le sue casse sono occupate da altra roba: se ha le tasche libere le svuota, altrimenti posa dove capita
        const blocked = chests.filter(c => bag.some(i => allowed.get(i.name)?.includes(c.key)) && wrong(c).length).sort((a, b) => wrong(b).length - wrong(a).length)[0];
        if (blocked && bot.inventory.emptySlotCount() > 8 && stuck < 6) {
          stuck++;
          const names = new Set(wrong(blocked).map(i => i.name));
          picked(names, blocked);
          await visit(blocked.pos, async box => { for (const i of box.containerItems().filter(i => names.has(i.name)).slice(0, bot.inventory.emptySlotCount() - 4)) await shift(i.slot); }).catch(e => { check(); debug(e.message); });
          await refresh(blocked.pos);
          continue;
        }
        const free = chests.filter(c => c.items.length < c.size).sort((a, b) => (b.size - b.items.length) - (a.size - a.items.length))[0];
        if (!free && once) return { found, rest: found, full: true };
        if (!free) { say('Le casse del magazzino sono tutte piene: aggiungine una.'); await sleep(600); dirty = true; continue; }
        await drop(free.pos, () => true);
        stuck = 9;
        continue;
      }
      // Prende dalla cassa con più roba fuori posto
      const messy = stuck > 8 ? null : chests.filter(c => wrong(c).length && !(later.get(c.key) > Date.now())).sort((a, b) => wrong(b).length - wrong(a).length)[0];
      if (messy) {
        if (!told) { told = true; found = chests.reduce((t, c) => t + wrong(c).length, 0); if (!once) say(`Metto in ordine ${chests.length} casse: ${found} pile fuori posto.`); }
        const names = new Set(wrong(messy).slice(0, POCKET).map(i => i.name));
        picked(names, messy);
        await visit(messy.pos, async box => { for (const i of box.containerItems().filter(i => names.has(i.name)).slice(0, POCKET)) await shift(i.slot); }).catch(e => { check(); later.set(messy.key, Date.now() + 60_000); debug(e.message); });
        await refresh(messy.pos);
        continue;
      }
      // Tutto al suo posto: ordina l'interno di una cassa alla volta, togliendo tutto e rimettendolo in fila
      const loose = chests.find(c => !isSorted(c.items) && c.items.length <= POCKET + 5 && !(later.get(c.key) > Date.now()));
      if (loose) {
        await visit(loose.pos, async box => {
          for (const i of box.containerItems()) await shift(i.slot);
          if (box.containerItems().length) return;
          for (const i of box.items().map(simple).sort(shelfOrder)) await shift(i.slot);
        }).catch(e => { check(); debug(e.message); });
        await refresh(loose.pos);
        if (!isSorted(shelf.get(loose.key)?.items || [])) later.set(loose.key, Date.now() + 600_000); // non insiste
        continue;
      }
      if (once) return { found, rest: chests.reduce((t, c) => t + wrong(c).length, 0) };
      if (!told && !greeted) say(`${chests.length === 1 ? 'Qui vedo una cassa sola, ed è' : `Qui vedo ${chests.length} casse, e sono`} già in ordine. Resto e le riguardo ogni 3 minuti.`);
      greeted = true;
      if (told) {
        told = false;
        const rest = chests.reduce((t, c) => t + wrong(c).length, 0);
        say(rest ? `Ho fatto il possibile: restano ${rest} pile fuori posto. Serve più spazio, aggiungi una cassa.` : 'Magazzino in ordine. Scrivi "magazziniere elenco" per sapere dove sta cosa.');
      }
      await sleep(40);
    }
  }

  // --- ALLEVATORE ---
  // Casse, forni... che si toccano restando dentro il recinto, dovunque siano: nessuna posizione è scritta nel codice
  const touches = (cells, p) => p.y >= cells[0].y - 1 && p.y <= cells[0].y + 2 && cells.some(c => Math.hypot(c.x - p.x, c.z - p.z) <= 2);
  const penAt = p => { const cells = region(p, p); return cells && cells.length < 1500 ? cells : null; };
  // Come penChests, ma solo se attorno c'è davvero una staccionata: una stanza di casa ha le sue regole
  const fencedChests = (p, home) => {
    const cells = penAt(p);
    const fence = cells && bot.findBlocks({ point: p, matching: b => /_fence$|_wall$/.test(b.name), maxDistance: 24, count: 200 }).filter(q => Math.abs(q.y - p.y) <= 1 && cells.some(c => Math.abs(c.x - q.x) + Math.abs(c.z - q.z) === 1)).length;
    return fence >= 4 ? stores(home, q => touches(cells, q)) : []; // da home: di una cassa doppia si prende sempre la stessa metà
  };
  const penChests = p => { const cells = penAt(p); return cells ? stores(p, q => touches(cells, q)) : []; };
  // Sta dentro il recinto e non apre mai i cancelletti. Dà da mangiare alle coppie e, quando una specie è numerosa, ne macella una parte.
  // Cibo per gli animali e raccolto passano dal magazzino (con il teletrasporto) o, se non c'è, dalle casse vicine
  async function ranch(home, target, g, ms = Infinity) {
    const end = Date.now() + ms;
    moves(gentle);
    alert = true;
    const xz = p => `${Math.floor(p.x)},${Math.floor(p.z)}`;
    const beasts = () => Object.values(bot.entities).filter(e => DIET[e.name] && e.isValid);
    const meta = (e, key) => e.metadata?.[bot.registry.entitiesByName[e.name]?.metadataKeys?.indexOf(key)];
    // Il recinto: quello del posto dato, altrimenti quello chiuso con l'animale più vicino
    const pen = () => {
      for (const p of [target, ...beasts().map(e => e.position.floored()).sort((a, b) => a.distanceTo(target) - b.distanceTo(target)).slice(0, 12)]) {
        const cells = penAt(p);
        if (cells) return cells;
      }
      return null;
    };
    await sleep(20);
    let cells = pen(), inside = new Set((cells || []).map(xz));
    if (!cells) throw new Error('Non trovo un recinto chiuso con gli animali: mandami dentro il recinto e controlla che i cancelletti siano chiusi.');
    yard = cells;
    const middle = () => [...cells].sort((a, b) => a.distanceTo(target) - b.distanceTo(target)).find(p => clearTop(p) && clearTop(p.plus(UP)) && solid(p.minus(UP))) || cells[0];
    // Conta anche l'altezza: sopra il recinto può esserci una stanza
    const inPen = () => inside.has(xz(bot.entity.position)) && Math.abs(bot.entity.position.y - cells[0].y) < 2;
    const back = async () => { if (!inPen() && !(warp && await warp(middle()))) throw new Error('Sono fuori dal recinto e non ho il permesso per il teletrasporto: portami dentro.'); };
    const flock = () => beasts().filter(e => inside.has(xz(e.position)) && Math.abs(e.position.y - cells[0].y) < 2);
    await back();
    await takeKit(home, 'allevatore');

    const rest = new Map(); // animale -> quando può accoppiarsi di nuovo
    const babies = new Set();
    const meals = new Map(); // cucciolo -> pasti già dati: ognuno lo fa crescere un po' prima
    let first = true, supplied = 0, tidied = Date.now(), cooked = 0, lonely = '';
    const FEED = [...new Set(Object.values(DIET).flat())];
    // Quello che non gli serve: tiene la sua attrezzatura (la migliore), un po' di cibo e il mangime
    const surplus = () => {
      const kit = KIT.allevatore.map(([t, n]) => [t, n - worn(t)]), feed = {}, out = {};
      for (const i of bot.inventory.items().sort((a, b) => tier(b.name) - tier(a.name) || points(b) - points(a))) {
        let n = i.count;
        for (const e of kit) if (n > 0 && e[1] > 0 && (e[0] instanceof RegExp ? e[0].test(i.name) : e[0] === i.name)) { const k = Math.min(n, e[1]); e[1] -= k; n -= k; }
        if (n > 0 && FEED.includes(i.name)) { const k = Math.min(n, 64 - (feed[i.name] || 0)); feed[i.name] = (feed[i.name] || 0) + k; n -= k; }
        if (n > 0) out[i.name] = (out[i.name] || 0) + n;
      }
      return out;
    };
    const goods = () => Object.keys(surplus());
    // solo per le specie che possono ancora crescere di numero
    const wanted = () => { const l = flock().map(e => e.name); return [...new Set(l)].filter(k => l.filter(n => n === k).length < g.massimo && !DIET[k].some(n => count(n) >= 2)); };
    // La sua dispensa: le casse che tocca dal recinto. Ricorda cosa c'è dentro, così sa dove va ogni cosa
    const pantry = new Map();
    const own = () => stores(middle(), p => touches(cells, p));
    const look = (pos, box) => pantry.set(`${pos}`, { key: `${pos}`, pos, size: box.inventoryStart, items: box.containerItems().map(i => ({ name: i.name, count: i.count })) });
    const learn = async () => {
      const list = own();
      for (const k of pantry.keys()) if (!list.some(p => `${p}` === k)) pantry.delete(k);
      for (const pos of list) if (!pantry.has(`${pos}`)) await withChest(pos, async box => look(pos, box), 1).catch(e => { check(); later(trouble, pos, 300_000); debug(`cassa ${pos}: ${e.message}`); });
    };
    const stashed = n => [...pantry.values()].reduce((s, c) => s + c.items.filter(i => i.name === n).reduce((t, i) => t + i.count, 0), 0);
    const draw = async (name, n) => { // prende dalle sue casse
      for (const c of [...pantry.values()].filter(c => c.items.some(i => i.name === name))) {
        if (n <= 0) return;
        await withChest(c.pos, async box => {
          const k = Math.min(n, box.containerItems().filter(i => i.name === name).reduce((t, i) => t + i.count, 0));
          if (k > 0) await box.withdraw(bot.registry.itemsByName[name].id, null, k).then(() => { n -= k; }, () => {});
          look(c.pos, box);
        }, 1).catch(e => { check(); pantry.delete(c.key); debug(e.message); });
      }
    };
    // Smista ogni cosa nella cassa giusta
    const stash = async () => {
      await learn();
      const bad = new Set(); // cassa e oggetto che non ci sono stati
      for (let i = 0; i < 40; i++) {
        const jobs = Object.keys(surplus()).map(n => [n, shelvesFor(n, [...pantry.values()].filter(c => !bad.has(`${c.key} ${n}`)), bot.registry.itemsByName[n].stackSize)[0]]).filter(([, c]) => c);
        if (!jobs.length) return;
        const c = jobs[0][1];
        await withChest(c.pos, async box => {
          const more = surplus();
          for (const [n] of jobs.filter(j => j[1] === c)) { bad.add(`${c.key} ${n}`); await box.deposit(bot.registry.itemsByName[n].id, null, more[n]).catch(() => {}); }
          look(c.pos, box);
        }, 1).catch(e => { check(); pantry.delete(c.key); later(trouble, c.pos, 300_000); debug(e.message); });
      }
    };
    // Affumicatoi e fornaci che tocca dal recinto: ritira il cotto e mette a cuocere la carne, anche quella rimasta nelle sue casse
    let coldSaid = 0;
    const cook = async () => {
      const list = bot.findBlocks({ point: middle(), matching: ['smoker', 'furnace'].map(n => bot.registry.blocksByName[n].id), maxDistance: 32, count: 40 }).filter(p => touches(cells, p) && !waits(trouble, p));
      if (!list.length) return;
      pantry.clear(); // anche chi gioca ci mette della roba: a ogni giro riguarda
      await learn();
      const id = n => bot.registry.itemsByName[n].id;
      const each = async (p, f) => { check(); if (threat()) return; try { await reachTo(p); const o = await bot.openFurnace(at(p)); try { await f(o); } finally { o.close(); await sleep(4); } } catch (e) { check(); later(trouble, p, 300_000); debug(`forno ${p}: ${e.message}`); } };
      const state = [];
      let done = 0;
      for (const p of list) await each(p, async o => {
        const out = o.outputItem();
        if (out && bot.inventory.emptySlotCount()) { await o.takeOutput(); done += out.count; }
        const s = i => (i ? { name: i.name, count: i.count } : null);
        state.push({ key: `${p}`, pos: p, input: s(o.inputItem()), fuel: s(o.fuelItem()), lit: o.fuel > 0 });
      });
      if (done) record('cooked', done);
      const space = state.filter(o => !o.input).length;
      const raw = Object.keys(COOKED).filter(n => stashed(n)), share = raw.length ? Math.ceil(space / raw.length) * 64 : 0; // abbastanza per riempire i forni vuoti
      for (const n of raw) if (count(n) < share && bot.inventory.emptySlotCount() > 6) await draw(n, Math.min(stashed(n), share - count(n)));
      if (state.some(o => !o.lit && !o.fuel) && Object.keys(COOKED).some(n => count(n))) {
        const n = Object.keys(FUEL).find(n => stashed(n));
        if (n && !Object.keys(FUEL).some(n => count(n))) await draw(n, 16);
      }
      const have = Object.fromEntries([...Object.keys(COOKED), ...Object.keys(FUEL)].map(n => [n, count(n)]));
      const plan = planOvens(state, have);
      for (const j of plan) await each(state.find(o => o.key === j.key).pos, async o => {
        if (j.fuel) await o.putFuel(id(j.fuel), null, j.k);
        await o.putInput(id(j.kind), null, j.n);
      });
      if (!plan.length && state.length && state.every(o => !o.lit && !o.fuel) && Object.keys(COOKED).some(n => have[n]) && Date.now() - coldSaid > 900_000) { coldSaid = Date.now(); say('Per cuocere la carne mi serve carbone: mettilo negli affumicatoi o in una mia cassa.'); }
    };
    // Una balla di fieno fa nove grani: si apre in mano, senza banco da lavoro
    const unbale = async () => {
      if (!count('hay_block') || count('wheat') >= 2) return;
      const recipe = bot.recipesFor(bot.registry.itemsByName.wheat.id, null, 1, null)[0];
      if (recipe) await bot.craft(recipe, Math.min(7, count('hay_block')), null).catch(e => debug(`balle: ${e.message}`));
    };
    // Il cibo per gli animali: prima dalle sue casse, poi dal campo del contadino, poi dal magazzino. Quello che non ci sta nelle sue casse va in magazzino
    const supply = async () => {
      supplied = tidied = Date.now();
      const fill = async list => {
        for (const pos of list) {
          const lack = wanted(), kit = !count(/_axe$/);
          if (!lack.length && !kit) break;
          await withChest(pos, async box => {
            const take = async (test, n) => { const i = box.containerItems().find(i => (test instanceof RegExp ? test.test(i.name) : i.name === test)); if (i) await box.withdraw(i.type, null, Math.min(n, i.count)).catch(() => {}); };
            for (const k of lack) {
              const n = [...DIET[k], ...(DIET[k].includes('wheat') ? ['hay_block'] : [])].find(n => box.containerItems().some(i => i.name === n));
              if (n && !count(n)) await take(n, n === 'hay_block' ? 7 : 32);
            }
            if (kit) await take(/_axe$/, 1);
          }, 1).catch(e => { check(); debug(`cassa ${pos}: ${e.message}`); });
          await unbale();
        }
      };
      const dump = async list => {
        for (const pos of list) {
          const more = surplus();
          if (!Object.keys(more).length) return;
          await withChest(pos, async box => { for (const [n, k] of Object.entries(more)) await box.deposit(bot.registry.itemsByName[n].id, null, k).catch(() => {}); }, 1).catch(e => { check(); debug(`cassa ${pos}: ${e.message}`); });
        }
      };
      await stash();
      for (const k of wanted()) { const n = DIET[k].find(stashed); if (n) await draw(n, 32); }
      const farm = warp && wanted().length && field?.(home), room = warp && depot?.(home);
      try {
        if (farm && await warp(farm)) { yard = null; const box = chestsNear(farm)[0]; if (box) { fenced(box); await fill(stores(box)); } }
        if (room && (goods().length || wanted().length || !count(/_axe$/)) && await warp(room)) {
          yard = null;
          const list = stores(chestsNear(room)[0] || room);
          await dump(list);
          await fill(list);
        }
      } finally { yard = cells; if (!inPen() && warp) await warp(middle()); }
      if (!own().length && !room) { await dump(stores(home)); await fill(stores(home)); }
      const lack = wanted();
      if (lack.length) say(`Mi manca il cibo per ${lack.map(k => KINDS[k]).join(' e ')}: ${lack.map(k => DIET[k][0].replace('wheat_seeds', 'semi').replace('wheat', 'grano').replace('carrot', 'carote')).join(', ')}.`);
    };
    // Porge il cibo. Se la quantità in mano cala, l'animale l'ha preso
    const feed = async e => {
      const food = DIET[e.name].find(n => count(n));
      if (!food) return false;
      for (let i = 0; i < 4 && e.isValid && far(e.position) > 2.6; i++) { check(); await go(near(e.position, 2), 6000).catch(() => check()); }
      if (!e.isValid || far(e.position) > 3.2) return false;
      if (bot.heldItem?.name !== food) await bot.equip(items(food)[0], 'hand');
      const before = count(food);
      await bot.lookAt(e.position.offset(0, e.height * 0.6, 0), true);
      await bot.activateEntity(e);
      for (let i = 0; i < 8 && count(food) === before; i++) await sleep(1);
      const eaten = count(food) < before;
      const small = meta(e, 'baby') === true;
      if (small && eaten) meals.set(e.id, (meals.get(e.id) || 0) + 1);
      rest.set(e.id, Date.now() + (small ? 30_000 : eaten ? 330_000 : 60_000)); // dopo l'accoppiamento cinque minuti di riposo
      return eaten;
    };
    const butcher = async e => {
      const tool = items(/_axe$/).sort((a, b) => tier(b.name) - tier(a.name))[0] || items(/_sword$/)[0];
      if (tool && bot.heldItem?.type !== tool.type) await bot.equip(tool, 'hand');
      const until = Date.now() + 20_000;
      while (e.isValid && Date.now() < until && inside.has(xz(e.position))) {
        check();
        if (threat()) return false;
        if (far(e.position) > 2.8) { await go(near(e.position, 2), 4000).catch(() => check()); continue; }
        await bot.lookAt(e.position.offset(0, e.height * 0.6, 0), true);
        bot.attack(e);
        await sleep(tool && /_axe$/.test(tool.name) ? 23 : 14);
      }
      return !e.isValid;
    };

    while (Date.now() < end) {
      check();
      await safe();
      moves(gentle);
      await back();
      const now = region(bot.entity.position.offset(0, 0.2, 0).floored(), bot.entity.position.offset(0, 0.2, 0).floored());
      if (!now) { say('Il recinto è aperto: chiudi i cancelletti, intanto non tocco nessuno.'); await sleep(200); continue; }
      cells = now; inside = new Set(cells.map(xz)); yard = cells;
      const all = flock();
      for (const e of all) if (meta(e, 'baby') === true && !babies.has(e.id)) { babies.add(e.id); if (!first) record('born', 1); }
      if (first) {
        first = false;
        const by = {};
        for (const e of all) by[e.name] = (by[e.name] || 0) + 1;
        say(all.length ? `Curo ${Object.entries(by).map(([k, n]) => `${n} ${(n === 1 ? ONE : KINDS)[k]}`).join(', ')}. Al massimo ${g.massimo} per specie.` : 'Qui dentro non ci sono animali: portamene almeno due della stessa specie.');
      }
      const plan = planHerd(all.map(e => ({ id: e.id, e, kind: e.name, baby: meta(e, 'baby') === true, named: meta(e, 'custom_name') != null, ready: !(rest.get(e.id) > Date.now()) })), g.massimo, g.tieni);
      if (plan.alone.length && `${plan.alone}` !== lonely) { lonely = `${plan.alone}`; say(`Ce n'è uno solo di: ${plan.alone.map(k => KINDS[k]).join(', ')}. Portamene un altro e li faccio riprodurre.`); }
      if ((wanted().length || !count(/_axe$/)) && Date.now() - supplied > 300_000) await supply();
      if (Date.now() - cooked > 90_000) { cooked = Date.now(); await dress(); await cook(); await stash(); }
      if (goods().length && (Date.now() - tidied > 300_000 || bot.inventory.emptySlotCount() < 6)) await supply();
      for (const kind of new Set(plan.feed.map(a => a.kind))) {
        // solo coppie: un animale nutrito da solo spreca il cibo
        const list = plan.feed.filter(a => a.kind === kind && a.e.isValid).sort((a, b) => far(a.e.position) - far(b.e.position));
        for (const a of list) { check(); if (threat()) break; await feed(a.e); }
      }
      let killed = 0;
      for (const a of plan.cull) {
        check();
        if (threat()) break;
        if (!a.e.isValid || meta(a.e, 'baby') === true) continue;
        if (await butcher(a.e)) { killed++; await pickUp(5, e => inside.has(xz(e.position))); }
      }
      if (killed) { record('culled', killed); say(`Erano troppi: ne ho macellati ${killed}.`); }
      for (const e of Object.values(bot.entities)) if (e.name === 'item' && e.skipped) e.skipped = false; // quelli non presi si riprovano
      await pickUp(12, e => inside.has(xz(e.position))); // uova, e quello che è rimasto a terra
      // Niente di urgente: dà qualche boccone ai cuccioli, altrimenti gira tra gli animali. Fermo in mezzo sembrerebbe guasto
      const small = all.filter(e => e.isValid && meta(e, 'baby') === true && (meals.get(e.id) || 0) < (g.pasti ?? 3) && !(rest.get(e.id) > Date.now()) && DIET[e.name].some(n => count(n) > 8)).sort((a, b) => far(a.position) - far(b.position));
      for (const e of small.slice(0, 3)) { check(); if (threat()) break; await feed(e); }
      if (!small.length && !plan.feed.length && !plan.cull.length) {
        const some = all.filter(e => e.isValid && far(e.position) > 3);
        const e = some[Math.floor(Math.random() * some.length)];
        if (e) { await go(near(e.position, 2), 6000).catch(() => check()); if (e.isValid) await bot.lookAt(e.position.offset(0, e.height * 0.6, 0)); }
      }
      await sleep(40);
    }
  }

  // --- GUARDIA ---
  // home = cassa con l'attrezzatura, post = punto da proteggere
  // house = metà larghezza della casa attorno a post; senza, si resta accanto al punto
  async function guard(home, g, ms = Infinity, post = home, house = 0, grave = null) {
    const end = Date.now() + ms;
    const safeSpots = [home, house ? { center: post, r: house + 4 } : post];
    let blocked = 0, turnAt = 0;
    // Ogni guardia ha il suo lato della casa: da un angolo solo non si vede dietro
    const station = () => {
      const all = [bot.username, ...mates().map(m => m.username)].sort();
      const a = 2 * Math.PI * all.indexOf(bot.username) / all.length;
      return post.offset(Math.cos(a) * (house + g.giro), 0, Math.sin(a) * (house + g.giro));
    };
    moves(gentle);
    roaming = true;
    lair = { post, r: Math.min(g.raggio, 16) };
    await takeKit(home, 'guardia');
    // Ogni tanto la cassa si chiude a metà e quello che sembra preso non c'è: riguarda le tasche e riprova una volta
    if (!grave && (!worn(/_chestplate$/) || !items(/_sword$/).length)) { await sleep(20); await takeKit(home, 'guardia'); }
    let kills = 0;
    const armed = () => items(/_(sword|axe)$/).length > 0;
    let rearmAt = 0, bareSaid = 0;
    // Dopo una morte riprende quello che ha perso appena il posto è libero: gli oggetti restano a terra 5 minuti
    const graveEnd = Date.now() + 270_000;
    const recover = async () => {
      if (Date.now() > graveEnd || far(grave) > 60) { grave = null; return; }
      const hurry = !armed() && Date.now() > graveEnd - 180_000; // senza spada, dopo un minuto e mezzo rischia
      if (foe(hurry ? 4 : 8) || (!hurry && intruders(grave, armed() ? 6 : 10).length)) return;
      const p = grave;
      await go(near(p, 1), 20_000).then(async () => { grave = null; await pickUp(10, null, () => !!foe(4)); }, () => check());
      await takeKit(home, 'guardia', 0); // indossa quello che ha ripreso
      if (!grave && armed()) say('Ho ripreso la mia roba.');
    };
    say(`Proteggo ${post} entro ${g.raggio} blocchi.`);
    while (Date.now() < end && bot.health > 0) {
      check();
      // Almeno un tick a giro: un combattimento interrotto subito, ripetuto senza pause, bloccherebbe tutto il programma
      if (performance.now() - turnAt < 5) await sleep(1);
      turnAt = performance.now();
      if (water(headCell()) && (bot.oxygenLevel ?? 20) < 12) { await surface(); await sleep(1); continue; }
      if (swamped(g)) { await kite(g); continue; }
      const danger = creeper(g.allarme); // prima di tutto, anche se ferito
      if (danger && (lit(danger) || mine4me(danger)) && !(danger.unreachable > Date.now())) {
        const won = await fightCreeper(danger, g, safeSpots);
        if (won) kills++;
        else if (won === false) danger.unreachable = Date.now() + 3000;
        else await sleep(1);
        continue;
      }
      // Il creeper è di un compagno: si allarga, così se scoppia ne prende uno solo
      if (danger && !mine4me(danger) && far(danger.position) < 7 && !foe(3.5)) {
        await go(new goals.GoalInvert(new goals.GoalFollow(danger, 8)), 1500).catch(() => check());
        await sleep(2);
        continue;
      }
      if (hungry(g)) { await bite(); continue; }
      if (grave && bot.health > g.ritirata) { await recover(); if (!grave) continue; }
      // Senza un'arma non combatte: si tiene lontana dai mostri e torna alla cassa a cercarne una
      if (!armed() && !foe(2)) {
        if (foe(9)) { await retreat({ ...g, folla: g.folla || 3 }); await sleep(2); continue; }
        if (Date.now() > rearmAt) { rearmAt = Date.now() + 15_000; await takeKit(home, 'guardia').catch(() => check()); }
        if (!armed()) {
          if (Date.now() - bareSaid > 300_000) { bareSaid = Date.now(); say('Non ho una spada: non combatto finché non ne trovo una nella cassa.'); }
          await sleep(10);
          continue;
        }
      }
      if (bot.health <= g.ritirata) {
        await retreat(g);
        // aspetta di riprendersi se nessuno è vicino
        for (let i = 0; i < 10 && bot.health < g.ritirata + 5 && !foe(6); i++) await sleep(10);
      }
      const near5 = foe(5);
      const free = e => e.name !== 'creeper' || mine4me(e);
      const all = intruders(post, g.raggio).filter(free);
      const hurt = mates().filter(m => life(m) <= g.soccorso).sort((a, b) => life(a) - life(b))[0]; // compagno in difficoltà
      const rescue = hurt && all.filter(e => e.position.distanceTo(hurt.position) < 5).sort((a, b) => far(a.position) - far(b.position))[0];
      const target = near5 && inSight(near5) && free(near5) ? near5 : rescue || (!g.insieme && all.find(mine4me)) || all[0];
      if (target) {
        const won = await duel(target, bot.health <= g.ritirata ? { ...g, ritirata: 0 } : g, 25_000, safeSpots); // in trappola: combatte
        if (won) kills++;
        else if (won === false && bot.health > g.ritirata) target.unreachable = Date.now() + 10_000; // non lo raggiunge: passa a un altro
        continue;
      }
      await eat(17);
      if (!intruders(post, g.raggio).length) await pickUp(8, null, () => intruders(post, g.raggio).some(e => far(e.position) < 14));
      if (!house) { if (far(post) > 4) await go(near(post, 2), 20_000).catch(() => check()); }
      else {
        const s = station();
        const away = () => Math.hypot(bot.entity.position.x - s.x, bot.entity.position.z - s.z);
        if (away() > 2.5 && Date.now() > blocked) {
          // ci va guardandosi intorno: se arriva qualcuno smette di camminare
          const watch = setInterval(() => { if (intruders(post, g.raggio).some(e => far(e.position) < 12)) bot.pathfinder.setGoal(null); }, 300);
          await go(new goals.GoalNearXZ(s.x, s.z, 1), 10_000).catch(() => { check(); if (!intruders(post, g.raggio).length) blocked = Date.now() + 15_000; }).finally(() => clearInterval(watch));
        }
      }
      if (bot.food < 14 && !count(FOOD)) await takeKit(home, 'guardia');
      await sleep(10);
    }
    return { kills };
  }

  // --- ARCIERE ---
  // Freccia a piena carica: 3 blocchi per tick, rallenta dell'1% e cade di 0,05 a ogni tick. Cerca l'alzo che arriva sul bersaglio
  function aim(to) {
    const eye = bot.entity.position.offset(0, 1.52, 0), dx = to.x - eye.x, dz = to.z - eye.z, flat = Math.hypot(dx, dz), dy = to.y - eye.y;
    const fly = pitch => { let x = 0, y = 0, vx = 3 * Math.cos(pitch), vy = 3 * Math.sin(pitch), t = 0; while (x < flat && t < 60) { const k = Math.min(1, (flat - x) / vx); x += vx * k; y += vy * k; vx *= 0.99; vy = vy * 0.99 - 0.05; t++; } return { y, t }; };
    let lo = -1.5, hi = 0.8;
    for (let i = 0; i < 24; i++) { const mid = (lo + hi) / 2; if (fly(mid).y < dy) lo = mid; else hi = mid; }
    return { yaw: Math.atan2(-dx, -dz), pitch: (lo + hi) / 2, t: fly((lo + hi) / 2).t };
  }
  const bow = { tiri: 0, centri: 0, caduto: 0 };
  // Resta sul tetto e tira: prima i creeper, poi gli scheletri, poi chi è addosso al compagno. post = centro del tetto, size = metà larghezza
  async function archer(post, size, ms) {
    const end = Date.now() + ms;
    const before = new Map(); // dov'erano i mostri un attimo fa, per tirare dove saranno
    const spotOf = e => e.position.offset(0, (e.height || 1.8) * 0.6, 0);
    const clear = (from, e) => { const v = spotOf(e).minus(from), d = v.norm(); return !bot.world.raycast(from, v.scaled(1 / d), Math.max(0, d - 0.5)); };
    const blockedByFriend = e => { // un amico sulla linea di tiro
      const from = bot.entity.position.offset(0, 1.5, 0), v = spotOf(e).minus(from), d = v.norm(), u = v.scaled(1 / d);
      return friends().some(f => { const w = f.position.offset(0, 1, 0).minus(from), k = w.dot(u); return k > 0 && k < d + 1.5 && w.minus(u.scaled(k)).norm() < 1.3; });
    };
    const onRoof = () => bot.entity.position.y > post.y - 1;
    // Il posto da cui si vede il bersaglio: sul bordo verso di lui
    const ledge = e => { const dx = e.position.x - post.x - 0.5, dz = e.position.z - post.z - 0.5, m = Math.max(Math.abs(dx), Math.abs(dz), 0.1), k = Math.min(1, (size + 0.05) / m); return new Vec3(post.x + 0.5 + dx * k, post.y, post.z + 0.5 + dz * k); };
    const walkTo = async (p, turns) => {
      for (let i = 0; i < turns && onRoof() && Math.hypot(p.x - bot.entity.position.x, p.z - bot.entity.position.z) > 0.25; i++) {
        const me = bot.entity.position;
        await bot.look(Math.atan2(me.x - p.x, me.z - p.z), 0, true);
        bot.setControlState('sneak', Math.hypot(p.x - me.x, p.z - me.z) < 1.6);
        bot.setControlState('forward', true);
        await sleep(1);
      }
      bot.setControlState('forward', false);
      bot.setControlState('sneak', true); // accovacciato non cade dal bordo
    };
    try {
      while (Date.now() < end && bot.health > 0) {
        check();
        if (!onRoof()) { bow.caduto++; return bow; }
        const close = foe(3);
        if (close && Math.abs(close.position.y - bot.entity.position.y) < 2) { // salito sul tetto: spada, senza muoversi
          const s = items(/_sword$/)[0];
          if (s && bot.heldItem?.type !== s.type) await bot.equip(s, 'hand').catch(() => {});
          await face(close); bot.attack(close); await sleep(12);
          continue;
        }
        if (bot.food < 20 && bot.health < 13 && count(FOOD)) { await walkTo(post.offset(0.5, 0, 0.5), 30); if (await chew(items(FOOD)[0])) bites++; continue; }
        const mobs = Object.values(bot.entities).filter(e => e !== bot.entity && e.isValid && e.position && hostile(e) && e.position.y < post.y - 0.5 && far(e.position) < 26);
        const cost = e => { const mate = Math.min(99, ...mates().map(m => m.position.distanceTo(e.position))); return far(e.position) + (e.name === 'creeper' ? (lit(e) ? 0 : -30) : /skeleton/.test(e.name) ? -10 : mate < 5 ? -6 : 0); };
        const t = mobs.filter(e => clear(ledge(e).offset(0, 1.5, 0), e)).sort((a, b) => cost(a) - cost(b))[0];
        if (!t || !items('bow')[0] || !count('arrow')) { if (!count('arrow') || !items('bow')[0]) return bow; await sleep(4); continue; }
        await walkTo(ledge(t), 40);
        if (bot.heldItem?.name !== 'bow') await bot.equip(items('bow')[0], 'hand').catch(() => {});
        bot.activateItem();
        let shot = null;
        for (let i = 0; i < 34 && t.isValid && bot.health > 0; i++) {
          const was = before.get(t.id);
          before.set(t.id, { p: t.position.clone(), v: was ? was.v.scaled(0.7).plus(t.position.minus(was.p).scaled(0.3)) : new Vec3(0, 0, 0) });
          const v = before.get(t.id).v, first = aim(spotOf(t)), lead = Math.min(14, first.t + 2);
          shot = aim(spotOf(t).offset(v.x * lead, 0, v.z * lead));
          await bot.look(shot.yaw, shot.pitch, true);
          await sleep(1);
          if (i >= 21 && !blockedByFriend(t) && clear(bot.entity.position.offset(0, 1.5, 0), t)) break;
          if (i === 33) shot = null;
        }
        before.clear();
        if (shot && t.isValid && !blockedByFriend(t)) {
          let struck = false;
          const onHurt = e => { if (e === t) struck = true; };
          bot.on('entityHurt', onHurt); bot.on('entityDead', onHurt);
          bot.deactivateItem();
          bow.tiri++;
          setTimeout(() => { bot.off('entityHurt', onHurt); bot.off('entityDead', onHurt); if (struck) bow.centri++; }, (shot.t + 5) * 50);
          await sleep(2);
        } else { // cambia oggetto: l'arco si allenta senza sprecare la freccia
          bot.setQuickBarSlot((bot.quickBarSlot + 1) % 9);
          await sleep(2);
        }
      }
    } finally { bot.clearControlStates(); }
    return bow;
  }

  // --- CORSA E NUOTO DA GIOCATORE ---
  // Altezza dell'acqua in quella colonna, se ce n'è vicino a quella quota
  const waterTop = (x, y, z) => { let p = new Vec3(Math.floor(x), Math.floor(y) + 2, Math.floor(z)); for (let i = 0; i < 6; i++, p = p.offset(0, -1, 0)) if (water(p)) return p.y + 0.89; return null; };
  // Nuoto veloce: mineflayer conosce solo il galleggiare (2 blocchi al secondo). Come nel gioco vero, correndo in acqua
  // si perde meno velocità, non si affonda e la direzione segue lo sguardo
  let swimmer = false, dived = 0;
  const calm = { waterInertia: bot.physics?.waterInertia, waterGravity: bot.physics?.waterGravity };
  hook('physicsTick', () => {
    if (!swimmer) return;
    const p = bot.entity.position, v = bot.entity.velocity;
    const swim = bot.entity.isInWater && bot.controlState.sprint && bot.controlState.forward && water(p.offset(0, 0.2, 0).floored());
    bot.physics.waterInertia = swim ? 0.9 : calm.waterInertia;
    bot.physics.waterGravity = swim ? 0 : calm.waterGravity;
    if (!swim) { dived = 0; return; }
    const top = waterTop(p.x, p.y, p.z);
    if (top === null || bot.controlState.jump) return;
    dived++;
    // primo secondo sotto il pelo dell'acqua (lì comincia la posizione da nuotatore), poi in superficie dove respira
    const deep = dived < 14 && [1, 2].every(k => water(p.offset(0, 0.2 - k, 0).floored())) && (bot.oxygenLevel ?? 20) > 10;
    v.y = Math.max(-0.2, Math.min(0.2, (top - (deep ? 1.9 : 0.55) - p.y) * 0.3));
  });
  // Si arriva fin lì in linea retta? Gradini di un blocco, discese fino a 3, acqua sì; muri, burroni e lava no
  function straight(to) {
    const me = bot.entity.position, dx = to.x - me.x, dz = to.z - me.z, all = Math.hypot(dx, dz), n = Math.min(all, 32); // lontano: basta che sia libero il primo tratto
    const full = p => at(p)?.boundingBox === 'block';
    const sx = -dz / (n || 1) * 0.3, sz = dx / (n || 1) * 0.3;
    for (const side of [-1, 1]) {
      let y = Math.floor(me.y + 0.1);
      for (let s = 0.5; s <= n; s += 0.5) {
        const p = new Vec3(Math.floor(me.x + dx / all * s + sx * side), y, Math.floor(me.z + dz / all * s + sz * side));
        if (!at(p)) return false;
        if (full(p)) { if (/fence|wall/.test(at(p).name) || full(p.offset(0, 1, 0)) || full(p.offset(0, 2, 0))) return false; y++; continue; }
        if (full(p.offset(0, 1, 0))) return false;
        let drop = 0;
        while (drop < 4 && !full(p.offset(0, -1 - drop, 0)) && !water(p.offset(0, -drop, 0))) { if (/lava|fire/.test(at(p.offset(0, -drop, 0))?.name || '')) return false; drop++; }
        if (drop > 3 || /lava|magma|cactus|campfire/.test(at(p.offset(0, -1 - drop, 0))?.name || '')) return false;
        y -= drop;
        while (water(new Vec3(p.x, y + 1, p.z))) y++; // si nuota in superficie
      }
      if (n === all && Math.abs(y - to.y) > 2.2) return false;
    }
    return true;
  }
  // Rincorre qualcuno sulle sue tracce con corsa e salto; false se deve pensarci il calcolo dei percorsi
  async function dash(him, trail, until, stop) {
    let ran = false, spot = bot.entity.position.clone(), still = 0, goal = null;
    try {
      for (let t = 0; t < 400 && bot.health > 0 && !ctl.stop && !burning && !freeing; t++) {
        const e = him();
        const d = e ? far(e.position) : Infinity;
        if (d <= until || (t % 4 === 0 && stop())) return true;
        if (t % 5 === 0 || !goal) {
          // la traccia più recente raggiungibile in linea retta: taglia le curve ma passa dove è passato lui
          goal = e && straight(e.position) ? e.position : null;
          for (let i = trail.length - 1; !goal && i >= 0; i--) if (straight(trail[i])) { if (far(trail[i]) < 1.2 && i < trail.length - 1) break; goal = trail[i]; }
          if (!goal || far(goal) < 0.8) return ran && !goal ? false : !!e && d <= until + 1;
        }
        const me = bot.entity.position, dx = goal.x - me.x, dz = goal.z - me.z, n = Math.hypot(dx, dz) || 1;
        const wet = bot.entity.isInWater;
        const ahead = k => new Vec3(Math.floor(me.x + dx / n * k), Math.floor(me.y + 0.1), Math.floor(me.z + dz / n * k));
        const bank = [0.7, 1.2].some(k => at(ahead(k))?.boundingBox === 'block' || at(ahead(k).offset(0, 1, 0))?.boundingBox === 'block');
        const cliff = [1, 2, 3, 4].some(k => [0, 1, 2].every(y => at(ahead(k).offset(0, -y, 0))?.boundingBox !== 'block') && !water(ahead(k).offset(0, -1, 0)));
        const low = [0, 1, 2].some(k => at(ahead(k).offset(0, 2, 0))?.boundingBox === 'block');
        await bot.look(Math.atan2(-dx, -dz), 0, true);
        bot.setControlState('forward', true);
        bot.setControlState('sprint', bot.food > 6);
        bot.setControlState('jump', wet ? bank : bank || (n > 4 && !cliff && !low));
        ran = true;
        await sleep(1);
        if (t % 20 === 19) { if (far(spot) < 1.5) { if (++still > 1) return false; } else still = 0; spot = bot.entity.position.clone(); }
      }
      return true;
    } finally { bot.clearControlStates(); }
  }

  // --- COMPAGNO ---
  // Segue una persona, la difende e la avvisa. g = geni del compagno sopra quelli di combattimento della guardia
  const follow = { perso: 0, scavi: 0, torce: 0, avvisi: 0, caccia: 0 };
  async function companion(who, g, ms = Infinity) {
    const end = Date.now() + ms;
    const agile = new Movements(bot);
    agile.canDig = false;
    agile.scafoldingBlocks = [];
    agile.allow1by1towers = false;
    agile.maxDropDown = 4;
    agile.liquidCost = 3;
    const him = () => { const e = bot.players[who]?.entity; return e?.isValid && e.position ? e : null; };
    let farSince = 0, joinAt = 0;
    let seen = null, tough = 0, still = Date.now(), spot = bot.entity.position.clone(), goalOf = null, lost = 0, torchAt = 0, talkAt = 0;
    const told = new Set();
    const halt = () => { goalOf = null; bot.pathfinder.setGoal(null); };
    const away = () => { const e = him(); return e ? far(e.position) : Infinity; };
    alert = true;
    roaming = true;
    swimmer = true;
    const trail = []; // le tracce della persona, un punto ogni blocco
    const footprint = () => {
      const p = him()?.position, last = trail.at(-1);
      if (!p || (last && last.distanceTo(p) < 1)) return;
      if (last && last.distanceTo(p) > 12) trail.length = 0; // teletrasporto
      trail.push(p.clone());
      if (trail.length > 80) trail.shift();
    };
    bot.on('physicsTick', footprint);
    // --- Barca --- sale con la persona se c'è posto e scende quando scende lei
    const BOAT = /^(?!.*chest).*_(boat|raft)$/;
    const pause = async ms => { for (const t = Date.now() + ms; Date.now() < t;) { check(); await new Promise(r => setTimeout(r, 50)); } }; // da seduto i tick della fisica si fermano
    // La libreria non toglie chi scende e lascia fermo chi è a bordo: qui si tengono giusti posti e posizioni
    const seats = ({ entityId, passengers }) => {
      const boat = bot.entities[entityId];
      if (boat) boat.passengers = passengers.map(id => bot.entities[id]).filter(Boolean);
      for (const x of [him(), bot.entity]) if (x?.vehicle?.id === entityId && !passengers.includes(x.id)) { x.vehicle = null; if (x === bot.entity) bot.vehicle = null; }
    };
    const sunk = gone => { for (const x of [him(), bot.entity]) if (x?.vehicle === gone) { x.vehicle = null; if (x === bot.entity) bot.vehicle = null; } };
    bot._client.on('set_passengers', seats);
    bot.on('entityGone', sunk);
    const aboard = setInterval(() => {
      for (const x of [him(), bot.entity]) if (x?.vehicle?.position) x.position = x.vehicle.position.clone();
      if (him()?.vehicle) footprint();
    }, 50);
    const shift = on => bot._client.write('player_input', { inputs: on ? { shift: true } : {} });
    const ashore = async () => {
      shift(true);
      for (let i = 0; i < 20 && bot.vehicle; i++) await pause(50);
      shift(false);
      bot.physicsEnabled = true;
      await pause(300);
    };
    let boardAt = 0;
    const board = async boat => {
      halt();
      bot.clearControlStates();
      boardAt = Date.now() + 1500;
      bot.mount(boat);
      for (let i = 0; i < 12 && !bot.vehicle; i++) await pause(50);
      if (bot.vehicle) { bot.physicsEnabled = false; follow.barche = (follow.barche || 0) + 1; }
    };
    // Se la persona colpisce un animale (o un mostro neutrale) lo aiuta; mai animali da compagnia, abitanti o altri giocatori
    const PREY = /^(cow|mooshroom|pig|chicken|sheep|rabbit|goat|cod|salmon|tropical_fish|pufferfish|squid|glow_squid|hoglin|enderman|zombified_piglin|piglin|polar_bear|dolphin|turtle)$/;
    const prey = new Map();
    const onHurt = (e, by) => { if (e && by?.username === who && PREY.test(e.name || '')) { if (!prey.has(e.id)) follow.caccia++; prey.set(e.id, Date.now() + 15_000); } };
    bot.on('entityHurt', onHurt);
    const hunted = m => prey.get(m.id) > Date.now();
    let slow = 0; // fino a quando usa il calcolo dei percorsi
    const fightGenes = { ...g, amico: 1, raggio: g.aiuto, lascia: () => away() > g.lontano && !foe(2.5) };
    // Chi minaccia la persona viene prima di chi minaccia lui; un creeper vicino a lei prima di tutti
    const target = () => {
      const e = him();
      if (!e || away() > g.lontano) { const f = foe(3.2); return f && inSight(f) ? f : null; }
      const weak = life(e) <= g.soccorso;
      const cost = m => Math.min(m.position.distanceTo(e.position), weak ? 99 : far(m.position) + 1) + far(m.position) * 0.3 - (m.name === 'creeper' ? (lit(m) ? 20 : 4) : 0) + (hunted(m) ? 6 : 0); // prima chi è pericoloso
      return Object.values(bot.entities).filter(m => m !== bot.entity && m.isValid && m.position && (hostile(m) || hunted(m)) && !(m.unreachable > Date.now()) && Math.abs(m.position.y - bot.entity.position.y) < 5
        && (m.position.distanceTo(e.position) < g.aiuto || far(m.position) < 5) && far(m.position) < g.aiuto + 5 && inSight(m)).sort((a, b) => cost(a) - cost(b))[0] || null;
    };
    const warn = (key, text) => { if (told.has(key) || Date.now() < talkAt) return; told.add(key); talkAt = Date.now() + 4000; follow.avvisi++; say(text); };
    const look = e => {
      const ids = ['diamond', 'emerald', 'gold'].flatMap(n => [n, `deepslate_${n}`]).map(n => bot.registry.blocksByName[`${n}_ore`].id);
      const ore = bot.findBlocks({ matching: ids, maxDistance: 10, count: 10 }).find(p => SIX.some(d => air(p.plus(d))));
      if (ore) warn(`${ore.scaled(1 / 6).floored()}`, `Vedo ${{ diamond: 'diamanti', emerald: 'smeraldi', gold: 'oro' }[at(ore).name.replace(/deepslate_|_ore/g, '')]} a ${ore.x} ${ore.y} ${ore.z}.`);
      const lava = bot.findBlocks({ point: e.position, matching: bot.registry.blocksByName.lava.id, maxDistance: 5, count: 1 })[0];
      const c = Object.values(bot.entities).find(m => m.name === 'creeper' && m.isValid && m.position.distanceTo(e.position) < 9);
      if (c) warn(`creeper${c.id}`, 'Occhio, un creeper vicino a te!');
      if (lava) warn(`lava${lava.scaled(1 / 12).floored()}`, 'Attento, lava vicino a te!');
    };
    const light = async () => {
      const p = bot.entity.position.floored(), b = at(p);
      if (!count('torch') || Date.now() < torchAt || b?.name !== 'air' && b?.name !== 'cave_air' || b.skyLight !== 0 || !(b.light <= 3) || !solid(p.offset(0, -1, 0))) return;
      torchAt = Date.now() + 5000;
      halt();
      await bot.equip(items('torch')[0], 'hand').catch(() => {});
      await Promise.race([bot.placeBlock(at(p.offset(0, -1, 0)), UP).then(() => follow.torce++).catch(() => {}), sleep(8)]);
    };
    const suit = async () => { // si mette quello che gli viene dato
      for (const [re, slot] of ARMOR) if (!worn(re)) { const i = items(re).sort((a, b) => tier(b.name) - tier(a.name))[0]; if (i) await bot.equip(i, slot).catch(() => {}); }
      if (!worn('shield') && items('shield')[0]) await bot.equip(items('shield')[0], 'off-hand').catch(() => {});
    };
    try {
      let turnAt = 0;
      for (let n = 0; Date.now() < end && bot.health > 0; n++) {
        check();
        // Almeno un tick a giro, come la guardia: un'azione che finisce subito, ripetuta senza pause, bloccherebbe tutto il programma
        if (performance.now() - turnAt < 5) await sleep(1);
        turnAt = performance.now();
        if (burning || freeing) { await sleep(5); continue; }
        const e = him();
        if (e) { seen = e.position.clone(); lost = 0; lair = { post: e.position, r: Math.max(6, g.lontano - 3) }; }
        if (bot.vehicle) {
          if (e?.vehicle !== bot.vehicle) { await ashore(); still = Date.now(); trail.length = 0; continue; }
          const f = foe(3.5), blade = items(/_sword$/).sort((a, b) => tier(b.name) - tier(a.name))[0];
          if (f) { if (blade) await bot.equip(blade, 'hand').catch(() => {}); await bot.lookAt(f.position.offset(0, 1, 0), true).catch(() => {}); bot.attack(f); }
          await pause(f ? 650 : 200);
          continue;
        }
        const boat = e?.vehicle;
        if (boat && BOAT.test(boat.name || '') && boat.passengers.length < 2 && Date.now() > boardAt) {
          if (far(boat.position) < 4) { await board(boat); continue; }
          // la barca è più veloce di lui: la raggiunge con il comando e sale
          if (join && far(boat.position) > 7 && Date.now() > joinAt) { halt(); joinAt = Date.now() + (await join(who) ? 3000 : 120_000); await pause(150); continue; }
        }
        if (n % 60 === 0) await suit();
        if (water(headCell()) && (bot.oxygenLevel ?? 20) < 8) { halt(); await surface(); continue; }
        if (swamped(g)) { halt(); await kite(g); continue; }
        const m = target();
        if (m) {
          halt();
          fighting = true;
          try {
            const won = await duel(m, bot.health <= g.ritirata ? { ...fightGenes, ritirata: 0 } : fightGenes, 12_000);
            if (won === false && m.isValid) m.unreachable = Date.now() + 5000;
            if (won === null) await sleep(1);
          } finally { fighting = false; }
          continue;
        }
        if (hungry(g) || (bot.food < 17 && count(FOOD) && away() < g.lontano)) { halt(); await bite(); continue; }
        const d = away();
        // Da spettatore la persona è invisibile e può stare in volo o dentro la roccia: la aspetta dove si trova
        if (bot.players[who]?.gamemode === 3) {
          if (!told.has('spettatore')) { told.add('spettatore'); say('Sei in spettatore e non ti vedo: ti aspetto qui, quando torni ti raggiungo.'); }
          if (goalOf) halt();
          lost = farSince = 0;
          await sleep(10);
          continue;
        }
        told.delete('spettatore');
        // Rimasto indietro (bosco, dirupi, teletrasporti): lo raggiunge con il comando, ma solo se la persona ha i piedi per terra e lontano dalla lava
        if (d <= 20) farSince = 0; else farSince ||= Date.now();
        if (join && farSince && Date.now() - farSince > 2500 && Date.now() > joinAt
          && (!e || (solid(e.position.offset(0, -0.5, 0).floored()) && !bot.findBlocks({ point: e.position, matching: bot.registry.blocksByName.lava.id, maxDistance: 3, count: 1 }).length))) {
          halt();
          const ok = await join(who);
          joinAt = Date.now() + (ok ? 5000 : 120_000); // comandi non permessi: non insiste
          if (ok) { follow.salti = (follow.salti || 0) + 1; farSince = 0; trail.length = 0; tough = 0; still = Date.now(); await sleep(10); continue; }
        }
        if (!e) {
          if (!lost) { lost = Date.now(); follow.perso++; }
          if (Date.now() - lost > 8000 && !told.has('perso')) { told.add('perso'); say('Ti ho perso: torna verso di me o dimmi dove sei.'); setTimeout(() => told.delete('perso'), 60_000); }
          if (seen && goalOf !== 'seen' && far(seen) > 3) { moves(digging); bot.pathfinder.setGoal(near(seen, 2)); goalOf = 'seen'; }
          await sleep(5);
          continue;
        }
        if (d > g.vicino + 1.5 && Date.now() > slow && tough < Date.now()) {
          halt();
          if (!await dash(him, trail, g.vicino + 0.5, () => { const x = target(); return !!x && !(x.unreachable > Date.now()); })) slow = Date.now() + 1500;
          still = Date.now();
          continue;
        }
        if (d > g.vicino + 1.5) {
          if (far(spot) > 0.6 || bot.targetDigBlock) { spot = bot.entity.position.clone(); still = Date.now(); }
          // non trova la strada: per un po' può scavare e usare blocchi
          if (Date.now() - still > 3000) { still = Date.now(); if (tough > Date.now()) { halt(); await unstick(); } else { tough = Date.now() + 12_000; follow.scavi++; } halt(); }
          const mode = tough > Date.now() ? 'tough' : 'agile';
          if (goalOf !== mode || !bot.pathfinder.goal) { moves(mode === 'tough' ? digging : agile); bot.pathfinder.setGoal(new goals.GoalFollow(e, g.vicino), true); goalOf = mode; }
        } else {
          still = Date.now();
          if (goalOf && d <= g.vicino) { halt(); bot.clearControlStates(); }
          if (d < 1.3) { // gli sta addosso: si scansa
            const me = bot.entity.position;
            await bot.lookAt(me.plus(me.minus(e.position)).offset(0.01, 1.6, 0), true);
            bot.setControlState('forward', true); holdLava(); await sleep(6); bot.setControlState('forward', false);
          } else if (!goalOf && n % 6 === 0) { await bot.lookAt(e.position.offset(0, 1.6, 0), false); await light(); }
        }
        if (n % 25 === 0) look(e);
        await sleep(2);
      }
    } finally { halt(); clearInterval(aboard); bot._client.off('set_passengers', seats); bot.off('entityGone', sunk); if (bot.vehicle) { shift(true); bot.vehicle = null; bot.entity.vehicle = null; setTimeout(() => { try { shift(false); } catch { /* già uscito */ } }, 300); } bot.physicsEnabled = true;
      bot.clearControlStates(); alert = false; swimmer = false; bot.off('physicsTick', footprint); bot.off('entityHurt', onHurt); if (bot.physics) Object.assign(bot.physics, calm); }
    return follow;
  }

  return {
    follow, companion, life, archer, bow,
    progress, freed, shelter, get shelters() { return shelters; }, get crits() { return crits; }, get bites() { return bites; }, get kites() { return kites; }, creeperStats, waterStats, lavaStats, unstick, sealLava, duel, defence, go, near, surface, diver, mine, farm, guard, takeKit, store, chestsNear, enemies,
    recall() { ctl.recall = true; },
    // Raggiunge un posto lontano senza rompere niente: nel mondo vero si nasce anche lontano dalla casa
    enter,
    settle,
    unload,
    dispose,
    forge,
    fieldForge,
    tidyUp,
    ranch,
    penChests,
    shelves: () => shelves,
    scavenge: async r => { moves(gentle); await pickUp(r); },
    approach: async (p, r = 8) => { moves(gentle); await insist(p, r); },
    stop(reason) { ctl.stop = true; ctl.reason = reason; bot.pathfinder.setGoal(null); if (bot.targetDigBlock) bot.stopDigging(); bot.clearControlStates(); },
    value: role => worth(countItems(bot), role === 'minatore' ? LOOT : CROP_VALUE)
  };
}
export { LOOT, CROP_VALUE };

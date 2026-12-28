// Allenamento dei mestieri: npm run palestra -- [minuti] [bot: "minatore,minatore,contadino+guardia"]
// Mondo e porta separati da quelli di gioco. Non usa Qwen. Alla fine salva e si spegne da solo.
import { fork, spawn } from 'child_process';
import fs from 'fs';
import net from 'net';
import os from 'os';
import { SERVER } from './percorsi.js';
import path from 'path';
import { monitorEventLoopDelay } from 'perf_hooks';
import { fileURLToPath } from 'url';
import mineflayer from 'mineflayer';
import pkg from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { createWorker, CROP_VALUE, LOOT, worth } from './ruoli.js';
import { isHostile } from './percezione.js';
import { createStrategies } from './strategie.js';
import { CHARACTERS, createPlayer } from './giocatore.js';
import { boxAt, copyWorld, isOpen, lastWorld, replica, volume } from './copia.js';
import { watchFreeze } from './sentinella.mjs';

// "npm run mostra": un bot alla volta, solo su ordine (chat o dati/mestieri/ordine.txt), senza toccare i punteggi
const show = process.argv[2] === 'mostra';
const minutes = show ? Infinity : Number(process.argv[2]) || 150;
const slots = show ? [['mostra']] : (process.argv[3] || 'minatore,minatore,contadino+guardia').split(',').map(s => s.split('+')).slice(0, 12);
const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.TRAIN_PORT || 25566);
const HOME = SERVER;
const DATA = process.env.TRAIN_DATA || path.join(here, 'dati', 'mestieri');
const WORLD = path.join(HOME, process.env.TRAIN_WORLD || 'allenamento');
const quick = Number(process.env.QUICK || 1); // per le prove: accorcia gli episodi
const LENGTH = { minatore: 30 * 60_000 * quick, contadino: 20 * 60_000 * quick, guardia: 5 * 60_000 * quick, compagno: 8 * 60_000 * quick };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const say = t => console.log(`${new Date().toLocaleTimeString('it-IT')} ${t}`);
fs.mkdirSync(DATA, { recursive: true });
fs.mkdirSync(WORLD, { recursive: true });
watchFreeze(path.join(DATA, 'blocchi.txt'));
const LOG = path.join(DATA, 'episodi.jsonl');
let current = null; // il lavoro in corso, per poterlo fermare
// CASA=x,y,z,metà: le guardie si allenano attorno a una casa vera, in una copia del mondo senza torce (MONDO=cartella, altrimenti l'ultimo giocato)
const CASA = process.env.CASA ? process.env.CASA.split(',').map(Number) : null;
const strategies = createStrategies(path.join(DATA, 'strategie.json'));
// Con tanti bot il lavoro si divide in più processi (SQUADRA = numeri dei bot di questo gruppo): in uno solo
// i calcoli dei percorsi di un bot terrebbero fermi tutti gli altri. Server, comandi e file comuni restano al principale.
const squad = process.env.SQUADRA ? process.env.SQUADRA.split(',').map(Number) : null;
const kids = [];
let up = true, closing = false, ready = false, rest = '', java = null;
const watchers = new Set();
const cmd = c => { if (squad) process.send({ cmd: c }); else java.stdin.write(`${c}\n`); };
let asked = 0;
const waiting = new Map();
const ask = q => new Promise(r => { waiting.set(++asked, r); process.send({ ask: asked, ...q }); });
if (squad) {
  process.on('message', m => {
    if (m.line !== undefined) for (const w of watchers) w(m.line);
    if (m.re) { waiting.get(m.re)?.(m.value); waiting.delete(m.re); }
    if (m.stop) process.exit(0);
  });
  process.on('disconnect', () => process.exit(0));
} else {
  strategies.reset(show ? [] : [...new Set(slots.flat())]);

  if (await new Promise(r => { const s = net.connect(PORT, '127.0.0.1', () => { s.destroy(); r(true); }).on('error', () => r(false)); })) {
    say(`Porta ${PORT} già in uso.`); process.exit(1);
  }
  const eula = path.join(HOME, 'eula.txt');
  if (!/eula=true/.test(fs.readFileSync(eula, 'utf8'))) { say(`EULA non accettata in ${HOME}.`); process.exit(1); }
  if (CASA) {
    const from = process.env.MONDO || lastWorld();
    if (isOpen(from)) { say('Il mondo è aperto: chiudi prima il gioco.'); process.exit(1); }
    say('Copio il mondo...');
    copyWorld(from, path.join(WORLD, 'mondo'));
  }
  fs.copyFileSync(eula, path.join(WORLD, 'eula.txt'));
  fs.writeFileSync(path.join(WORLD, 'server.properties'), [
    `server-port=${PORT}`, 'server-ip=127.0.0.1', 'online-mode=false', 'level-name=mondo', 'level-seed=20261225', 'gamemode=survival',
    'difficulty=normal', 'view-distance=5', 'simulation-distance=4', 'max-players=20', 'spawn-protection=0', 'motd=Palestra bot'
  ].join('\n'));

  java = spawn('java', ['-Xms512M', slots.length > 4 ? '-Xmx2560M' : '-Xmx1536M', `-DbundlerRepoDir=${HOME}`, '-jar', path.join(HOME, 'server.jar'), 'nogui'], { cwd: WORLD, stdio: ['pipe', 'pipe', 'ignore'] });
  java.stdout.on('data', d => { const p = (rest + d).split('\n'); rest = p.pop(); for (const l of p) for (const w of watchers) w(l); });
  java.stdin.on('error', () => {});
  java.on('error', e => { say(`Java non parte: ${e.message}`); process.exit(1); });
  java.on('exit', c => { up = false; for (const k of kids) if (k.connected) k.send({ stop: true }); if (!closing) say(`Server chiuso (${c}).`); if (!ready) process.exit(1); });
  watchers.add(line => { for (const c of kids) if (c.connected) c.send({ line }); });
}
const waitLine = (re, ms) => new Promise(res => {
  const w = l => { if (re.test(l)) end(true); };
  const end = v => { watchers.delete(w); clearTimeout(t); res(v); };
  const t = setTimeout(() => end(false), ms);
  watchers.add(w);
});
// errori nei comandi: senza questo una prova preparata male sembrerebbe valida
if (!squad) watchers.add(l => { if (/Incorrect argument|Unknown or incomplete|Expected|Invalid|not loaded|<--\[HERE\]/.test(l)) say(`COMANDO ERRATO: ${l.trim().slice(0, 200)}`); });

// Chi entra per guardare diventa spettatore accanto a un bot
watchers.add(l => {
  const who = l.match(/\]: (\w+) joined the game/)?.[1];
  if (squad || !who || /^(Allievo|Persona)\d+[a-z]?$/.test(who)) return;
  setTimeout(() => {
    cmd(`gamemode spectator ${who}`);
    cmd(`effect give ${who} minecraft:night_vision infinite 0 true`);
    if (show && !current) { say(`${who} è entrato`); return; }
    cmd(`tp ${who} Allievo${slots.length}`);
    cmd(`tell ${who} Premi 1 e scegli Teletrasporto per passare da un bot all'altro. Clic sinistro su un bot per vedere dai suoi occhi, Shift per uscire.`);
  }, 2000);
});

function report() {
  let text = '# Palestra dei mestieri\n';
  let eps = [];
  try { eps = fs.readFileSync(LOG, 'utf8').trim().split('\n').map(l => JSON.parse(l)); } catch { /* nessuno */ }
  for (const role of ['minatore', 'contadino', 'guardia', 'compagno']) {
    const mine = eps.filter(e => e.role === role && e.score !== null);
    if (!mine.length) continue;
    const avg = l => (l.length ? (l.reduce((s, e) => s + e.score, 0) / l.length).toFixed(2) : '-');
    const third = Math.ceil(mine.length / 3);
    text += `\n## ${role}: ${mine.length} prove, ${mine.filter(e => e.died).length} morti\nMedia primo terzo ${avg(mine.slice(0, third))}, ultimo terzo ${avg(mine.slice(-third))}, strategia di partenza ${avg(mine.filter(e => e.id === 1))}\n`;
    for (const v of strategies.ranking(role).slice(0, 5)) text += `- #${v.id} media ${(v.sum / v.tries).toFixed(2)} su ${v.tries}: ${JSON.stringify(v.genes)}\n`;
  }
  fs.writeFileSync(path.join(DATA, 'report.md'), text);
  return text;
}

async function shutdown(why, code = 0) {
  if (closing) return;
  closing = true;
  if (squad) process.exit(code);
  for (const c of kids) if (c.connected) c.send({ stop: true });
  say(`Chiudo: ${why}`);
  console.log(report());
  if (up) { cmd('stop'); for (let i = 0; i < 60 && up; i++) await sleep(500); if (up) java.kill(); }
  process.exit(code);
}
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(s, () => shutdown('richiesta di arresto'));
process.on('unhandledRejection', e => say(`Errore: ${e?.message || e}`));
process.on('uncaughtException', e => say(`Errore: ${e.stack?.slice(0, 300) || e}`));

if (!squad && !await waitLine(/Done \(/, 180_000)) await shutdown('il server non è partito', 1);
ready = true;
if (!squad) cmd('time set noon');
if (!squad) cmd('gamerule random_tick_speed 60'); // piante circa 20 volte più veloci: conta la strategia, non l'attesa
if (!squad) say(show ? 'Server pronto, aspetto un ordine.' : `Server pronto. ${slots.map(s => s.join('+')).join(', ')} per ${minutes} minuti.`);

if (CASA && !squad) {
  const b = boxAt(CASA), area = `${b.from.join(' ')} ${b.to.join(' ')}`;
  cmd(`gamerule max_block_modifications ${volume(b)}`);
  cmd('gamerule random_tick_speed 3');
  cmd('gamerule advance_time false');
  cmd('gamerule advance_weather false');
  cmd('gamerule spawn_mobs true');
  cmd('weather clear');
  cmd('time set 18000');
  cmd(`forceload add ${b.from[0]} ${b.from[2]} ${b.to[0]} ${b.to[2]}`);
  await sleep(12_000);
  // Al buio, come casa la prima notte: i mostri arrivano da tutte le parti
  for (const t of ['torch', 'wall_torch', 'soul_torch', 'soul_wall_torch', 'copper_torch', 'copper_wall_torch', 'lantern', 'soul_lantern']) cmd(`fill ${area} minecraft:air replace minecraft:${t}`);
}

const deadline = Number(process.env.SCADENZA) || Date.now() + minutes * 60_000;
const item = (slot, id, n = 1) => `{Slot:${slot}b,id:"minecraft:${id}",count:${n}}`;
const chest = (p, list) => cmd(`setblock ${p.x} ${p.y} ${p.z} minecraft:chest{Items:[${list.join(',')}]} replace`);
const fill = (a, b, block, mode = '') => cmd(`fill ${a.x} ${a.y} ${a.z} ${b.x} ${b.y} ${b.z} minecraft:${block} ${mode}`.trim());
const nextSite = () => { fs.writeFileSync(path.join(DATA, 'posto.json'), String(++site)); return site; };
let site = (() => { try { return JSON.parse(fs.readFileSync(path.join(DATA, 'posto.json'), 'utf8')); } catch { return 0; } })();

const bowmen = g => (TEAM > 1 ? g.arco ?? Number(process.env.ARCO ?? 1) : 0); // 1: l'ultima guardia sta sul tetto con l'arco, 2: tutte, 0: nessuna
const genes_arco = g => bowmen(g) > 0;
const HOUSE = 3; // metà larghezza della casa da difendere
const HALF = CASA ? CASA[3] || 4 : HOUSE;
const TEAM = Math.min(3, Number(process.env.SQUADRA_GUARDIE || 3)); // guardie per casa
// Terreno naturale: contadini e guardie lavorano ogni volta in un posto diverso del mondo. ARENA=piatta per le vecchie piattaforme
const WILD = process.env.ARENA !== 'piatta';
const PLANT = /leaves|_log$|_stem$|mushroom_block|vine|bamboo/;
// Porta il bot in un posto nuovo e lo guarda: r = quanto terreno serve, erba = quanta parte deve essere prato, gobbe = dislivello massimo
const findBiome = (name, x, z) => new Promise(res => {
  const w = l => { const m = l.includes(name) && l.match(/ is at \[(-?\d+), [^,]*, (-?\d+)\]/); if (m) end([Number(m[1]), Number(m[2])]); };
  const end = v => { watchers.delete(w); clearTimeout(t); res(v); };
  const t = setTimeout(() => end(null), 8000);
  watchers.add(w);
  cmd(`execute positioned ${x} 64 ${z} run locate biome ${name}`);
});
async function land(bot, { r = 0, erba = 0, gobbe = 99, bioma = '', alberi = 0, tries = 12 } = {}) {
  for (let i = 0; i < tries && !closing; i++) {
    const n = squad ? await ask({ site: true }) : nextSite();
    let x = 6000 + (n % 40) * 250, z = 6000 + Math.floor(n / 40) * 250;
    if (bioma) { // parte dal posto adatto più vicino e si sposta un po'
      const q = await findBiome(bioma, x + Math.round(Math.random() * 3000), z + 3000 + Math.round(Math.random() * 3000));
      if (q) [x, z] = q.map(v => v + Math.round(Math.random() * 100 - 50));
    }
    cmd(`effect give ${bot.username} minecraft:slow_falling 20 0 true`);
    cmd(`tp ${bot.username} ${x} 200 ${z}`);
    await sleep(2500);
    cmd(`spreadplayers ${x} ${z} 0 40 false ${bot.username}`);
    await sleep(2000);
    const p = bot.entity.position.floored();
    if (p.y > 198 || Math.hypot(p.x - x, p.z - z) > 90) continue; // mare aperto
    cmd(`effect clear ${bot.username}`);
    if (!r) return p;
    // aspetta che il terreno attorno sia arrivato davvero, altrimenti sembra tutto vuoto
    const here = () => [[-r, -r], [r, -r], [-r, r], [r, r], [0, 0]].every(([dx, dz]) => bot.blockAt(new Vec3(p.x + dx, p.y - 1, p.z + dz)));
    for (let w = 0; w < 40 && !here(); w++) await sleep(250);
    // Guarda il punto d'arrivo e poi quelli attorno: basta che uno vada bene
    const around = [];
    for (let dx = -24; dx <= 24; dx += 8) for (let dz = -24; dz <= 24; dz += 8) around.push([dx, dz]);
    around.sort((u, v) => Math.hypot(...u) - Math.hypot(...v));
    const tops = new Map();
    const top = (x, z) => { // prima superficie sotto gli alberi: { y, name }
      const key = `${x},${z}`;
      if (!tops.has(key)) {
        let y = p.y + 16, b;
        while (y > p.y - 16 && (!(b = bot.blockAt(new Vec3(x, y, z))) || (b.boundingBox !== 'block' && !/water|lava|^snow$/.test(b.name)) || PLANT.test(b.name))) y--;
        tops.set(key, b && !/water|lava|snow|ice/.test(b.name) ? { y, name: b.name } : null);
      }
      return tops.get(key);
    };
    for (const [ox, oz] of around) {
      let low = Infinity, high = -Infinity, grass = 0, all = 0, bad = false;
      for (let dx = -r; dx <= r && !bad; dx += 2) for (let dz = -r; dz <= r && !bad; dz += 2) {
        const t = top(p.x + ox + dx, p.z + oz + dz);
        all++;
        if (!t) { bad = true; break; }
        if (/grass_block|^dirt$|podzol|coarse_dirt/.test(t.name)) grass++;
        low = Math.min(low, t.y); high = Math.max(high, t.y);
        if (high - low > gobbe) bad = true;
      }
      if (bad || grass / all < erba) continue;
      const c = new Vec3(p.x + ox, top(p.x + ox, p.z + oz).y + 1, p.z + oz);
      const trunks = alberi ? bot.findBlocks({ point: c, matching: b => /_log$/.test(b.name), maxDistance: 18, count: 400 }).filter(q => !/_log$/.test(bot.blockAt(q.offset(0, -1, 0))?.name || '')).length : 0;
      if (trunks < alberi) continue;
      if (process.env.DEBUG_RUOLI) console.log(`   posto ${c} al tentativo ${i + 1}: dislivello ${high - low}, prato ${grass}/${all}, alberi ${trunks}`);
      return c;
    }
  }
  throw new Error('nessun posto adatto');
}
const LAND = { contadino: { r: 8, erba: 0.9, gobbe: 5, bioma: 'minecraft:plains' }, guardia: { r: 12, gobbe: 9, bioma: '#minecraft:is_forest', alberi: 12, tries: 20 } };
// Toglie gli alberi attorno: anche una persona sceglie una radura
const clearing = (p, r) => { for (const t of ['#minecraft:logs', '#minecraft:leaves']) for (const y of [-2, 9]) cmd(`fill ${p.x - r} ${p.y + y} ${p.z - r} ${p.x + r} ${p.y + y + 10} ${p.z + r} minecraft:air replace ${t}`); };
const hold = (p, r) => { cmd(`forceload add ${p.x - r} ${p.z - r} ${p.x + r} ${p.z + r}`); return () => cmd(`forceload remove ${p.x - r} ${p.z - r} ${p.x + r} ${p.z + r}`); };
// Ogni preparazione restituisce la posizione della cassa; il bot compare lì accanto
const arenas = {
  minatore(g, k, site) {
    const p = new Vec3(3000 + (site % 40) * 160, g.quota, 3000 + Math.floor(site / 40) * 160); // roccia mai toccata
    cmd(`forceload add ${p.x - 16} ${p.z - 16} ${p.x + 16} ${p.z + 16}`);
    return { p, clear: () => cmd(`forceload remove ${p.x - 16} ${p.z - 16} ${p.x + 16} ${p.z + 16}`), build() {
      fill(p.offset(-3, -1, -3), p.offset(3, 4, 3), 'stone');
      fill(p.offset(-2, 0, -2), p.offset(2, 2, 2), 'air');
      cmd(`setblock ${p.x - 2} ${p.y} ${p.z - 2} minecraft:torch`);
      chest(p, [item(0, 'diamond_pickaxe'), item(1, 'diamond_pickaxe'), item(2, 'torch', 32), item(3, 'cobblestone', 32), item(4, 'iron_sword'), item(5, 'shield'), item(6, 'cooked_beef', 64), item(7, 'iron_helmet'), item(8, 'iron_chestplate'), item(9, 'oak_door', 4), item(10, 'iron_leggings'), item(11, 'iron_boots'), item(12, 'water_bucket')]);
    } };
  },
  contadino(g, k, site, spot) {
    const p = spot || new Vec3(1000 + k * 100, 150, 1000);
    const free = spot && hold(p, 24);
    if (!spot) cmd(`forceload add ${p.x - 32} ${p.z - 32} ${p.x + 32} ${p.z + 32}`);
    // un campo su due ha già la cassa sopra il composter, come può metterla il giocatore
    const pile = k % 2;
    const chestAt = p.offset(0, pile, 0);
    return { p: chestAt, clear() { free?.(); }, build() {
      cmd(`kill @e[type=!player,x=${p.x},y=${p.y},z=${p.z},distance=..45]`); // via i mostri della prova precedente
      cmd('time set 4000'); // stessa ora per tutti: circa 7 minuti di giorno, poi arriva la sera
      if (spot) {
        clearing(p, 11);
        cmd(`setblock ${p.x} ${p.y - 1} ${p.z} minecraft:dirt`);
        fill(p, p.offset(0, 2, 0), 'air');
      } else {
      // solo un prato con qualche gobba e qualche buca: recinto, acqua e campo deve farli lui
      fill(p.offset(-26, -3, -26), p.offset(26, 6, 26), 'air');
      fill(p.offset(-26, -3, -26), p.offset(26, -3, 26), 'glowstone');
      fill(p.offset(-26, -2, -26), p.offset(26, -2, 26), 'dirt');
      fill(p.offset(-26, -1, -26), p.offset(26, -1, 26), 'grass_block');
      for (let i = 0; i < 70; i++) {
        const [x, z] = [0, 0].map(() => Math.floor(Math.random() * 45) - 22);
        if (Math.abs(x) + Math.abs(z) > 2) cmd(`setblock ${p.x + x} ${p.y - (i % 2)} ${p.z + z} minecraft:${i % 2 ? 'air' : 'dirt'}`);
      }
      }
      if (pile) cmd(`setblock ${p.x} ${p.y} ${p.z} minecraft:composter`);
      chest(chestAt, [item(0, 'iron_hoe'), item(8, 'iron_hoe'), item(9, 'iron_hoe'), item(1, 'wheat_seeds', 64), item(2, 'carrot', 6), item(3, 'cooked_beef', 64), item(4, 'oak_fence', 64), item(10, 'oak_fence', 64), item(5, 'water_bucket'), item(12, 'oak_fence_gate'), ...(pile ? [] : [item(23, 'composter')]), item(13, 'pumpkin_seeds', 10), item(14, 'melon_seeds', 10), item(15, 'iron_axe'), item(16, 'iron_sword'), item(20, 'torch', 16), item(17, 'shield'), item(18, 'iron_helmet'), item(19, 'iron_chestplate'), item(6, 'iron_shovel'), item(7, 'dirt', 32), item(21, 'iron_leggings'), item(22, 'iron_boots')]);
    } };
  },
  // Una casa in mezzo a un prato, con un abitante dentro. Tutto chiuso in una scatola a prova di creeper
  guardia(g, k, spot) {
    if (CASA) return realHouse(k);
    const p = spot ? spot.offset(0, 0, -5) : new Vec3(1000 + k * 100, 150, 1300);
    const free = spot && hold(p.offset(0, 0, 5), 24);
    if (!spot) cmd(`forceload add ${p.x - 24} ${p.z - 24} ${p.x + 24} ${p.z + 28}`);
    const post = p.offset(0, 0, 5); // centro della casa; la cassa è fuori, davanti alla porta
    const wipe = () => cmd(`kill @e[type=!player,x=${post.x},y=${post.y},z=${post.z},distance=..45]`);
    return { p, post, clear() { wipe(); free?.(); }, build() {
      wipe();
      if (spot) { // la casa sta sul terreno com'è: solo la base e l'ingresso vengono spianati
        if (process.env.GYM !== 'bosco') cmd('time set night'); // nell'allenamento lungo il giorno e la notte scorrono
        clearing(post, HOUSE + 2); // il bosco resta: si toglie solo quello che sta dove va la casa
        fill(post.offset(-HOUSE - 2, 0, -HOUSE - 4), post.offset(HOUSE + 2, 7, HOUSE + 2), 'air');
        fill(post.offset(-HOUSE - 2, -5, -HOUSE - 4), post.offset(HOUSE + 2, -1, HOUSE + 2), 'dirt');
        fill(post.offset(-HOUSE - 2, -1, -HOUSE - 4), post.offset(HOUSE + 2, -1, HOUSE + 2), 'grass_block');
      } else {
      fill(post.offset(-21, -2, -21), post.offset(21, 9, 21), 'obsidian', 'hollow');
      fill(post.offset(-20, -1, -20), post.offset(20, -1, 20), 'grass_block'); // un solo strato: le buche restano basse
      for (let x = -18; x <= 18; x += 6) for (let z = -18; z <= 18; z += 6) cmd(`setblock ${post.x + x} ${p.y + 8} ${post.z + z} minecraft:light[level=15]`);
      }
      fill(post.offset(-HOUSE, -1, -HOUSE), post.offset(HOUSE, 4, HOUSE), 'oak_planks', 'hollow');
      for (const s of [-HOUSE, HOUSE]) fill(post.offset(s, 1, -1), post.offset(s, 2, 1), 'glass');
      fill(post.offset(-1, 1, HOUSE), post.offset(1, 2, HOUSE), 'glass');
      cmd(`setblock ${post.x} ${p.y} ${post.z - HOUSE} minecraft:oak_door[half=lower,facing=south]`);
      cmd(`setblock ${post.x} ${p.y + 1} ${post.z - HOUSE} minecraft:oak_door[half=upper,facing=south]`);
      cmd(`setblock ${post.x + 2} ${p.y} ${post.z + 2} minecraft:torch`);
      // tetto più largo dei muri: i ragni non riescono a salirci e l'arciere si affaccia dal bordo
      if (genes_arco(g)) fill(post.offset(-HOUSE - 1, 4, -HOUSE - 1), post.offset(HOUSE + 1, 4, HOUSE + 1), 'oak_planks');
      cmd(`summon minecraft:villager ${post.x} ${p.y} ${post.z} {NoAI:1b,PersistenceRequired:1b,CustomName:"Abitante${k}"}`);
      chest(p, guardKit());
    } };
  }
};

// Una replica della casa vera e dei suoi dintorni, rifatta a ogni prova. La cassa più vicina al posto (o una nuova) diventa quella delle guardie
function realHouse(k) {
  const from = boxAt(CASA), to = boxAt(replica(CASA, k)), post = new Vec3(...replica(CASA, k));
  const zone = `${to.from[0]} ${to.from[2]} ${to.to[0]} ${to.to[2]}`;
  const wipe = () => cmd(`kill @e[type=!player,x=${post.x},y=${post.y},z=${post.z},distance=..60]`);
  cmd(`forceload add ${zone}`);
  const arena = { p: post, post, spots: null, clear: wipe, build() {
    wipe();
    cmd(`clone ${from.from.join(' ')} ${from.to.join(' ')} ${to.from.join(' ')}`);
    wipe(); // gli oggetti usciti dai blocchi sostituiti
  }, async locate(bot) {
    cmd(`effect give ${bot.username} minecraft:resistance 10 4 true`);
    cmd(`tp ${bot.username} ${post.x}.5 ${post.y + 1} ${post.z}.5`);
    for (let i = 0; i < 160 && !(bot.entity.position.distanceTo(post) < 12 && bot.blockAt(post.offset(12, 0, 12)) && bot.blockAt(post.offset(-12, 0, -12))); i++) await sleep(250);
    await sleep(1000);
    const open = q => [0, 1].every(d => bot.blockAt(q.offset(0, d, 0))?.boundingBox === 'empty' && !/water|lava/.test(bot.blockAt(q.offset(0, d, 0)).name)) && bot.blockAt(q.offset(0, -1, 0))?.boundingBox === 'block';
    const cells = [];
    for (let x = -8; x <= 8; x++) for (let y = -2; y <= 2; y++) for (let z = -8; z <= 8; z++) if (open(post.offset(x, y, z))) cells.push(post.offset(x, y, z));
    const near = q => cells.filter(c => !c.equals(q) && Math.abs(c.y - q.y) <= 1 && c.distanceTo(q) < 4).sort((a, b) => a.distanceTo(q) - b.distanceTo(q));
    const boxes = bot.findBlocks({ point: post, matching: bot.registry.blocksByName.chest.id, maxDistance: 8, count: 20 }).filter(c => Math.abs(c.y - post.y) <= 2).sort((a, b) => a.distanceTo(post) - b.distanceTo(post));
    const p = boxes.find(c => near(c).length >= TEAM) || cells.sort((a, b) => a.distanceTo(post) - b.distanceTo(post)).find(c => near(c).length >= TEAM);
    if (!p) throw new Error('attorno al posto non c\'è spazio');
    arena.p = p;
    arena.spots = near(p);
    chest(p, guardKit());
    if (!p.equals(post) && open(post)) cmd(`summon minecraft:villager ${post.x} ${post.y} ${post.z} {NoAI:1b,PersistenceRequired:1b,CustomName:"Abitante${k}"}`);
  } };
  return arena;
}
const guardKit = () => Array.from({ length: TEAM }, (_, i) => ['iron_sword', 'shield', 'iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'].map((n, j) => item(i * 6 + j, n)).concat(item(24 - i, 'cooked_beef', 64), item(18 + i, 'iron_sword'))).flat();

function connect(name) {
  return new Promise((resolve, reject) => {
    const bot = mineflayer.createBot({ host: '127.0.0.1', port: PORT, username: name, version: '1.21.11', viewDistance: 5 });
    bot.loadPlugin(pkg.pathfinder);
    bot.once('spawn', () => resolve(bot));
    bot.once('end', () => { bot.gone = true; reject(new Error('disconnesso')); });
    bot.on('error', e => reject(e));
    setTimeout(() => reject(new Error('non riesce a entrare')), 40_000);
  });
}

const CROWD = Number(process.env.ONDA || 2); // quanto sono folte le ondate
// Ondate sempre più grandi, da tutti i lati, uguali per ogni squadra (i mostri non aumentano se aggiungi una guardia): la forza della squadra si vede da quanto resiste
function waves(p, active, bot = null, tag = 'onda', tally = { n: 0 }) {
  // Il terreno sotto gli alberi: altrimenti i mostri nascerebbero in cima ai tronchi
  const ground = (x, z) => { for (let y = p.y + 14; bot && y > p.y - 14; y--) { const b = bot.blockAt(new Vec3(x, y, z)); if (b && /water|lava/.test(b.name)) return null; if (b?.boundingBox === 'block' && !PLANT.test(b.name)) return y + 1; } return null; };
  const natural = (x, z) => { const y = ground(x, z); return y !== null && /grass_block|dirt|podzol|mycelium|sand|gravel|stone|mud|clay|snow|moss/.test(bot.blockAt(new Vec3(x, y - 1, z))?.name || ''); };
  const kinds = ['zombie', 'skeleton', 'spider', 'zombie', 'creeper', 'husk'];
  let n = 0;
  return (async () => {
    while (active()) {
      n++;
      for (let i = 0; i < Math.min(8, 1 + Math.floor(n * 0.7)) * CROWD; i++) {
        const a = Math.random() * 2 * Math.PI;
        tally.n++;
        const kind = kinds[(n + i) % kinds.length];
        const hat = WILD && /zombie|skeleton/.test(kind) ? ',equipment:{head:{id:"minecraft:leather_helmet",count:1}}' : ''; // non bruciano al sole
        let x = Math.round(p.x + Math.cos(a) * 17), z = Math.round(p.z + Math.sin(a) * 17);
        // attorno a una casa vera ci sono altri edifici: non sui tetti
        for (let t = 1; CASA && t < 12 && !natural(x, z); t++) { x = Math.round(p.x + Math.cos(a + t * 0.5) * 17); z = Math.round(p.z + Math.sin(a + t * 0.5) * 17); }
        const y = WILD ? ground(x, z) : p.y;
        cmd(`${y === null ? `execute positioned ${x} ${p.y} ${z} positioned over motion_blocking_no_leaves run summon minecraft:${kind} ~ ~ ~` : `summon minecraft:${kind} ${x} ${y} ${z}`} {PersistenceRequired:1b,Tags:["${tag}"]${hat}}`);
      }
      for (let i = 0; i < 15 && active(); i++) await sleep(1000);
    }
  })();
}

// Scatola nera: com'è morto, dove, cosa faceva e dov'era la lava rispetto a lui
// colpi che restano a [spada, elmo, corazza, gambali, stivali, scudo]: 0 = rotto o mai avuto
const gear = bot => [bot.inventory.items().find(i => /_sword$/.test(i.name)), ...[5, 6, 7, 8, 45].map(s => bot.inventory.slots[s])].map(i => (i ? i.maxDurability - (i.durabilityUsed || 0) : 0));
function recorder(bot) {
  let box = null;
  const doing = () => (bot.targetDigBlock ? `scava ${bot.targetDigBlock.name} a ${bot.targetDigBlock.position.minus(bot.entity.position.floored())}` : ['forward', 'back', 'left', 'right', 'jump', 'sprint'].filter(n => bot.controlState[n]).join('+') || 'fermo');
  const trail = [];
  const track = setInterval(() => { trail.push({ y: Math.round(bot.entity.position.y), fa: doing(), salute: Math.round(bot.health), fame: bot.food, mano: bot.heldItem?.name, resta: gear(bot), cibo: bot.inventory.items().filter(i => /^(cooked_|bread)/.test(i.name)).reduce((n, i) => n + i.count, 0), mostri: Object.values(bot.entities).filter(e => isHostile(e) && e.position.distanceTo(bot.entity.position) < 5).length, micce: Object.values(bot.entities).filter(e => e.name === 'creeper' && bot.fuses?.get(e) > 0).map(e => `${bot.fuses.get(e)}@${e.position.distanceTo(bot.entity.position).toFixed(0)}`), lava: bot.findBlocks({ matching: bot.registry.blocksByName.lava.id, maxDistance: 3, count: 3 }).map(q => `${q.minus(bot.entity.position.floored())}`) }); if (trail.length > (process.env.DEBUG_RUOLI ? 60 : 12)) trail.shift(); }, 1000);
  const obituary = l => { const m = l.match(new RegExp(`\\]: ${bot.username} ((?:was|died|drowned|fell|tried|burned|suffocated|went|starved|hit|blew|walked|experienced|withered|froze).*)`)); if (m && !box) box = { causa: m[1].trim(), ultimi: trail.slice() }; };
  watchers.add(obituary);
  return { get box() { return box; }, get gear() { return trail.findLast(t => t.salute > 0)?.resta; }, end() { clearInterval(track); watchers.delete(obituary); } };
}

// GENI='[{"folla":0},{}]': confronto tra varianti della strategia migliore, una per posto, senza toccare i punteggi
const TRIAL = process.env.GENI ? JSON.parse(process.env.GENI) : null;
const pick = async (role, k = 0) => (TRIAL ? { id: `prova${k % TRIAL.length}`, genes: { ...strategies.best(role), ...TRIAL[k % TRIAL.length] } } : show ? { id: 'migliore', genes: strategies.best(role) } : squad ? ask({ next: role }) : strategies.next(role));
function record(who, role, id, genes, score, died, begun, info, error) {
  if (squad) process.send({ report: [role, id, score] });
  else if (!show && !TRIAL) strategies.report(role, id, score);
  if (!show) fs.appendFileSync(TRIAL ? path.join(DATA, 'confronto.jsonl') : LOG, JSON.stringify({ time: new Date().toISOString(), role, id, genes, score, died, seconds: Math.round((Date.now() - begun) / 1000), info, error }) + '\n');
  say(`${who} ${role} #${id}: ${score === null ? 'non valida' : score.toFixed(2)}${died ? ' (morto)' : ''} ${JSON.stringify(info)}${error ? ` [${error}]` : ''}`);
}
const grave = (role, id, box) => fs.appendFileSync(path.join(DATA, 'morti.jsonl'), JSON.stringify({ time: new Date().toISOString(), role, id, ...box }) + '\n');

// Una squadra di guardie attorno a una casa. Stessi geni per tutte e un punteggio solo: conviene aiutarsi
async function teamEpisode(bots, k) {
  const { id, genes } = await pick('guardia', k);
  let arena, p, post;
  try { arena = arenas.guardia(genes, k, WILD && !CASA ? await land(bots[0], LAND.guardia) : null); } catch (e) { say(`Allievo${k + 1}: ${e.message}`); record(bots[0].username, 'guardia', id, genes, null, false, Date.now(), {}, e.message); return; }
  ({ p, post } = arena);
  const begun = Date.now();
  const names = bots.map(b => b.username);
  const noted = new Set(); // creeper già contati
  const broken = new Set(); // pezzi di casa distrutti
  let done = false, score = null, info = {}, error = '', lost = false;
  const tapes = bots.map(recorder);
  const inHouse = q => Math.abs(q.x - post.x) <= HALF && Math.abs(q.z - post.z) <= HALF && q.y >= post.y && q.y <= post.y + 4;
  const WALLS = CASA ? /planks|glass|door|_log$|stairs|slab|fence|bricks|chest/ : /planks|glass|door/;
  const onBlock = (was, now) => { if (was && now && inHouse(now.position) && WALLS.test(was.name) && !WALLS.test(now.name)) broken.add(`${now.position}`); };
  const onLine = l => { if (l.includes(`'Abitante${k}'`) && /died/.test(l)) lost = true; };
  const dead = new Set();
  let workers = [];
  const handlers = bots.map((b, i) => () => { dead.add(b.username); workers[i]?.stop('morto'); });
  try {
    await sleep(4000);
    arena.build();
    await sleep(500);
    if (arena.locate) { await arena.locate(bots[0]); p = arena.p; }
    for (const [i, b] of bots.entries()) {
      cmd(`clear ${b.username}`);
      const s = arena.spots?.[i] || p.offset(1 - i * 2, 0, 0);
      cmd(`tp ${b.username} ${s.x}.5 ${s.y} ${s.z}.5`);
      cmd(`effect give ${b.username} minecraft:instant_health 1 5`);
      cmd(`effect give ${b.username} minecraft:saturation 1 20`);
    }
    const ok = b => b.entity.position.distanceTo(p) < 5 && b.blockAt(p)?.name === 'chest';
    for (let i = 0; i < 40 && !bots.every(ok); i++) await sleep(500);
    if (!bots.every(ok)) throw new Error('palestra non pronta');
    await sleep(1500);
    workers = bots.map(b => createWorker(b, { allies: names, noted, say: t => { if (process.env.DEBUG_RUOLI) console.log(`   [${b.username}] dice: ${t}`); } }));
    current = { stop: why => workers.forEach(w => w.stop(why)) };
    if (show) cmd(`tp @a[gamemode=spectator] ${names[0]}`);
    bots.forEach((b, i) => { b.on('death', handlers[i]); b.on('blockUpdate', onBlock); });
    watchers.add(onLine);
    const ms = LENGTH.guardia;
    const start = Date.now();
    const timer = setTimeout(() => workers.forEach(w => w.stop('tempo scaduto')), ms + 5000);
    // Senza armatura la prova non dice niente sulla strategia: si butta
    let bare = false;
    setTimeout(() => { if (!done && bots.some(b => b.health > 0 && !b.gone && !b.inventory.slots[6])) { bare = true; workers.forEach(w => w.stop('tempo scaduto')); } }, 25_000);
    const tally = { n: 0 };
    waves(post, () => !done && !closing, bots[0], `onda${k}`, tally);
    const lived = await Promise.all(workers.map(async (w, i) => {
      // la cassa si apre uno alla volta, altrimenti prendono le stesse cose
      await sleep(i * 2500);
      try {
        if (bowmen(genes) === 2 || (bowmen(genes) === 1 && i === TEAM - 1)) {
          await w.takeKit(p, 'guardia');
          cmd(`give ${names[i]} minecraft:bow 1`); cmd(`give ${names[i]} minecraft:arrow 320`);
          cmd(`tp ${names[i]} ${post.x} ${post.y + 5} ${post.z}`);
          await sleep(1000);
          await w.archer(post.offset(0, 5, 0), HOUSE + 1, ms - (Date.now() - start)); // se cade continua con la spada
        }
        const left = ms - Math.max(i * 2500, Date.now() - start);
        if (left > 0) await w.guard(p, genes, left, post, HALF);
      } catch (e) { const why = dead.has(names[i]) ? 'morto' : e.message; if (!error || error === 'morto') error = why; }
      return Math.min(Date.now() - start, ms) / 60_000;
    }));
    done = true;
    clearTimeout(timer);
    if (bare) throw new Error('attrezzatura non presa');
    if (bots.some(b => b.gone) || (error && !/^(morto|tempo scaduto|cambio)$/.test(error))) throw new Error(error || 'disconnesso');
    const kills = [];
    for (const b of bots) { const n = await killCount(b.username); kills.push(n - (b.killsBefore || 0)); b.killsBefore = n; }
    // mostri ancora in giro alla fine: senza questo converrebbe nascondersi sul tetto e non combattere
    cmd(`execute store result score vivi${k} uccisi if entity @e[tag=onda${k}]`);
    const left = tally.n ? Math.min(1, (await killCount(`vivi${k}`)) / tally.n) : 0;
    const sum = key => workers.reduce((s, w) => s + w.creeperStats[key], 0);
    const creeper = Object.fromEntries(Object.keys(workers[0].creeperStats).map(n => [n, Math.round(sum(n))]));
    info = { rimasti: Number(left.toFixed(2)), arrivati: tally.n, uccisioni: kills, minuti: lived.map(t => Number(t.toFixed(1))), morti: dead.size, pasti: workers.map(w => w.bites), critici: workers.map(w => w.crits), sganci: workers.map(w => w.kites), ...(genes_arco(genes) ? { arco: workers.map(w => w.bow) } : {}), resta: tapes.map(t => t.box ? t.box.ultimi.findLast(x => x.salute > 0)?.resta : t.gear), creeper, casa: broken.size, abitante: lost ? 'morto' : 'salvo' };
    // Punti: soprattutto quanto resiste. I minuti contano al quadrato: reggere le ultime ondate, le più dure, vale molto più delle prime.
    // I nemici uccisi contano poco, ma abbastanza da non premiare chi scappa e basta (e la casa e l'abitante restano da difendere)
    const alive = lived.reduce((a, t) => a + (t / (ms / 60_000)) ** 2, 0) / lived.length;
    score = alive * 100 + (kills.reduce((a, b) => a + b, 0) + creeper.esplosi + creeper.coinvolti) * 0.25 - (creeper.delicati + creeper.compagni) * 2
      - left * 40 - dead.size * 5 - broken.size * 0.3 - (lost ? 25 : 0);
  } catch (e) { error = e.message; score = null; }
  done = true;
  current = show ? { stop() {} } : null;
  await sleep(300);
  bots.forEach((b, i) => {
    b.off('death', handlers[i]); b.off('blockUpdate', onBlock);
    tapes[i].end();
    if (dead.has(b.username)) { grave('guardia', id, tapes[i].box); (info.cause ||= []).push(tapes[i].box?.causa); }
  });
  watchers.delete(onLine);
  workers.forEach(w => w.dispose()); // altrimenti i riflessi di questa prova resterebbero attivi nelle prossime
  arena.clear();
  record(names.join('+'), 'guardia', id, genes, score, dead.size > 0, begun, info, error);
  for (const b of bots) while (b.health <= 0 && !b.gone) await sleep(500);
}

// Il compagno segue una persona su terreno naturale, ogni volta in un posto diverso, di giorno o di notte.
// who = nome di un giocatore vero (solo in "mostra"); altrimenti entra il giocatore finto
const people = [];
// Ogni strategia incontra le stesse persone nello stesso ordine: seguire chi scava è molto più difficile che seguire chi corre
const meetings = new Map();
const met = id => { const n = meetings.get(id) || 0; meetings.set(id, n + 1); return n; };
async function companionEpisode(bot, k, who = null, wanted = '') {
  const { id, genes } = await pick('compagno', k);
  const all = { ...strategies.best('guardia'), ...genes };
  const begun = Date.now();
  const kinds = Object.keys(CHARACTERS);
  let done = false, died = false, score = null, info = {}, error = '', fake = null, player = null, worker = null;
  const tape = recorder(bot);
  const onDeath = () => { died = true; worker?.stop('morto'); };
  const kit = (name, list) => { cmd(`clear ${name}`); for (const [slot, i, n = 1] of list) cmd(slot ? `item replace entity ${name} ${slot} with minecraft:${i} ${n}` : `give ${name} minecraft:${i} ${n}`); cmd(`effect give ${name} minecraft:instant_health 1 5`); cmd(`effect give ${name} minecraft:saturation 1 20`); };
  const armor = m => [['armor.head', `${m}_helmet`], ['armor.chest', `${m}_chestplate`], ['armor.legs', `${m}_leggings`], ['armor.feet', `${m}_boots`]];
  const track = { vicino: 0, visto: 0, addosso: 0, n: 0, danni: 0, morti: 0 };
  let watch = null, handlers = null;
  try {
    if (!who) {
      if (!people[k] || people[k].gone) people[k] = await connect(`Persona${k + 1}`);
      fake = people[k];
    }
    const name = who || fake.username;
    // un prato, un bosco, una montagna: quello che capita
    cmd(`gamemode survival ${name}`);
    await land(bot);
    if (!squad) cmd(`time set ${Math.random() < 0.5 ? 'day' : 'night'}`);
    kit(bot.username, [...armor('iron'), ['weapon.offhand', 'shield'], ['', 'iron_sword'], ['', 'cooked_beef', 64], ['', 'torch', 32], ['', 'cobblestone', 32], ['', 'iron_pickaxe'], ['', 'water_bucket']]);
    const dress = () => kit(name, [...armor(who ? 'iron' : 'leather'), ...(who ? [['weapon.offhand', 'shield']] : []), ['', 'iron_sword'], ['', who ? 'cooked_beef' : 'bread', 32], ['', 'iron_pickaxe'], ['', 'torch', 32]]);
    const join = () => cmd(`tp ${name} ${bot.username}`);
    // prima di cominciare devono essere davvero insieme: il teletrasporto può perdersi mentre il terreno si carica
    const together = async () => { for (let i = 0; i < 15 && !done; i++) { join(); await sleep(1200); const e = bot.players[name]?.entity; if (e?.isValid && e.position.distanceTo(bot.entity.position) < 8 && (!fake || fake.entity.position.distanceTo(bot.entity.position) < 8)) return true; if (process.env.DEBUG_RUOLI) console.log(`   [${bot.username}] non insieme: bot ${bot.entity.position.floored()} persona ${fake?.entity.position.floored()} vista ${e?.position.floored()} vita ${fake?.health}`); } return false; };
    if (!await together()) throw new Error('la persona non arriva');
    dress();
    if (who) cmd(`effect clear ${who} minecraft:night_vision`);
    await sleep(2500);
    const talk = t => { if (who) bot.chat(t); else if (process.env.DEBUG_RUOLI) console.log(`   [${bot.username}] dice: ${t}`); };
    worker = createWorker(bot, { turn: squad ? 20 : 10, say: talk, fight: strategies.best('guardia') });
    current = worker;
    if (show && !who) cmd(`tp @a[gamemode=spectator] ${bot.username}`);
    bot.on('death', onDeath);
    const ms = who ? Infinity : LENGTH.compagno;
    const start = Date.now();
    let act = null, character = '';
    if (fake) {
      character = CHARACTERS[wanted] ? wanted : process.env.CARATTERI?.split(',')[k] || kinds[met(id) % kinds.length];
      act = createPlayer(fake, character);
      let hp = 20;
      const onHealth = () => { if (fake.health < hp) track.danni += hp - fake.health; hp = fake.health; };
      const onFall = async () => { track.morti++; hp = 20; await sleep(2500); if (!done) { await together(); dress(); } };
      fake.on('health', onHealth); fake.on('death', onFall);
      handlers = () => { act.stop(); fake.off('health', onHealth); fake.off('death', onFall); };
      act.play().catch(() => {});
    }
    // agguati: ogni tanto i mostri arrivano attorno alla persona, oltre a quelli naturali della notte
    if (!who) (async () => {
      const wild = ['zombie', 'skeleton', 'husk', 'creeper', 'spider'];
      for (let n = 0; !done && !closing; n++) {
        for (let i = 0; i < 30 && !done; i++) await sleep(1000);
        for (let i = 0; i < 1 + Math.floor(Math.random() * 3) && !done; i++) {
          const a = Math.random() * 2 * Math.PI, r = 11 + Math.random() * 5;
          cmd(`execute at ${name} positioned ~${(Math.cos(a) * r).toFixed(1)} ~ ~${(Math.sin(a) * r).toFixed(1)} positioned over motion_blocking_no_leaves run summon minecraft:${wild[Math.floor(Math.random() * wild.length)]} ~ ~ ~`);
        }
      }
    })();
    const steps = []; // com'è fatto davvero il modo di muoversi di una persona: servirà a rendere più vero il giocatore finto
    watch = setInterval(() => {
      const e = bot.players[name]?.entity;
      const p = fake ? fake.entity?.position : e?.position;
      track.n++;
      if (process.env.DEBUG_RUOLI && track.n % 8 === 0) console.log(`   [${bot.username}] passo: ${bot.entity.position.floored()} ${bot.blockAt(bot.entity.position)?.name} aria ${bot.oxygenLevel} ${Object.keys(bot.controlState).filter(q => bot.controlState[q]).join('+') || 'fermo'} ${bot.pathfinder.goal ? 'percorso' : ''} persona ${p?.floored()} vista ${!!e}`);
      if (!p) return;
      const d = bot.entity.position.distanceTo(p);
      if (d <= 9) track.vicino++;
      if (d < 1.2) track.addosso++;
      if (e) track.visto++;
      if (who) steps.push([Date.now() - start, ...[p.x, p.y, p.z, e.yaw].map(v => Number(v.toFixed(2))), Math.round(worker.life(e))]);
    }, 500);
    const timer = who ? null : setTimeout(() => worker.stop('tempo scaduto'), ms + 5000);
    try { await worker.companion(name, all, ms); } catch (e) { error = died ? 'morto' : e.message; }
    if (timer) clearTimeout(timer);
    done = true;
    act?.stop();
    if (who && steps.length > 60) {
      fs.mkdirSync(path.join(DATA, 'percorsi'), { recursive: true });
      fs.writeFileSync(path.join(DATA, 'percorsi', `${begun}.json`), JSON.stringify(steps));
    }
    const lived = Date.now() - start;
    if (bot.gone || fake?.gone || (error && !died && lived < 0.95 * ms)) throw new Error(error || 'disconnesso');
    const kills = (await killCount(bot.username)) - (bot.killsBefore || 0);
    bot.killsBefore = (bot.killsBefore || 0) + kills;
    const m = lived / 60_000, share = v => Number((v / Math.max(1, track.n)).toFixed(2));
    info = { carattere: character, minuti: Number(m.toFixed(1)), vicino: share(track.vicino), visto: share(track.visto), addosso: share(track.addosso), dannoPersona: Math.round(track.danni), mortiPersona: track.morti, uccisioni: kills, pasti: worker.bites, sganci: worker.kites, seguire: { ...worker.follow }, creeper: Object.fromEntries(Object.entries(worker.creeperStats).map(([a, b]) => [a, Math.round(b)])), finto: act?.done };
    // Punti: prima la salute della persona, poi starle vicino senza intralciarla, poi aiutarla
    score = (share(track.vicino) * 50 - share(track.addosso) * 20) * Math.min(1, lived / LENGTH.compagno) + Math.min(20, kills)
      - track.danni * 0.3 - track.morti * 15 - (died ? 15 : 0) - worker.creeperStats.compagni * 5;
  } catch (e) { error = e.message; score = null; }
  done = true;
  clearInterval(watch);
  handlers?.();
  worker?.dispose();
  current = show ? { stop() {} } : null;
  bot.off('death', onDeath);
  if (died) { await sleep(300); info = { ...info, causa: tape.box?.causa }; grave('compagno', id, tape.box); }
  tape.end();
  cmd(`execute at ${bot.username} run kill @e[type=!player,type=!item,distance=..60]`);
  if (who) cmd(`gamemode spectator ${who}`);
  if (show && fake) { try { fake.quit(); } catch { /* già chiuso */ } fake.gone = true; }
  record(`${bot.username}${fake ? '+' + fake.username : ''}`, 'compagno', id, genes, score, died, begun, info, error);
  while (bot.health <= 0 && !bot.gone) await sleep(500);
}

// Un campo già coltivato, come quello di un giocatore: recinto con cancelletto, cassa fuori, file diverse, qualche buco
function oldField(p) {
  const free = hold(p, 24), box = p.offset(2, 0, -8);
  return { p: box, clear: free, build() {
    cmd('time set 4000');
    clearing(p, 12);
    fill(p.offset(-7, 0, -10), p.offset(7, 6, 7), 'air');
    fill(p.offset(-7, -4, -10), p.offset(7, -2, 7), 'dirt');
    fill(p.offset(-7, -1, -10), p.offset(7, -1, 7), 'grass_block');
    fill(p.offset(-5, 0, -5), p.offset(5, 0, 5), 'oak_fence');
    fill(p.offset(-4, 0, -4), p.offset(4, 0, 4), 'air');
    cmd(`setblock ${p.x} ${p.y} ${p.z - 5} minecraft:oak_fence_gate[facing=north]`);
    const rows = { '-4': 'wheat', '-3': 'wheat', '-2': 'carrots', '-1': 'potatoes', 0: 'wheat', 1: 'beetroots', 2: 'wheat', 3: 'melon_stem', 4: null };
    for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) {
      const at = `${p.x + x} ${p.y - 1} ${p.z + z}`, up = `${p.x + x} ${p.y} ${p.z + z}`, crop = rows[x];
      if (!x && !z) { cmd(`setblock ${at} minecraft:water`); continue; }
      if (!crop) continue;
      if (crop !== 'melon_stem' && Math.random() < 0.03) { cmd(`setblock ${at} minecraft:dirt`); continue; } // calpestata
      cmd(`setblock ${at} minecraft:farmland[moisture=7]`);
      const kind = crop === 'melon_stem' && z > 0 ? 'pumpkin_stem' : crop, top = kind === 'beetroots' ? 3 : 7;
      if (Math.random() > 0.08) cmd(`setblock ${up} minecraft:${kind}[age=${Math.random() < 0.5 ? top : Math.floor(Math.random() * top)}]`);
    }
    chest(box, [item(0, 'iron_hoe'), item(1, 'iron_hoe'), item(2, 'cooked_beef', 64), item(3, 'wheat_seeds', 16), item(4, 'iron_axe'), item(5, 'iron_sword'), item(6, 'shield'), item(7, 'iron_helmet'), item(8, 'iron_chestplate'), item(9, 'iron_leggings'), item(10, 'iron_boots'), item(11, 'oak_fence', 64), item(12, 'water_bucket')]);
  } };
}
async function episode(bot, role, k, old = role === 'contadino' && !!process.env.CAMPO) {
  const { id, genes } = await pick(role);
  let spot = null;
  if (WILD && LAND[role]) try { spot = await land(bot, LAND[role]); } catch (e) { record(bot.username, role, id, genes, null, false, Date.now(), {}, e.message); return; }
  const arena = old && spot ? oldField(spot) : arenas[role](genes, k, role !== 'minatore' ? 0 : squad ? await ask({ site: true }) : nextSite(), spot);
  const { p } = arena;
  let done = false, died = false, score = null, info = {}, error = '';
  const begun = Date.now();
  const tape = recorder(bot);
  const onDeath = () => { died = true; worker?.stop('morto'); };
  let worker = null;
  // vene lasciate a metà: minerali uguali accanto a quelli scavati e mai presi
  const left = new Set();
  let dug = 0;
  const onDug = (b, now) => {
    if (!b || now?.boundingBox === 'block' || bot.entity.position.distanceTo(b.position) > 7) return;
    left.delete(`${b.position}`);
    if (role !== 'minatore' || !/_ore$/.test(b.name)) return;
    dug++;
    const kind = b.name.replace('deepslate_', '');
    for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) {
      const q = b.position.offset(x, y, z);
      if ((x || y || z) && bot.blockAt(q)?.name.replace('deepslate_', '') === kind) left.add(`${q}`);
    }
  };
  bot.on('blockUpdate', onDug);
  try {
    await sleep(4000); // carica il terreno
    arena.build();
    await sleep(500);
    cmd(`clear ${bot.username}`);
    cmd(`tp ${bot.username} ${p.x + 1}.5 ${p.y} ${p.z + 1}.5`);
    cmd(`effect give ${bot.username} minecraft:instant_health 1 5`);
    cmd(`effect give ${bot.username} minecraft:saturation 1 20`);
    for (let i = 0; i < 40 && !(bot.entity.position.distanceTo(p) < 5 && bot.blockAt(p)?.name === 'chest'); i++) await sleep(500);
    if (bot.blockAt(p)?.name !== 'chest') throw new Error('palestra non pronta');
    await sleep(1500);
    worker = createWorker(bot, { turn: squad ? 20 : 10, say: t => { if (process.env.DEBUG_RUOLI) console.log(`   [${bot.username}] dice: ${t}`); }, fight: strategies.best('guardia') });
    current = worker;
    if (show) cmd(`tp @a[gamemode=spectator] ${bot.username}`);
    bot.on('death', onDeath);
    const ms = Math.min(LENGTH[role], Math.max(30_000, deadline - Date.now()));
    const guardTimer = setTimeout(() => worker.stop('tempo scaduto'), ms + 5000);
    const start = Date.now();
    try {
      if (role === 'minatore') info = await worker.mine(p, p, genes, ms);
      if (role === 'contadino') info = await worker.farm(p, genes, ms);
    } catch (e) { error = e.message; if (role === 'contadino') info = { ...worker.progress.farm }; }
    done = true;
    clearTimeout(guardTimer);
    const lasted = (Date.now() - start) / 60_000;
    // bot scollegato o errore immediato: la prova non dice nulla sulla strategia
    if (bot.gone || (error && !died && lasted < 0.3)) throw new Error(error || 'disconnesso');

    const table = role === 'minatore' ? LOOT : CROP_VALUE;
    const inv = died ? {} : Object.fromEntries(bot.inventory.items().reduce((m, i) => m.set(i.name, (m.get(i.name) || 0) + i.count), new Map()));
    const stored = await chestContent(bot, p, died);
    const start0 = role === 'contadino' ? 6 * CROP_VALUE.carrot : 0; // carote date in partenza
    score = (worth(stored, table) + worth(inv, table) - start0) / (ms / 60_000);
    if (role === 'minatore') Object.assign(info, { acqua: worker.waterStats, lava: worker.lavaStats, rifugi: worker.shelters, liberato: worker.freed.volte, minerali: dug, lasciati: left.size });
    info.bottino = Object.fromEntries(Object.entries({ ...stored }).filter(([n]) => table[n]));
    if (!died) info.addosso = Object.fromEntries(Object.entries(inv).filter(([n]) => table[n]));
  } catch (e) { error = e.message; score = null; }
  done = true;
  current = show ? { stop() {} } : null;
  bot.off('death', onDeath);
  if (died) { await sleep(300); info = { ...info, causa: tape.box?.causa }; grave(role, id, tape.box); }
  tape.end();
  bot.off('blockUpdate', onDug);
  worker?.dispose();
  arena.clear();
  record(bot.username, role, id, genes, score, died, begun, info, error);
  while (bot.health <= 0 && !bot.gone) await sleep(500);
}

// Contenuto della cassa letto dal server, anche se il bot è lontano o morto
function chestContent(bot, p) {
  return new Promise(resolve => {
    const w = l => {
      const m = l.match(new RegExp(`${p.x}, ${p.y}, ${p.z} has the following block data: (.*)`));
      if (!m) return;
      const out = {};
      for (const [, body] of m[1].matchAll(/\{([^{}]*id: "minecraft:[^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g)) {
        const id = body.match(/id: "minecraft:(\w+)"/)?.[1];
        const n = Number(body.match(/count: (\d+)/)?.[1] || 1);
        if (id && id !== 'chest') out[id] = (out[id] || 0) + n;
      }
      watchers.delete(w); clearTimeout(t); resolve(out);
    };
    const t = setTimeout(() => { watchers.delete(w); resolve({}); }, 5000);
    watchers.add(w);
    cmd(`data get block ${p.x} ${p.y} ${p.z}`);
  });
}

if (!squad) cmd('scoreboard objectives add uccisi minecraft.custom:minecraft.mob_kills');
// Se la risposta si perde richiede: uno zero finto sposterebbe le uccisioni alla prova dopo
async function killCount(name) {
  for (let i = 0; i < 3; i++) { const n = await askKills(name); if (n !== null) return n; }
  return 0;
}
function askKills(name) {
  return new Promise(resolve => {
    const w = l => { const m = l.match(new RegExp(`${name} has (\\d+) \\[uccisi\\]`)); if (m) { end(Number(m[1])); } else if (l.includes(`Can't get value of uccisi for ${name}`)) end(0); };
    const end = v => { watchers.delete(w); clearTimeout(t); resolve(v); };
    const t = setTimeout(() => end(null), 5000);
    watchers.add(w);
    cmd(`scoreboard players get ${name} uccisi`);
  });
}

// Fa entrare i bot che servono: uno, oppure una squadra per le guardie (Allievo5, Allievo5b, ...)
async function crew(bots, n, role) {
  for (let i = 0; i < (role === 'guardia' ? TEAM : 1); i++) {
    if (bots[i] && !bots[i].gone) continue;
    bots[i] = await connect(`Allievo${n}${i ? 'abc'[i] : ''}`);
    bots[i].killsBefore = await killCount(bots[i].username);
  }
}

if (show) {
  const ORDER = path.join(DATA, 'ordine.txt');
  const roles = [...Object.keys(arenas), 'campo', 'compagno', 'finto', ...Object.keys(CHARACTERS)]; // compagno: segue chi scrive; finto: segue il giocatore finto
  let next = null, asking = null;
  const order = (t, from = null) => {
    t = t.trim().toLowerCase();
    if (![...roles, 'stop', 'chiudi'].includes(t)) return;
    say(`Ordine: ${t}`);
    asking = from;
    next = roles.includes(t) ? (t === 'compagno' && !from ? 'finto' : t) : null;
    if (t === 'chiudi') shutdown('richiesto'); else current?.stop('cambio');
  };
  fs.rmSync(ORDER, { force: true });
  watchers.add(l => { const m = l.match(/\]: (?:\[Not Secure\] )?<(\w+)> (.*)/); if (m && !/^(Allievo|Persona)\d+[a-z]?$/.test(m[1])) order(m[2], m[1]); });
  while (up && !closing) {
    if (fs.existsSync(ORDER)) { const t = fs.readFileSync(ORDER, 'utf8'); fs.rmSync(ORDER, { force: true }); order(t); }
    if (next && !current) {
      const role = next, from = asking;
      next = null;
      // non si aspetta la fine: così gli ordini si leggono anche mentre lavora
      current = { stop() {} };
      (async () => {
        const bots = [];
        try { await crew(bots, 1, role); await (role === 'guardia' ? teamEpisode(bots, 0) : role === 'compagno' || role === 'finto' || CHARACTERS[role] ? companionEpisode(bots[0], 0, role === 'compagno' ? from : null, role) : role === 'campo' ? episode(bots[0], 'contadino', 0, true) : episode(bots[0], role, 0)); }
        catch (e) { say(`Allievo1: ${e.message}`); }
        for (const b of bots) try { b.quit(); } catch { /* già chiuso */ }
        await sleep(2000);
        current = null;
        if (!closing) say('Finito, aspetto un ordine.');
      })();
    }
    await sleep(500);
  }
  await shutdown('server spento', 1);
}

// Per fermare prima del tempo senza rovinare il mondo: scrivere "chiudi" in dati/mestieri/ordine.txt
// (vale per tutte le palestre aperte, purché scritto dopo l'avvio)
const STOP = path.join(DATA, 'ordine.txt');
const opened = Date.now();
setInterval(() => {
  try { if (fs.statSync(STOP).mtimeMs > opened && ['chiudi', `chiudi ${process.env.GYM}`].includes(fs.readFileSync(STOP, 'utf8').trim())) shutdown('richiesto'); } catch { /* nessun ordine */ }
}, 2000).unref();

// Rallentamenti: se il server o i bot non tengono il passo i punteggi si falsano. Ideale: 20 tick al secondo, ritardo di pochi ms
const lag = monitorEventLoopDelay({ resolution: 10 });
lag.enable();
let lastTick = null;
watchers.add(l => {
  const n = Number(l.match(/\]: The time is (\d+)/)?.[1] ?? l.match(/gametime\D*(\d+)/i)?.[1] ?? NaN);
  if (!Number.isFinite(n)) return;
  if (lastTick && !kids.length) say(`${squad ? `Gruppo ${squad.map(k => k + 1).join('-')}. ` : ''}Ritmo: ${((n - lastTick.n) / (Date.now() - lastTick.t) * 1000).toFixed(1)} tick/s, ritardo bot medio ${(lag.mean / 1e6 - 10).toFixed(0)} ms, 99% ${(lag.percentile(99) / 1e6 - 10).toFixed(0)} ms, RAM libera ${Math.round(os.freemem() / 2 ** 20)} MB`);
  lastTick = { n, t: Date.now() };
  lag.reset();
});
if (!squad) setInterval(() => cmd('time query gametime'), Number(process.env.RITMO || 60) * 1000).unref();

let low = 0, limit = slots.length;
const guardRam = setInterval(() => {
  low = os.freemem() < 700 * 2 ** 20 ? low + 1 : 0;
  if (low < 4) return;
  low = 0;
  if (kids.length > 1) { const c = kids.pop(); if (c.connected) c.send({ stop: true }); say('Poca RAM: fermo un gruppo di bot'); return; }
  if (squad) return;
  if (--limit < 1) shutdown('memoria quasi finita', 2); else say(`Poca RAM: da ora uso ${limit} bot`);
}, 5000);

const GROUP = Number(process.env.GRUPPO || 3);
const crowd = slots.reduce((n, s) => n + (s.includes('guardia') ? TEAM : s.includes('compagno') ? 2 : 1), 0);
if (!squad && crowd > 6 && slots.length > GROUP) {
  // risponde ai gruppi: strategie e posti si assegnano da un punto solo, così nessuno li sovrascrive
  let ended = 0;
  await Promise.all(Array.from({ length: Math.ceil(slots.length / GROUP) }, (_, n) => new Promise(done => {
    const start = () => {
      const c = fork(fileURLToPath(import.meta.url), process.argv.slice(2), { env: { ...process.env, SCADENZA: String(deadline), SQUADRA: slots.map((_, k) => k).slice(n * GROUP, (n + 1) * GROUP).join(',') } });
      kids.push(c);
      c.on('message', m => {
        if (m.cmd) cmd(m.cmd);
        if (m.next) c.send({ re: m.ask, value: strategies.next(m.next) });
        if (m.site) c.send({ re: m.ask, value: nextSite() });
        if (m.report) { strategies.report(...m.report); if (++ended % 3 === 0) report(); }
      });
      c.on('error', () => {});
      c.on('exit', code => {
        const i = kids.indexOf(c);
        if (i >= 0) kids.splice(i, 1);
        if (code && !closing && up) { say(`Un gruppo si è interrotto (${code}), lo riavvio`); setTimeout(start, 5000); } else done();
      });
    };
    start();
  })));
} else await Promise.all(slots.map(async (roles, k) => {
  if (squad && !squad.includes(k)) return;
  let bots = [];
  await sleep(k * 2500); // scaglionati: partire tutti insieme blocca i calcoli
  for (let n = 0; !closing && up && k < limit; n++) {
    const role = roles[n % roles.length];
    if (deadline - Date.now() < LENGTH[role]) break; // solo prove intere: i punteggi restano confrontabili
    try {
      await crew(bots, k + 1, role);
      await (role === 'guardia' ? teamEpisode(bots, k) : role === 'compagno' ? companionEpisode(bots[0], k) : episode(bots[0], role, k));
      if (!squad && n % 3 === 0) report();
    } catch (e) { say(`Allievo${k + 1}: ${e.message}`); for (const b of bots) try { b.end(); } catch { /* già chiuso */ } bots = []; await sleep(5000); }
  }
  for (const b of bots) try { b.quit(); } catch { /* già chiuso */ }
}));
clearInterval(guardRam);
await shutdown(up ? 'allenamento finito' : 'server spento', up ? 0 : 1);

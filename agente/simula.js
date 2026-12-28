// Prova la guardia e il compagno su una COPIA di un mondo vero, di notte. L'originale viene solo letto.
//   node agente/simula.js x y z [minuti]      il posto da difendere, vicino a una cassa con l'attrezzatura
//   MONDO=cartella     il mondo da copiare; altrimenti l'ultimo giocato
//   SOLO=guardia oppure SOLO=compagno per provarne uno
//   Senza coordinate usa quelle scritte in locale/simula.txt (non pubblicato), se c'è
//   ONDATE=1      gruppi di mostri verso il posto della guardia ogni 45 secondi; a metà prova la guardia muore, più tardi resta senza spada
import fs from 'fs';
import { SERVER, SAVES } from './percorsi.js';
import path from 'path';
import crypto from 'crypto';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import mineflayer from 'mineflayer';
import pkg from 'mineflayer-pathfinder';

const here = path.dirname(fileURLToPath(import.meta.url));
const NOTE = path.join(here, '..', 'locale', 'simula.txt');
const numbers = t => t.split(/[\s,;]+/).filter(Boolean).map(Number);
const args = numbers(process.argv.slice(2).join(' '));
const place = args.length >= 3 ? args.slice(0, 3) : fs.existsSync(NOTE) ? numbers(fs.readFileSync(NOTE, 'utf8')).slice(0, 3) : [];
if (place.length !== 3 || ![...place, ...args].every(Number.isFinite)) {
  console.log('Uso: npm run simula -- x y z [minuti]\nx y z = il posto da difendere nel mondo copiato, vicino a una cassa con spada e armatura.');
  process.exit(1);
}
const [X, Y, Z] = place.map(Math.floor);
const HOME = SERVER;
const DIR = path.join(HOME, 'copia-mondo');
// MONDO = cartella del mondo da copiare; altrimenti l'ultimo giocato
const FROM = process.env.MONDO || fs.readdirSync(SAVES).map(n => path.join(SAVES, n)).filter(d => fs.existsSync(path.join(d, 'level.dat')))
  .sort((a, b) => fs.statSync(path.join(b, 'level.dat')).mtimeMs - fs.statSync(path.join(a, 'level.dat')).mtimeMs)[0];
const PORT = 25570, MIN = (args.length >= 3 ? args[3] : args[0]) || 10, SOLO = process.env.SOLO;
const OUT = path.join(here, 'dati', 'mestieri', 'simulazione');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const t0 = Date.now();
const say = t => console.log(`${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s ${t}`);

fs.mkdirSync(DIR, { recursive: true });
fs.mkdirSync(OUT, { recursive: true });
fs.rmSync(path.join(OUT, 'tracce.txt'), { force: true });
fs.rmSync(path.join(DIR, 'mondo'), { recursive: true, force: true }); // solo la copia della prova precedente
fs.cpSync(FROM, path.join(DIR, 'mondo'), { recursive: true, filter: f => path.basename(f) !== 'session.lock' });
fs.copyFileSync(path.join(HOME, 'eula.txt'), path.join(DIR, 'eula.txt'));
fs.writeFileSync(path.join(DIR, 'server.properties'), [`server-port=${PORT}`, 'server-ip=127.0.0.1', 'online-mode=false', 'enforce-secure-profile=false', 'level-name=mondo', 'gamemode=survival', 'difficulty=normal',
  'view-distance=8', 'simulation-distance=8', 'max-players=8', 'spawn-protection=0', 'motd=Copia di prova'].join('\n'));

// Permessi per i comandi, come "Allow Cheats": in modalità offline l'identità si ricava dal nome
const uuid = n => { const h = crypto.createHash('md5').update(`OfflinePlayer:${n}`).digest(); h[6] = (h[6] & 15) | 48; h[8] = (h[8] & 63) | 128; return h.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-'); };
fs.writeFileSync(path.join(DIR, 'ops.json'), JSON.stringify(['Guardia1', 'Compagno1', 'Giocatore'].map(name => ({ uuid: uuid(name), name, level: 4, bypassesPlayerLimit: false }))));

const java = spawn('java', ['-Xms512M', '-Xmx2048M', `-DbundlerRepoDir=${HOME}`, '-jar', path.join(HOME, 'server.jar'), 'nogui'], { cwd: DIR, stdio: ['pipe', 'pipe', 'ignore'] });
java.stdin.on('error', () => {});
const cmd = c => java.stdin.write(`${c}\n`);
const kids = [];
const stats = {};
const st = n => (stats[n] ??= { deaths: [], health: [], pos: [], still: 0 });
let rest = '', ready;
const up = new Promise(r => { ready = r; });
java.stdout.on('data', d => {
  const p = (rest + d).split('\n');
  rest = p.pop();
  for (const l of p) {
    if (/Done \(/.test(l)) ready(true);
    let m = l.match(/\]: (Guardia1|Compagno1|Giocatore) has the following entity data: (.*)/);
    if (m) {
      const s = st(m[1]);
      if (m[2].startsWith('[')) s.pos.push(m[2].match(/-?[\d.]+/g).map(Number)); else s.health.push(parseFloat(m[2]));
      continue;
    }
    m = l.match(/\]: (Guardia1|Compagno1|Giocatore) (?!joined|left|lost|has made|has the|moved )(.*)/);
    if (m && !/\[|logged in/.test(m[2])) { st(m[1]).deaths.push(m[2].trim()); say(`MORTE ${m[1]}: ${m[2].trim()}`); }
    m = l.match(/<(\w+)> (.*)/);
    if (m) say(`<${m[1]}> ${m[2].trim()}`);
  }
});
java.on('exit', c => { ready(false); if (!closing) { say(`server chiuso (${c})`); process.exit(1); } });
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  for (const k of kids) k.kill();
  cmd('stop');
  await Promise.race([new Promise(r => java.on('exit', r)), sleep(20_000)]);
  java.kill();
}
for (const s of ['SIGINT', 'SIGTERM', 'SIGBREAK']) process.on(s, () => close().then(() => process.exit()));

if (!await Promise.race([up, sleep(120_000)])) { say('il server non parte'); await close(); process.exit(1); }
say('server pronto');
for (const c of ['time set 18000', 'gamerule advance_time false', 'gamerule doDaylightCycle false', 'weather clear']) cmd(c);
const work = (role, args, name) => {
  const out = fs.openSync(path.join(OUT, `${role}.txt`), 'w');
  kids.push(spawn(process.execPath, [path.join(here, 'lavora.js'), role, ...args], { env: { ...process.env, MC_PORT: String(PORT), MC_HOST: '127.0.0.1', MC_USER: name, AGGIORNA: '5', DEBUG_RUOLI: '1' }, stdio: ['ignore', out, out] }));
};
if (SOLO !== 'compagno') work('guardia', [X, Y, Z].map(String), 'Guardia1');

// Una persona finta che gira intorno a casa e nel bosco: non muore, così si misura solo il compagno
let walker = null;
const gaps = [];
if (SOLO !== 'guardia') {
  walker = mineflayer.createBot({ host: '127.0.0.1', port: PORT, username: 'Giocatore', version: '1.21.11' });
  walker.loadPlugin(pkg.pathfinder);
  walker.on('error', e => say(`Giocatore: ${e.message}`));
  await new Promise(r => walker.once('spawn', r));
  cmd(`tp Giocatore ${X} ${Y} ${Z}`);
  cmd('effect give Giocatore resistance infinite 4 true');
  cmd('effect give Giocatore saturation infinite 0 true');
  await sleep(3000);
  const m = new pkg.Movements(walker);
  m.canDig = false;
  m.scafoldingBlocks = [];
  walker.pathfinder.setMovements(m);
  work('compagno', ['Giocatore'], 'Compagno1');
  await sleep(5000);
  for (const i of ['iron_sword', 'shield', 'iron_helmet', 'iron_chestplate', 'cooked_beef 16', 'torch 16']) cmd(`give Compagno1 ${i}`);
  (async () => {
    // giro lungo intorno al posto, nelle quattro direzioni
    for (let i = 0; !closing; i++) {
      const a = i * 2.4, r = 30 + (i % 4) * 18;
      const x = X + Math.cos(a) * r, z = Z + Math.sin(a) * r;
      await Promise.race([walker.pathfinder.goto(new pkg.goals.GoalNearXZ(x, z, 3)).catch(() => {}), sleep(35_000)]);
      walker.pathfinder.setGoal(null);
      await sleep(3000);
    }
  })();
}
if (process.env.ONDATE && SOLO !== 'compagno') {
  const MOBS = ['zombie', 'zombie', 'skeleton', 'spider', 'creeper', 'husk'];
  let wave = 0;
  const T = setInterval(() => {
    if (closing) return clearInterval(T);
    const n = 2 + Math.min(3, wave++ >> 1);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.28, x = Math.round(X + Math.cos(a) * 15), z = Math.round(Z + Math.sin(a) * 15);
      // sulla superficie, e con il posto della guardia come meta
      cmd(`execute positioned ${x} 0 ${z} positioned over motion_blocking_no_leaves run summon ${MOBS[Math.floor(Math.random() * MOBS.length)]} ~ ~ ~ {PersistenceRequired:1b,Tags:["ondata"],attributes:[{id:"follow_range",base:40}]}`);
    }
    say(`ondata ${wave}: ${n} mostri`);
  }, 45_000);
  setTimeout(() => { say('prova: la guardia muore'); cmd('kill Guardia1'); }, MIN * 30_000);
  setTimeout(() => { say('prova: la guardia perde le spade'); cmd('clear Guardia1 iron_sword'); }, MIN * 42_000);
}
const poll = setInterval(() => {
  for (const n of ['Guardia1', 'Compagno1']) { cmd(`data get entity ${n} Health`); cmd(`data get entity ${n} Pos`); }
  if (walker?.entity) {
    // dal punto di vista del giocatore, nello stesso istante; se non lo vede vale l'ultima posizione nota
    const live = walker.players.Compagno1?.entity?.position;
    const c = live ? [live.x, live.y, live.z] : st('Compagno1').pos.at(-1), p = walker.entity.position;
    if (c) gaps.push(Math.hypot(c[0] - p.x, c[1] - p.y, c[2] - p.z));
    if (c) fs.appendFileSync(path.join(OUT, 'tracce.txt'), `${((Date.now() - t0) / 1000).toFixed(0)} giocatore ${p.floored()} ${walker.pathfinder.isMoving() ? 'cammina' : 'fermo'} | compagno ${c.map(v => v.toFixed(0)).join(' ')} | ${gaps.at(-1).toFixed(0)}\n`);
  }
}, 2000);
await sleep(MIN * 60_000);
clearInterval(poll);
for (const [n, s] of Object.entries(stats)) {
  if (n === 'Giocatore') continue;
  let hurt = 0;
  s.health.forEach((h, i) => { if (i && h < s.health[i - 1]) hurt += s.health[i - 1] - h; });
  let still = 0, most = 0;
  s.pos.forEach((p, i) => { still = i && Math.hypot(...p.map((v, k) => v - s.pos[i - 1][k])) < 0.3 ? still + 2 : 0; most = Math.max(most, still); });
  say(`RISULTATO ${n}: morti ${s.deaths.length} [${s.deaths.join(' | ')}], danni subiti ${hurt.toFixed(0)}, salute media ${(s.health.reduce((a, b) => a + b, 0) / (s.health.length || 1)).toFixed(1)}, fermo al massimo ${most}s`);
}
if (gaps.length) { const g = [...gaps].sort((a, b) => a - b); say(`RISULTATO distanza dal giocatore: mediana ${g[g.length >> 1].toFixed(1)}, 90% entro ${g[Math.floor(g.length * 0.9)].toFixed(1)}, massima ${g.at(-1).toFixed(1)}`); }
await close();
process.exit();

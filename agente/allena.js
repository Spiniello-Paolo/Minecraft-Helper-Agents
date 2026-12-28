// Allenamento a generazioni: npm run allena -- [bot] [minuti totali] [minuti per generazione]
// Ogni generazione riparte da zero in un bosco diverso; resta solo ciò che si è imparato (libreria e lezioni).
// Usa un mondo e una porta suoi: il mondo "mondo-bot" non viene toccato. Alla fine si spegne da solo.
import { spawn } from 'child_process';
import fs from 'fs';
import net from 'net';
import os from 'os';
import { SERVER } from './percorsi.js';
import path from 'path';
import { fileURLToPath } from 'url';
import { GOALS } from './libreria.js';

const [bots = 2, totalMinutes = 150, genMinutes = 25] = process.argv.slice(2).map(Number);
const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.TRAIN_PORT || 25566);
const HOME = SERVER;
const DATA = process.env.TRAIN_DATA || path.join(here, 'dati', 'allenamento');
const LIBRARY = process.env.LIBRARY_FILE || path.join(here, 'dati', 'libreria.json');
const WORLD = path.join(HOME, 'allenamento');
const RESULTS = path.join(DATA, 'risultati.jsonl');
const names = Array.from({ length: Math.min(3, Math.max(1, bots)) }, (_, i) => `Allievo${i + 1}`);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const say = t => console.log(`${new Date().toLocaleTimeString('it-IT')} ${t}`);
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const lines = f => { try { return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };

fs.mkdirSync(DATA, { recursive: true });
fs.mkdirSync(WORLD, { recursive: true });

const busy = await new Promise(r => { const s = net.connect(PORT, '127.0.0.1', () => { s.destroy(); r(true); }).on('error', () => r(false)); });
if (busy) { say(`Porta ${PORT} già in uso: allenamento già acceso?`); process.exit(1); }
if (!/eula=true/.test(fs.readFileSync(path.join(HOME, 'eula.txt'), 'utf8'))) { say(`EULA non accettata in ${HOME}.`); process.exit(1); }
fs.copyFileSync(path.join(HOME, 'eula.txt'), path.join(WORLD, 'eula.txt'));
fs.writeFileSync(path.join(WORLD, 'server.properties'), [
  `server-port=${PORT}`, 'server-ip=127.0.0.1', 'online-mode=false', 'level-name=mondo', 'level-seed=20261225', 'gamemode=survival',
  'difficulty=easy', 'view-distance=6', 'simulation-distance=5', 'max-players=6', 'spawn-protection=0', 'motd=Allenamento bot'
].join('\n'));

// --- Server ---
const java = spawn('java', ['-Xms512M', '-Xmx1536M', `-DbundlerRepoDir=${HOME}`, '-jar', path.join(HOME, 'server.jar'), 'nogui'], { cwd: WORLD, stdio: ['pipe', 'pipe', 'pipe'] });
let serverUp = true;
const watchers = new Set();
let rest = '';
java.stdout.on('data', d => {
  const parts = (rest + d).split('\n');
  rest = parts.pop();
  for (const l of parts) for (const w of watchers) w(l);
});
java.stderr.on('data', d => fs.appendFileSync(path.join(DATA, 'server-errori.txt'), d));
java.stdin.on('error', () => {});
java.on('error', e => { say(`Java non parte: ${e.message}`); process.exit(1); });
java.on('exit', c => { serverUp = false; if (!closing) say(`Il server si è chiuso (${c}).`); });
const cmd = c => java.stdin.write(`${c}\n`);
const waitLine = (re, ms) => new Promise(resolve => {
  const end = v => { watchers.delete(w); clearTimeout(t); resolve(v); };
  const w = l => { const m = l.match(re); if (m) end(m); };
  const t = setTimeout(() => end(null), ms);
  watchers.add(w);
});

let closing = false;
let running = [];
async function shutdown(why, code = 0) {
  if (closing) return;
  closing = true;
  say(`Chiudo: ${why}`);
  running.forEach(b => b.proc.kill());
  report();
  if (serverUp) {
    cmd('stop'); // salva il mondo
    for (let i = 0; i < 60 && serverUp; i++) await sleep(500);
    if (serverUp) java.kill();
  }
  process.exit(code);
}
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(s, () => shutdown('richiesta di arresto'));

function report() {
  const all = lines(RESULTS);
  const gens = [...new Set(all.map(r => r.gen))];
  const cell = (rs, id) => {
    const t = rs.map(r => r.goals[id]).filter(x => x !== undefined);
    return t.length ? `${t.length}/${rs.length} (${(t.reduce((a, b) => a + b, 0) / t.length / 60).toFixed(1)}m)` : `0/${rs.length}`;
  };
  const lib = readJson(LIBRARY, {});
  const text = [
    '# Allenamento', '', 'Quanti bot raggiungono ogni obiettivo e in quanti minuti in media.', '',
    `| Gen | ${GOALS.map(g => g.id).join(' | ')} | morti | da libreria |`, `|${'---|'.repeat(GOALS.length + 3)}`,
    ...gens.map(g => {
      const rs = all.filter(r => r.gen === g);
      return `| ${g} | ${GOALS.map(x => cell(rs, x.id)).join(' | ')} | ${rs.reduce((s, r) => s + r.deaths, 0)} | ${rs.reduce((s, r) => s + r.replayWins, 0)}/${rs.reduce((s, r) => s + r.replays, 0)} |`;
    }), '', '## Libreria',
    ...Object.entries(lib).flatMap(([, vs]) => vs.map(v => `- ${v.discarded ? '~~' : ''}${v.id}${v.discarded ? '~~ scartata' : ''}: ${v.wins}/${v.tries}, ${v.seconds}s: ${v.steps.map(s => `${s.name} ${s.args.count || ''} ${s.args.block || s.args.item || s.args.mob || `y=${s.args.y}`}`).join(' → ')}`))
  ].join('\n');
  fs.writeFileSync(path.join(DATA, 'report.md'), text);
  return text;
}

if (!await waitLine(/Done \(/, 180_000)) await shutdown('il server non è partito', 1);
say(`Server pronto sulla porta ${PORT}. ${names.length} bot, ${totalMinutes} minuti, ${genMinutes} per generazione.`);

const deadline = Date.now() + totalMinutes * 60_000;
let limit = names.length;
let low = 0;
let gen = lines(RESULTS).reduce((m, r) => Math.max(m, r.gen), 0);

while (serverUp && !closing && deadline - Date.now() > genMinutes * 60_000 * 0.6) {
  gen++;
  // bosco sempre nuovo, uguale a parità di generazione
  const [gx, gz] = [(gen % 5) * 700 - 1400, Math.floor(gen / 5) * 700];
  const found = waitLine(/nearest \S+.* is at \[(-?\d+), .*?, (-?\d+)\]/, 60_000);
  cmd(`execute positioned ${gx} 70 ${gz} run locate biome minecraft:forest`);
  const spot = await found;
  const [x, z] = spot ? [Number(spot[1]), Number(spot[2])] : [gx, gz];
  say(`Generazione ${gen} vicino a ${x}, ${z}${spot ? '' : ' (nessun bosco trovato)'}`);

  running = [];
  for (const name of names.slice(0, limit)) {
    const dir = path.join(DATA, `g${String(gen).padStart(3, '0')}`, name);
    fs.mkdirSync(dir, { recursive: true });
    const out = fs.openSync(path.join(dir, 'schermo.txt'), 'a');
    const joined = waitLine(new RegExp(`${name} joined the game`), 60_000);
    const proc = spawn(process.execPath, [path.join(here, 'index.js')], {
      stdio: ['ignore', out, out],
      env: { ...process.env, MC_HOST: '127.0.0.1', MC_PORT: String(PORT), MC_USER: name, DATA_DIR: dir, WAIT_START: '1', MAX_MINUTES: '0', MAX_STEPS: '0',
        LIBRARY_FILE: LIBRARY, LESSONS_FILE: path.join(DATA, 'lezioni.json'), AUTHOR: `g${gen} ${name}` }
    });
    fs.closeSync(out);
    running.push({ name, dir, proc });
    if (!await joined) say(`${name} non è entrato`);
  }
  // vita nuova per tutti: niente oggetti, salute piena, giorno
  cmd('time set day');
  cmd('weather clear');
  for (const { name } of running) {
    cmd(`clear ${name}`);
    cmd(`effect give ${name} minecraft:instant_health 1 5`);
    cmd(`effect give ${name} minecraft:saturation 1 20`);
  }
  for (const { name } of running) cmd(`spreadplayers ${x} ${z} 1 40 false ${name}`); // un nome per volta
  await sleep(4000);
  for (const { name } of running) cmd(`execute at ${name} run spawnpoint ${name} ~ ~ ~`);
  await sleep(1000);
  cmd('say INIZIO-PARTITA');

  const end = Math.min(deadline, Date.now() + genMinutes * 60_000);
  while (Date.now() < end && serverUp && !closing && running.some(b => b.proc.exitCode === null)) {
    await sleep(5000);
    // meglio perdere un bot che bloccare il PC
    low = os.freemem() < 800 * 2 ** 20 ? low + 1 : 0;
    if (low >= 4) {
      low = 0;
      const alive = running.filter(b => b.proc.exitCode === null && !b.proc.killed);
      if (alive.length <= 1) { await shutdown('memoria quasi finita', 2); break; }
      limit = alive.length - 1;
      alive.at(-1).proc.kill();
      say(`Poca RAM: tolgo ${alive.at(-1).name}, continuo con ${limit}`);
    }
  }
  if (closing) break;
  for (const b of running) b.proc.kill();
  for (const { name, dir } of running) {
    const log = lines(path.join(dir, 'diario.jsonl'));
    const goals = {};
    for (const e of log) if (e.event === 'goal') goals[e.goal] ??= e.at;
    const ends = log.filter(e => e.event === 'replay_end');
    const r = { gen, name, goals, deaths: log.filter(e => e.event === 'death').length, actions: log.filter(e => e.call).length,
      failed: log.filter(e => e.call && !e.ok).length, replays: ends.length, replayWins: ends.filter(e => e.ok).length, learned: log.filter(e => e.event === 'learned').length };
    fs.appendFileSync(RESULTS, JSON.stringify(r) + '\n');
    say(`${name}: ${Object.entries(goals).map(([k, v]) => `${k} ${(v / 60).toFixed(1)}m`).join(', ') || 'nessun obiettivo'} | ${r.deaths} morti, ${r.actions} azioni (${r.failed} fallite), libreria ${r.replayWins}/${r.replays}, ${r.learned} nuove`);
  }
  report();
  await sleep(4000);
}
await shutdown(serverUp ? 'allenamento finito' : 'server spento');

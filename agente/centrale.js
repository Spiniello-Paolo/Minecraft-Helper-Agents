// Centrale dei bot nel mondo vero: legge la chat dal registro del gioco (quindi va avviata sul PC che ospita il mondo) e fa entrare
// il bot chiamato, anche se nel mondo non ce n'è nessuno. Chiudendo la finestra escono tutti: prima scrivere "tutti esci".
//   npm run bot      in chat: "contadino x y z", "contadino qui", "contadino torna" (all'ultimo posto), "compagno segui"
import fs from 'fs';
import os from 'os';
import path from 'path';
import { MINECRAFT, SAVES } from './percorsi.js';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { GENES } from './strategie.js';
import { readOrder } from './ordini.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(here, 'dati', 'mestieri');
const PROFILES = path.join(os.homedir(), '.lunarclient', 'profiles');
const age = f => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };
const list = d => { try { return fs.readdirSync(d).map(n => path.join(d, n)); } catch { return []; } };
const newest = files => files.filter(age).sort((a, b) => age(b) - age(a))[0];
const gameLog = () => process.env.MC_LOG || newest([...list(PROFILES).map(p => path.join(p, 'logs', 'latest.log')), path.join(MINECRAFT, 'logs', 'latest.log')]);
const json = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
// La porta del mondo aperto da Lunar può cambiare a ogni apertura
const port = () => process.env.MC_PORT || json(newest(list(SAVES).map(w => path.join(w, 'lunar_hosted_world_data.json'))))?.worldSettings?.port || 25565;
const nameOf = r => r[0].toUpperCase() + r.slice(1);
const running = new Map();

function start(role, args, id = role, fresh = false) {
  const out = fs.openSync(path.join(DATA, `${id}-vero.txt`), 'w');
  const p = spawn(process.execPath, [path.join(here, 'lavora.js'), role, ...args], { env: { ...process.env, MC_PORT: String(port()), ...(id === role ? {} : { MC_USER: nameOf(id), POSTO: '1' }), ...(fresh ? { NUOVO: '1' } : {}) }, stdio: ['ignore', out, out] });
  fs.closeSync(out);
  running.set(id, p);
  p.on('error', e => { running.delete(id); console.log(e.message); });
  p.on('exit', () => { running.delete(id); console.log(`${nameOf(id)} è uscito.`); });
  console.log(`Faccio entrare ${nameOf(id)}: ${args.join(' ')}`);
}

function hear(from, text) {
  const words = readOrder(text);
  const plain = w => (w || '').toLowerCase().replace(/[^a-z]/g, '');
  // "minatore2" è un secondo minatore, con il suo posto
  const id = words.shift(), role = id.replace(/[1-9]$/, '');
  if (!GENES[role] || running.has(id) || GENES[from.toLowerCase().replace(/\d$/, '')]) return; // se c'è già, l'ordine lo sente lui
  const order = plain(words[0]);
  const n = words.map(w => Number(w.replace(/[,;]$/, '')));
  const known = json(path.join(DATA, 'posti.json')) || {}, last = known[id];
  if (words.length >= 3 && words.length <= (role === 'guardia' ? 4 : 3) && words.every(w => /\d/.test(w)) && n.every(Number.isFinite)) start(role, n.map(String), id, true);
  else if (role === 'minatore' && order === 'scava' && (words.length === 4 || plain(words[1]) === 'qui')) {
    if (last || known[role]) start(role, plain(words[1]) === 'qui' ? ['scava', 'qui', from] : words, id); else console.log(`${nameOf(id)} non ha una base: servono prima le coordinate.`);
  }
  else if (role === 'magazziniere' && order === 'giro') start(role, ['giro', from, ...words.slice(1)], id);
  else if (role === 'compagno' && order === 'segui') start(role, [/^\w{3,16}$/.test(words[1] || '') ? words[1] : from], id);
  else if (order === 'qui' || order === 'vieni') start(role, ['qui', from], id);
  else if (!words.length || /^(torna|lavora|entra|riprendi|continua|riparti)$/.test(order)) { if (last) start(role, last.map(String), id); else console.log(`${nameOf(id)} non ha ancora un posto: servono le coordinate.`); }
}

let file = null, at = 0, rest = '';
setInterval(() => {
  const now = gameLog();
  if (!now) return;
  const size = fs.statSync(now).size;
  if (now !== file) { file = now; at = size; rest = ''; console.log(`Ascolto la chat del gioco. Mondo sulla porta ${port()}.`); return; }
  if (size < at) at = 0; // gioco riavviato
  if (size === at) return;
  const fd = fs.openSync(file, 'r');
  const buffer = Buffer.alloc(size - at);
  fs.readSync(fd, buffer, 0, buffer.length, at);
  fs.closeSync(fd);
  at = size;
  const lines = (rest + buffer.toString('utf8')).split(/\r?\n/);
  rest = lines.pop();
  for (const l of lines) {
    const m = l.match(/\[Server thread\/INFO\]: (?:\[Not Secure\] )?<(\w{3,16})> (.+)$/);
    if (m) hear(m[1], m[2]);
  }
}, 500);

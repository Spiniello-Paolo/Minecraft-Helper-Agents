// Allenamento lungo: npm run notte -- [minuti]
// Palestre separate: contadini (campo, porta 25566), guardie e compagni (bosco, porta 25568, giorno e notte veri) e, solo se richiesti
// con MINATORI=12, i minatori (miniera, porta 25567). Per fermarle: "chiudi" (o "chiudi campo", "chiudi bosco", "chiudi miniera") in dati/mestieri/ordine.txt
// CASA=1: le guardie si allenano attorno alla casa vera (il posto dell'ultima "guardia"), in una copia del mondo senza torce; il gioco deve essere chiuso
import { spawn, spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA = process.env.TRAIN_DATA || path.join(here, 'dati', 'mestieri');
const minutes = Number(process.argv[2]) || 170;
const end = Date.now() + minutes * 60_000;
const many = (role, n) => Array(n).fill(role);
const TEAM = Number(process.env.SQUADRA_GUARDIE || 3); // guardie per casa: ogni posto "guardia" è una squadra
const guardPost = () => { try { return JSON.parse(fs.readFileSync(path.join(DATA, 'posti.json'), 'utf8')).guardia?.join(','); } catch { return null; } };
const CASA = process.env.CASA === '1' ? guardPost() : process.env.CASA;
if (process.env.CASA && !CASA) { console.log('Non so dove sta la casa: manda prima una guardia al suo posto, oppure CASA=x,y,z,metà.'); process.exit(1); }
const gyms = [
  { name: 'miniera', slots: many('minatore', Number(process.env.MINATORI || 0)), port: 25567, world: 'allenamento-miniera', quick: process.env.QUICK_MINIERA },
  { name: 'campo', slots: many('contadino', Number(process.env.CONTADINI || 4)), port: 25566, world: 'allenamento', group: 2 },
  { name: 'bosco', slots: [...many('guardia', CASA ? 0 : Math.ceil(Number(process.env.GUARDIE || 6) / TEAM)), ...many('compagno', Number(process.env.COMPAGNI || 3))], port: 25568, world: 'allenamento-bosco', group: 2 },
  { name: 'casa', slots: many('guardia', CASA ? Number(process.env.CASE || 4) : 0), port: 25569, world: 'allenamento-casa', group: 2, env: { CASA, SQUADRA_GUARDIE: '2', ARCO: '0', ONDA: process.env.ONDA || '1' } }
].filter(g => g.slots.length && (!process.env.SOLO || process.env.SOLO.split(',').includes(g.name))); // SOLO=campo avvia un solo server
fs.mkdirSync(DATA, { recursive: true });

const results = await Promise.all(gyms.map(async (g, k) => {
  await new Promise(r => setTimeout(r, k * 20_000)); // uno alla volta: all'avvio usano gli stessi file
  for (let i = 1; ; i++) {
    const left = (end - Date.now()) / 60_000;
    if (left < 9 && i > 1) return 1;
    const out = fs.openSync(path.join(DATA, `schermo-${g.name}.txt`), i === 1 ? 'w' : 'a');
    const code = await new Promise(done => {
      const p = spawn(process.execPath, [path.join(here, 'palestra.js'), String(left), g.slots.join(',')], {
        stdio: ['ignore', out, out],
        env: { ...process.env, CASA: '', ...g.env, GYM: g.name, TRAIN_PORT: String(g.port), TRAIN_WORLD: g.world, ...(g.group ? { GRUPPO: String(g.group) } : {}), ...(g.quick ? { QUICK: g.quick } : {}) }
      });
      // Una palestra scrive almeno una riga al minuto: se tace a lungo si è bloccata, la chiude (con il suo server) e riparte
      const born = Date.now();
      const watch = setInterval(() => {
        const quiet = Date.now() - Math.max(born + 4 * 60_000, fs.statSync(path.join(DATA, `schermo-${g.name}.txt`)).mtimeMs);
        if (quiet < 4 * 60_000) return;
        console.log(`${new Date().toLocaleTimeString('it-IT')} ${g.name}: ferma da ${Math.round(quiet / 60_000)} minuti, la riavvio`);
        if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F']); else p.kill('SIGKILL');
      }, 30_000);
      p.on('exit', code => { clearInterval(watch); done(code ?? 1); });
    });
    fs.closeSync(out);
    console.log(`${new Date().toLocaleTimeString('it-IT')} ${g.name}: finita (${code})`);
    if (code === 0 || i >= 5) return code; // riparte solo dopo un errore
    await new Promise(r => setTimeout(r, 30_000));
  }
}));
process.exit(results.some(c => c) ? 1 : 0);

// Allenamento lungo: npm run notte -- [minuti]
// Palestre separate: contadini (campo, porta 25566), guardie e compagni (bosco, porta 25568, giorno e notte veri) e, solo se richiesti
// con MINATORI=12, i minatori (miniera, porta 25567). Per fermarle: "chiudi" (o "chiudi campo", "chiudi bosco", "chiudi miniera") in dati/mestieri/ordine.txt
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA = process.env.TRAIN_DATA || path.join(here, 'dati', 'mestieri');
const minutes = Number(process.argv[2]) || 170;
const end = Date.now() + minutes * 60_000;
const many = (role, n) => Array(n).fill(role);
const TEAM = Number(process.env.SQUADRA_GUARDIE || 3); // guardie per casa: ogni posto "guardia" è una squadra
const gyms = [
  { name: 'miniera', slots: many('minatore', Number(process.env.MINATORI || 0)), port: 25567, world: 'allenamento-miniera', quick: process.env.QUICK_MINIERA },
  { name: 'campo', slots: many('contadino', Number(process.env.CONTADINI || 4)), port: 25566, world: 'allenamento', group: 2 },
  { name: 'bosco', slots: [...many('guardia', Math.ceil(Number(process.env.GUARDIE || 6) / TEAM)), ...many('compagno', Number(process.env.COMPAGNI || 3))], port: 25568, world: 'allenamento-bosco', group: 2 }
].filter(g => g.slots.length && (!process.env.SOLO || process.env.SOLO === g.name)); // SOLO=campo avvia un solo server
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
        env: { ...process.env, GYM: g.name, TRAIN_PORT: String(g.port), TRAIN_WORLD: g.world, ...(g.group ? { GRUPPO: String(g.group) } : {}), ...(g.quick ? { QUICK: g.quick } : {}) }
      });
      p.on('exit', done);
    });
    fs.closeSync(out);
    console.log(`${new Date().toLocaleTimeString('it-IT')} ${g.name}: finita (${code})`);
    if (code === 0 || i >= 5) return code; // riparte solo dopo un errore
    await new Promise(r => setTimeout(r, 30_000));
  }
}));
process.exit(results.some(c => c) ? 1 : 0);

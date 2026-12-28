// Avvia più bot insieme: npm run squadra -- 3
// Usano lo stesso Qwen (una richiesta alla volta) e condividono le lezioni.
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const base = path.join(here, 'dati', 'squadra');
const count = Math.min(6, Math.max(1, Number(process.argv[2]) || 3));
const bots = [];

for (let i = 1; i <= count; i++) {
  const name = `Agente${i}`;
  const dir = path.join(base, name);
  fs.mkdirSync(dir, { recursive: true });
  const out = fs.openSync(path.join(dir, 'schermo.txt'), 'a');
  const bot = spawn(process.execPath, [path.join(here, 'index.js')], {
    env: { ...process.env, MC_USER: name, DATA_DIR: dir, LESSONS_FILE: path.join(base, 'lezioni.json') },
    stdio: ['ignore', out, out]
  });
  bot.on('exit', code => console.log(`${name} terminato (${code})`));
  bots.push(bot);
}
console.log(`${count} bot avviati. Diari in ${base}. Ctrl+C per fermarli.`);

// Riassunto ogni minuto
const summary = setInterval(() => {
  for (let i = 1; i <= count; i++) {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(base, `Agente${i}`, 'memoria.json'), 'utf8'));
      console.log(`${new Date().toLocaleTimeString()} Agente${i}: ${m.steps} azioni, ${m.deaths} morti, ultimo traguardo: ${m.milestones.at(-1) || 'nessuno'}`);
    } catch { /* non ha ancora salvato */ }
  }
  if (bots.every(b => b.exitCode !== null)) clearInterval(summary);
}, 60_000);
process.on('SIGINT', () => { bots.forEach(b => b.kill()); process.exit(0); });

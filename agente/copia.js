// Copie dei mondi veri per prove e allenamenti: l'originale viene solo letto
import fs from 'fs';
import path from 'path';
import { SAVES } from './percorsi.js';

// Il mondo giocato per ultimo
export const lastWorld = (saves = SAVES) => fs.readdirSync(saves).map(n => path.join(saves, n)).filter(d => fs.existsSync(path.join(d, 'level.dat')))
  .sort((a, b) => fs.statSync(path.join(b, 'level.dat')).mtimeMs - fs.statSync(path.join(a, 'level.dat')).mtimeMs)[0];
// Con il gioco aperto il file del blocco non si legge, e la copia verrebbe a metà
export const isOpen = world => { try { fs.readFileSync(path.join(world, 'session.lock')); return false; } catch (e) { return e.code !== 'ENOENT'; } };
// to viene rifatta da capo: deve essere una cartella di sole copie
export function copyWorld(from, to) {
  if (path.resolve(to).startsWith(path.resolve(SAVES) + path.sep)) throw new Error('la copia non può stare tra i mondi veri');
  fs.rmSync(to, { recursive: true, force: true });
  fs.cpSync(from, to, { recursive: true, filter: f => path.basename(f) !== 'session.lock' });
}

// Le repliche dei dintorni di una casa, per allenare più squadre insieme: attorno a [x, y, z], span blocchi per lato
export const SPAN = 36, DOWN = 20, UPON = 30;
export const boxAt = ([x, y, z]) => ({ from: [x - SPAN, Math.max(-64, y - DOWN), z - SPAN], to: [x + SPAN, Math.min(319, y + UPON), z + SPAN] });
export const replica = ([x, y, z], k) => [x + 3000 + k * 320, y, z];
export const volume = b => b.from.reduce((v, a, i) => v * (b.to[i] - a + 1), 1);

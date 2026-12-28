// I mestieri nel mondo vero. Un bot non parte mai da solo: aspetta che gli si dica dove.
// In chat, per contadino, guardia, minatore e compagno:
//   "contadino x y z"  compare lì, ci fissa la rinascita e lavora con la cassa lì vicino; se muore riparte da lì
//   "contadino qui"    come sopra, dove si trova chi scrive     "contadino stop / lavora / esci" (o "tutti ..."); chi esce posa prima tutto nella sua cassa
//   "guardia x y z [metà larghezza della casa]"   "guardia attacca Nome"   "guardia pace Nome"
//   "minatore torna"   "compagno segui [Nome]"
// Se quel bot non è ancora nel mondo, lo fa entrare la centrale (npm run bot, oppure doppio clic su avvia-bot.bat).
// Da terminale: npm run contadino -- x y z   (la porta del mondo: MC_PORT=52680)
// Comparire e fissare la rinascita richiede i comandi per gli ospiti ("Allow Cheats"); senza, ci va a piedi.
import { isHostile } from './percezione.js';
import { fresh, report } from './resoconto.js';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import mineflayer from 'mineflayer';
import pkg from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { config } from './config.js';
import { createWorker, KIT } from './ruoli.js';
import { createStrategies, GENES } from './strategie.js';

const [role, ...rest] = process.argv.slice(2);
if (!GENES[role]) { console.log('Mestieri: minatore, contadino, guardia, compagno, magazziniere'); process.exit(1); }
const here = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(here, 'dati', 'mestieri');
const nameOf = r => r[0].toUpperCase() + r.slice(1);
// Più guardie: avviarle con nomi diversi che iniziano per Guardia (MC_USER=Guardia2); si riconoscono da sole
const name = process.env.MC_USER || nameOf(role);
// "120 70 45" o "120, 70, 45"; la guardia accetta un quarto numero
const coords = (words, r = role) => {
  const n = words.map(w => Number(w.replace(/[,;]$/, '')));
  return n.length >= 3 && n.length <= (r === 'guardia' ? 4 : 3) && words.every(w => /\d/.test(w)) && n.every(Number.isFinite) ? n : null;
};
const start = coords(rest);
let target = start ? new Vec3(...start.slice(0, 3).map(Math.floor)) : null;
let house = start?.[3] || 4;
let caller = rest[0] === 'qui' ? rest[1] : null; // giocatore da raggiungere
let leader = role === 'compagno' && !start && !caller ? rest[0] || process.env.MC_PLAYER || null : null;
const strategies = createStrategies(path.join(DATA, 'strategie.json'));
const genes = strategies.best(role);
if (role === 'contadino') genes.riserva = 32; // semi da tenere addosso: gli altri vanno nel composter
if (role === 'contadino') genes.minimoMaturi = 1; // chi gioca vuole vedere raccolta ogni pianta matura; in allenamento conveniva aspettarne diverse
const fight = strategies.best('guardia');
KIT.minatore.splice(0, 1, ['stone_pickaxe', 3], [/^(iron|diamond|netherite)_pickaxe$/, 2], [/_pickaxe$/, 2], ['stick', 16], ['crafting_table', 1]); // pietra per la roccia, quelli migliori per i minerali che li richiedono
const enemies = new Set();
let working = !!(target || leader || caller);
let jump = !!(target || caller); // deve comparire a target: dopo un ordine o dopo una morte
let home = null;
let worker = null;
let leaving = false; // deve posare tutto e uscire
let cheats = false; // i comandi hanno funzionato

// Diario delle miniere: una per zona (basi entro 12 blocchi sono la stessa miniera)
const MINES = path.join(DATA, 'miniere.json');
const mines = () => { try { return JSON.parse(fs.readFileSync(MINES, 'utf8')); } catch { return []; } };
const sameMine = p => m => Math.hypot(m.base[0] - p.x, m.base[1] - p.y, m.base[2] - p.z) <= 12;
const journal = {
  get: p => mines().find(sameMine(p)),
  set: (p, data) => {
    const all = mines(), old = all.find(sameMine(p));
    if (old) Object.assign(old, data); else all.push({ base: [p.x, p.y, p.z], ...data });
    fs.writeFileSync(MINES, JSON.stringify(all));
  }
};

// Magazzino: quale categoria sta in quale cassa, così resta la stessa anche dopo un riavvio
const SHELF = path.join(DATA, 'magazzino.json');
const ledger = {
  get: () => { try { return JSON.parse(fs.readFileSync(SHELF, 'utf8')); } catch { return {}; } },
  set: (_, data) => { const t = JSON.stringify(data); if (t !== ledger.last) { ledger.last = t; fs.writeFileSync(SHELF, t); } }
};

// Aggiornamento in chat ogni 15 minuti (AGGIORNA=minuti per cambiarlo); i conteggi restano anche se si ricollega
const EVERY = (Number(process.env.AGGIORNA) || 15) * 60_000;
let tally = fresh();
let grave = null, graveAt = 0, lastDeath = ''; // l'ultima morte: dove, quando e di cosa

function connect() {
  const bot = mineflayer.createBot({ host: config.host, port: config.port, username: name, version: config.version });
  bot.loadPlugin(pkg.pathfinder);
  let alive = true;
  const say = t => {
    console.log(t);
    const meal = String(t).match(/^Ho fatto (\d+) farina d'ossa/); // non in chat: finisce nell'aggiornamento
    if (meal) { tally.meal = (tally.meal || 0) + Number(meal[1]); return; } bot.chat(String(t).slice(0, 200)); };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  bot.on('error', e => console.log('Errore:', e.message || e.code));
  bot.on('kicked', r => console.log('Cacciato:', typeof r === 'string' ? r : JSON.stringify(r)));
  const update = () => {
    const tool = { minatore: /_pickaxe$/, guardia: /_sword$/ }[role];
    say(report(role, tally, { pos: bot.entity.position.floored(), tool: !tool || bot.inventory.items().some(i => tool.test(i.name)) }));
    tally = fresh();
  };
  const clock = setInterval(() => {
    if (!alive || !working || leaving || !bot.entity) { if (!working) tally = fresh(); return; }
    if (Date.now() - tally.since >= EVERY) update();
  }, 5000);
  bot.once('end', () => clearInterval(clock));
  bot.once('spawn', () => {
    const { dig, clickWindow } = bot;
    bot.dig = async (...a) => { const out = await dig.apply(bot, a); tally.dug++; return out; };
    bot.clickWindow = async (slot, button, mode) => { const out = await clickWindow.call(bot, slot, button, mode); if (mode === 1) tally.moved += 0.5; return out; }; // un clic per prendere, uno per posare
  });
  bot.on('playerCollect', (who, what) => {
    if (who.username !== bot.username) return;
    const i = what.getDroppedItem?.();
    if (i) tally.got[i.name] = (tally.got[i.name] || 0) + i.count;
  });
  bot.on('entityDead', e => { if (bot.entity && isHostile(e) && e.position.distanceTo(bot.entity.position) < 8) tally.kills++; });
  bot.on('death', () => {
    tally.deaths++;
    grave = bot.entity?.position.clone();
    graveAt = Date.now();
    setTimeout(() => { const how = lastDeath || 'causa sconosciuta'; (tally.causes ??= []).push(how); console.log(`${new Date().toTimeString().slice(0, 8)} morte: ${how} a ${grave?.floored()}`); lastDeath = ''; }, 500);
  });
  bot.on('message', m => { const t = String(m); if (t.startsWith(`${bot.username} `) && !/joined|left the game|advancement|entity data/.test(t)) lastDeath = t.slice(bot.username.length + 1); });
  bot.on('death', () => { if (target) jump = true; worker?.stop('sono morto'); });
  bot.once('end', () => { alive = false; worker?.stop('disconnesso'); console.log('Disconnesso, riprovo tra 10 secondi.'); setTimeout(connect, 10_000); });
  const send = (p, size) => { target = p; caller = null; house = size || 4; leader = null; home = null; jump = true; working = true; worker?.stop('arrivo'); };
  bot.on('chat', (from, text) => {
    if (from === bot.username) return;
    let words = text.trim().split(/\s+/);
    const plain = w => w.toLowerCase().replace(/[^a-z]/g, '');
    if (words.length === 2 && GENES[plain(words[1])] && !GENES[plain(words[0])]) words.reverse(); // "stop contadino"
    if (words.length === 2 && plain(words[1]) === 'tutti') words.reverse(); // "update tutti"
    let who = plain(words.shift());
    const order = words[0]?.toLowerCase();
    if (who === 'tutti' && words.length === 1 && /^(stop|lavora|esci|update)$/.test(order)) who = role;
    if (who !== role) return; // i bot che non ci sono li fa entrare la centrale
    console.log(`<${from}> ${text}`);
    const spot = coords(words);
    if (spot) send(new Vec3(...spot.slice(0, 3).map(Math.floor)), spot[3]);
    else if (order === 'qui') {
      const him = bot.players[from]?.entity?.position;
      send(him ? him.floored() : null);
      if (!him) caller = from;
    }
    else if (role === 'compagno' && order === 'segui') { leader = words[1] || from; working = true; worker?.stop(`seguo ${leader}`); }
    else if (order === 'stop') { working = false; worker?.stop('va bene, mi fermo'); }
    else if (order === 'esci') {
      if (leaving) return exit(); // ripetuto: esce subito, con quello che ha addosso
      leaving = true;
      working = false;
      say('Poso tutto nella cassa ed esco.');
      if (role === 'minatore' && !cheats && worker) worker.recall(); else worker?.stop('esco');
    }
    else if (order === 'update') update();
    else if (order === 'elenco' && role === 'magazziniere') {
      const by = {};
      for (const [k, cats] of worker?.shelves() || []) for (const c of cats) (by[c] ??= []).push(k.replace(/,/g, ' '));
      const lines = Object.entries(by).map(([c, l]) => `${c}: ${l.join(' / ')}`);
      if (!lines.length) say('Non ho ancora guardato le casse.');
      lines.forEach((l, i) => setTimeout(() => alive && say(l), i * 700));
    }
    else if (order === 'torna' && role === 'minatore') { worker?.recall(); say('Finisco questo blocco e torno.'); }
    else if (order === 'controlla' && home) { jump = working = true; worker?.stop('ricontrollo le casse'); }
    else if (!order || /^(lavora|torna|riprendi|continua|riparti)$/.test(order)) { worker?.stop('riparto'); working = !!(target || leader); if (!working) say(`Dimmi dove: ${role} x y z`); }
    else if (order === 'attacca' && words[1] && role === 'guardia') { enemies.add(words[1]); worker?.enemies.add(words[1]); say(`Attaccherò ${words[1]}.`); }
    else if (order === 'pace' && words[1] && role === 'guardia') { enemies.delete(words[1]); worker?.enemies.delete(words[1]); say(`Pace con ${words[1]}.`); }
  });

  const exit = () => { alive = false; bot.removeAllListeners('end'); worker?.stop('esco'); bot.quit(); setTimeout(() => process.exit(), 500); };
  // Torna alla sua cassa, ci lascia tutto ed esce dal mondo
  async function leave() {
    worker?.dispose();
      worker = createWorker(bot, { say, fight, allies: n => /^guardia/i.test(n) });
    const box = home || (target && pick());
    try {
      if (!box) say('Non ho una cassa mia: tengo addosso quello che ho.');
      else {
        if (bot.entity.position.distanceTo(box) > 5 && !await appear(box, false)) { if (role === 'contadino') await worker.enter(box); else await worker.approach(box, 2); }
        const left = await worker.unload(box);
        say(left ? `La cassa è piena: mi restano addosso ${left} oggetti. Ciao!` : 'Ho lasciato tutto nella cassa. Ciao!');
      }
    } catch (e) { say(`Non sono riuscito a posare tutto (${e.message}): il resto lo ritrovo addosso quando rientro.`); }
    await wait(500);
    exit();
  }

  // Manda un comando e dice se il mondo l'ha accettato
  const command = text => new Promise(done => {
    const end = v => { clearTimeout(t); bot.removeListener('message', on); done(v); };
    const on = m => {
      const k = `${JSON.stringify(m.json ?? '')} ${m}`;
      if (/commands\.(teleport|spawnpoint)\.success|Teleported |Set spawn point/i.test(k)) end(true);
      else if (/command\.(unknown|context)|argument\.|Unknown or incomplete/i.test(k)) end(false);
    };
    const t = setTimeout(() => end(false), 3000);
    bot.on('message', on);
    bot.chat(text);
  });
  // Compare in p; con fix ci fissa la rinascita. Restituisce null se i comandi non sono permessi
  async function appear(p, fix = true) {
    const put = q => command(`/tp ${name} ${q.x + 0.5} ${q.y} ${q.z + 0.5}`);
    if (!await put(p)) return null;
    cheats = true;
    await bot.waitForTicks(10);
    await bot.waitForChunksToLoad();
    // Se il punto è occupato (per esempio dalla cassa) sceglie la casella libera accanto: su un blocco pieno il gioco non fa rinascere
    const free = q => [0, 1].every(d => { const b = bot.blockAt(q.offset(0, d, 0)); return b && b.boundingBox !== 'block' && !/water|lava/.test(b.name); });
    const floor = q => bot.blockAt(q.offset(0, -1, 0))?.boundingBox === 'block';
    const near = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].map(([x, z]) => p.offset(x, 0, z));
    const spot = near.find(q => free(q) && floor(q)) || [1, 2, 3, 4, 5].map(u => p.offset(0, u, 0)).find(free) || p;
    if (!spot.equals(p)) await put(spot);
    await bot.waitForTicks(10);
    return { fixed: fix && await command(`/spawnpoint ${name} ${spot.x} ${spot.y} ${spot.z}`) };
  }
  // L'ultimo posto: "contadino torna" lo ritrova anche dopo che è uscito
  function remember() {
    if (process.env.MC_USER) return;
    const f = path.join(DATA, 'posti.json');
    let all = {};
    try { all = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* primo posto */ }
    all[role] = [target.x, target.y, target.z, ...(role === 'guardia' ? [house] : [])];
    fs.writeFileSync(f, JSON.stringify(all));
  }
  // La cassa da usare vicino al punto dato
  function pick() {
    const list = worker.chestsNear(target, { guardia: 24, compagno: 12, magazziniere: 12 }[role] || 6);
    const outside = p => Math.max(Math.abs(p.x - target.x), Math.abs(p.z - target.z)) > house;
    if (role === 'guardia') return list.find(outside) || list[0] || null; // fuori: non sa aprire la porta di casa
    return list[0] || null;
  }
  // Va al posto assegnato e trova la cassa
  async function arrive() {
    jump = false;
    if (caller) { // non si vede da qui: lo raggiunge con il comando
      const who = caller;
      caller = null;
      if (!await command(`/tp ${name} ${who}`)) { working = false; say(`Non riesco a raggiungere ${who}: scrivi ${role} e le coordinate.`); return; }
      await bot.waitForTicks(20);
      target = bot.entity.position.offset(0, 0.2, 0).floored();
    }
    remember();
    let put = await appear(target, role !== 'guardia');
    if (!put && bot.entity.position.distanceTo(target) > 12) {
      say(`Non ho il permesso per i comandi ("Allow Cheats"): vado a piedi a ${target}.`);
      await worker.approach(target, 8);
    }
    await bot.waitForChunksToLoad();
    if (role === 'compagno') { say(put?.fixed ? 'Eccomi: rinasco qui. Scrivi "compagno segui" e vengo con te.' : 'Eccomi. Scrivi "compagno segui" e vengo con te.'); return; }
    home = pick();
    if (!home) {
      working = false;
      jump = true;
      say(`Eccomi, ma qui vicino non vedo una cassa: mettila e scrivi "${role} lavora".`);
      return;
    }
    if (put && role === 'guardia') put = await appear(home); // accanto alla cassa, non dentro casa
    const fixed = put?.fixed || await worker.settle(home).catch(e => { if (!alive || jump || !working) throw e; return false; });
    say(fixed ? `Eccomi: rinasco qui e uso la cassa a ${home}.` : `Uso la cassa a ${home}, ma non riesco a fissare qui la rinascita.`);
  }

  bot.once('spawn', async () => {
    await bot.waitForChunksToLoad();
    await bot.waitForTicks(20);
    console.log(`${name} pronto. Strategia: ${JSON.stringify(genes)}`);
    if (!working) say(`Ci sono. Dimmi dove: ${role} x y z`);
    let told = '', toldAt = 0;
    while (alive) {
      if (leaving && bot.health > 0) return leave();
      if (!working || bot.health <= 0) { await wait(500); continue; }
      worker?.dispose();
      worker = createWorker(bot, { say, fight, journal, join: who => command(`/tp ${name} ${who}`), warp: async box => cheats && !!await appear(box, false), allies: n => /^guardia/i.test(n) });
      enemies.forEach(e => worker.enemies.add(e));
      try {
        if (role === 'compagno' && leader) {
          if (!bot.players[leader]?.entity && bot.players[leader]) { await command(`/tp ${name} ${leader}`); await bot.waitForTicks(20); } // lontano, per esempio dopo una morte
          const box = worker.chestsNear(bot.entity.position, 12)[0];
          if (box && !bot.inventory.items().some(i => /_sword$/.test(i.name))) { home = box; await worker.takeKit(box, 'compagno').catch(() => {}); } // all'uscita riporta tutto qui
          await worker.companion(leader, { ...fight, ...genes });
          continue;
        }
        if (jump || !home) await arrive();
        if (role === 'compagno') { working = !!leader; continue; }
        if (!home || !working || jump) continue;
        if (role === 'minatore') { await worker.mine(home, target, genes); working = false; if (!leaving) say('Sono tornato. Scrivi "minatore lavora" per ripartire.'); }
        if (role === 'contadino') await worker.farm(home, genes);
        if (role === 'magazziniere') await worker.tidyUp(home, ledger);
        if (role === 'guardia') { const g = Date.now() - graveAt < 240_000 ? grave : null; grave = null; await worker.guard(home, genes, Infinity, target, house, g); }
      } catch (e) {
        if (!alive) break;
        if (leaving) continue;
        if (e.message !== told || Date.now() - toldAt > 300_000) { toldAt = Date.now(); say(e.message); } // lo stesso problema lo dice una volta ogni 5 minuti, ma continua a riprovare
        told = e.message;
        if (!jump && working) tally.trouble = e.message;
        await wait(jump ? 1500 : 5000);
      }
    }
  });
}
connect();

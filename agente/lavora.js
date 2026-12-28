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
import { readOrder } from './ordini.js';
import { createLive, lesson, over } from './vivo.js';
import { addStop, depotFor, findStop } from './magazzino.js';

const [role, ...rest] = process.argv.slice(2);
if (!GENES[role]) { console.log('Mestieri: minatore, contadino, guardia, compagno, magazziniere, allevatore'); process.exit(1); }
const here = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(here, 'dati', 'mestieri');
const nameOf = r => r[0].toUpperCase() + r.slice(1);
// Più guardie: avviarle con nomi diversi che iniziano per Guardia (MC_USER=Guardia2); si riconoscono da sole
const name = process.env.MC_USER || nameOf(role);
const id = name.toLowerCase(); // come lo si chiama in chat: "minatore", "minatore2"
const PLACES = path.join(DATA, 'posti.json');
const places = () => { try { return JSON.parse(fs.readFileSync(PLACES, 'utf8')); } catch { return {}; } };
// "120 70 45" o "120, 70, 45"; la guardia accetta un quarto numero
const coords = (words, r = role) => {
  const n = words.map(w => Number(w.replace(/[,;]$/, '')));
  return n.length >= 3 && n.length <= (r === 'guardia' ? 4 : 3) && words.every(w => /\d/.test(w)) && n.every(Number.isFinite) ? n : null;
};
const start = coords(rest);
let target = start ? new Vec3(...start.slice(0, 3).map(Math.floor)) : null;
// Minatore: dove scavare, se lontano dalla base ("minatore2 scava x y z" o "scava qui"). La base resta la sua, o quella del primo minatore
let site = null, siteOf = null;
if (role === 'minatore') {
  const at = rest[0] === 'scava' ? coords(rest.slice(1)) : process.env.NUOVO ? null : places()[`${id}:scavo`]; // base nuova: scava da lì
  if (at) site = new Vec3(...at.map(Math.floor));
  if (rest[0] === 'scava') {
    if (rest[1] === 'qui') siteOf = rest[2];
    const base = places()[id] || places()[role];
    if (base) target = new Vec3(...base.slice(0, 3));
  }
}
let house = start?.[3] || 4;
let caller = rest[0] === 'qui' ? rest[1] : null; // giocatore da raggiungere
let leader = role === 'compagno' && !start && !caller ? rest[0] || process.env.MC_PLAYER || null : null;
const strategies = createStrategies(path.join(DATA, 'strategie.json'));
const genes = strategies.best(role);
if (role === 'minatore') genes.evita = ['copper']; // minerali da lasciare dove sono
if (role === 'contadino') genes.riserva = 32; // semi da tenere addosso: gli altri vanno nel composter
if (role === 'allevatore') genes.massimo = places()[`${id}:massimo`] || 16; // animali per specie
if (role === 'contadino') genes.minimoMaturi = 1; // chi gioca vuole vedere raccolta ogni pianta matura; in allenamento conveniva aspettarne diverse
const fight = strategies.best('guardia');
if (role === 'compagno') for (const k in fight) genes[k] ??= fight[k];
// Impara mentre gioca, con ritocchi piccoli (vivo.js). Nelle simulazioni no
const live = process.env.MC_USER && !process.env.POSTO ? null : createLive(path.join(DATA, `vivo-${id}.json`), role, genes);
let turn = lesson();
KIT.minatore.splice(0, 1, ['stone_pickaxe', 3], [/^(iron|diamond|netherite)_pickaxe$/, 2], [/_pickaxe$/, 2], ['stick', 16], ['crafting_table', 1]); // pietra per la roccia, quelli migliori per i minerali che li richiedono
const enemies = new Set();
let working = !!(target || leader || caller);
// Magazziniere: giro di più stanze. L'elenco sta in posti.json
const STOPS = `${id}:giro`;
const REST = 5 * 60_000; // pausa tra un giro e l'altro
const round = { on: false, leg: 0, moved: 0, until: 0, busy: false };
let request = role === 'magazziniere' && rest[0] === 'giro' ? rest.slice(1) : null; // ordine arrivato mentre era fuori: chi l'ha dato e il resto
if (request && places()[id]) target = new Vec3(...places()[id].slice(0, 3));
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
  // si aggiornano solo le casse viste adesso: quelle delle altre stanze restano com'erano
  set: (_, data) => { const t = JSON.stringify({ ...ledger.get(), ...data }); if (t !== ledger.last) { ledger.last = t; fs.writeFileSync(SHELF, t); } }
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
  const learn = setInterval(() => {
    if (!alive || !live?.on) return;
    if (!working || leaving) { turn = lesson(); return; } // un turno interrotto non conta
    if (!over(role, turn)) return;
    const news = live.done(turn);
    turn = lesson();
    if (news) say(news);
  }, 5000);
  bot.once('end', () => { clearInterval(learn); turn = lesson(); });
  let health = 20;
  bot.on('health', () => { if (bot.health < health) turn.hurt += health - bot.health; health = bot.health; });
  const clock = setInterval(() => {
    if (!alive || !working || leaving || !bot.entity) { if (!working) tally = fresh(); return; }
    if (Date.now() - tally.since >= EVERY) update();
  }, 5000);
  bot.once('end', () => clearInterval(clock));
  bot.once('spawn', () => {
    const { dig, clickWindow, chat } = bot;
    // La libreria, mandando un comando, segna come confermati i messaggi degli altri senza dirlo al server: alla frase dopo il bot veniva cacciato (chat_validation_failed)
    bot.chat = t => (t.startsWith('/') && !bot._client.profileKeys ? bot._client.write('chat_command', { command: t.slice(1) }) : chat.call(bot, t));
    bot.dig = async (...a) => { const out = await dig.apply(bot, a); tally.dug++; return out; };
    bot.clickWindow = async (slot, button, mode) => { const out = await clickWindow.call(bot, slot, button, mode); if (mode === 1) tally.moved += 0.5; return out; }; // un clic per prendere, uno per posare
  });
  bot.on('playerCollect', (who, what) => {
    if (who.username !== bot.username) return;
    const i = what.getDroppedItem?.();
    if (i) for (const t of [tally, turn]) t.got[i.name] = (t.got[i.name] || 0) + i.count;
  });
  bot.on('entityDead', e => { if (bot.entity && isHostile(e) && e.position.distanceTo(bot.entity.position) < 8) { tally.kills++; turn.kills++; } });
  bot.on('death', () => {
    tally.deaths++;
    turn.deaths++;
    grave = bot.entity?.position.clone();
    graveAt = Date.now();
    setTimeout(() => { const how = lastDeath || 'causa sconosciuta'; (tally.causes ??= []).push(how); console.log(`${new Date().toTimeString().slice(0, 8)} morte: ${how} a ${grave?.floored()}`); lastDeath = ''; }, 500);
  });
  bot.on('message', m => { const t = String(m); if (t.startsWith(`${bot.username} `) && !/joined|left the game|advancement|entity data/.test(t)) lastDeath = t.slice(bot.username.length + 1); });
  bot.on('death', () => { if (target) jump = true; worker?.stop('sono morto'); });
  bot.once('end', () => { alive = false; worker?.stop('disconnesso'); console.log('Disconnesso, riprovo tra 10 secondi.'); setTimeout(connect, 10_000); });
  const send = (p, size) => { round.on = false; target = p; caller = null; house = size || 4; leader = null; home = null; jump = true; working = true; worker?.stop('arrivo'); };
  bot.on('chat', (from, text) => {
    if (from === bot.username) return;
    const words = readOrder(text);
    let who = words.shift();
    const order = words[0]?.toLowerCase();
    if (who === 'tutti' && words.length === 1 && /^(stop|lavora|esci|update)$/.test(order)) who = id;
    if (who !== id) return; // i bot che non ci sono li fa entrare la centrale
    console.log(`<${from}> ${text}`);
    if (order === 'impara') {
      if (!live) return;
      if (words[1]) live.set(!/^(no|stop|off|basta)$/i.test(words[1]));
      turn = lesson();
      return say(live.status());
    }
    if (!/^(update|elenco)$/.test(order || '')) turn = lesson(); // cambia lavoro o posto: il turno riparte da capo
    const spot = coords(words);
    if (spot) { site = null; send(new Vec3(...spot.slice(0, 3).map(Math.floor)), spot[3]); if (role === 'compagno') leader = from; }
    else if (order === 'qui') {
      const him = bot.players[from]?.entity?.position;
      send(him ? him.floored() : null);
      if (!him) caller = from;
    }
    else if (role === 'minatore' && order === 'scava') {
      const p = coords(words.slice(1));
      if (!p && words[1] !== 'qui') { say(`Dimmi dove: ${id} scava x y z, oppure ${id} scava qui`); return; }
      if (p) site = new Vec3(...p.map(Math.floor)); else siteOf = from;
      target ||= places()[role] ? new Vec3(...places()[role].slice(0, 3)) : null;
      jump = working = !!target;
      worker?.stop(target ? 'cambio posto di scavo' : `Mi serve prima una base: ${id} x y z`);
    }
    else if (role === 'compagno' && order === 'torna' && target) { leader = words[1] || from; jump = working = true; worker?.stop('torno al mio posto e poi vengo da te'); }
    else if (role === 'compagno' && order === 'segui') { leader = words[1] || from; jump = false; if (target) remember(); working = true; worker?.stop(`seguo ${leader}`); }
    else if (order === 'stop') { working = false; worker?.stop('va bene, mi fermo'); }
    else if (order === 'esci') {
      if (leaving) return exit(); // ripetuto: esce subito, con quello che ha addosso
      leaving = true;
      working = false;
      say('Poso tutto nella cassa ed esco.');
      if (role === 'minatore' && !cheats && worker) worker.recall(); else worker?.stop('esco');
    }
    else if (order === 'update') update();
    else if (role === 'allevatore' && /^(massimo|max)$/.test(order)) {
      const n = Math.floor(Number(words[1]));
      if (!(n >= 4 && n <= 40)) return say(`Adesso il massimo è ${genes.massimo} per specie. Per cambiarlo: ${id} massimo 20 (da 4 a 40).`);
      genes.massimo = n;
      fs.writeFileSync(PLACES, JSON.stringify({ ...places(), [`${id}:massimo`]: n }));
      say(`Va bene: al massimo ${n} per specie. Quando gli adulti ci arrivano ne tengo ${Math.max(4, Math.ceil(n / 2))}.`);
    }
    else if (order === 'giro' && role === 'magazziniere') tour(from, words.slice(1));
    else if (order === 'elenco' && role === 'magazziniere') {
      const by = {};
      for (const [k, cats] of worker?.shelves() || []) for (const c of cats) (by[c] ??= []).push(k.replace(/,/g, ' '));
      const lines = Object.entries(by).map(([c, l]) => `${c}: ${l.join(' / ')}`);
      if (!lines.length) say('Non ho ancora guardato le casse.');
      lines.forEach((l, i) => setTimeout(() => alive && say(l), i * 700));
    }
    else if (order === 'torna' && role === 'minatore') { worker?.recall(); say('Finisco questo blocco e torno.'); }
    else if (order === 'controlla' && home) { jump = working = true; worker?.stop('ricontrollo le casse'); }
    else if (!order || /^(lavora|torna|riprendi|continua|riparti)$/.test(order)) { worker?.stop('riparto'); working = !!(target || leader || round.on); if (!working) say(`Dimmi dove: ${id} x y z`); }
    else if (order === 'attacca' && words[1] && role === 'guardia') { enemies.add(words[1]); worker?.enemies.add(words[1]); say(`Attaccherò ${words[1]}.`); }
    else if (order === 'pace' && words[1] && role === 'guardia') { enemies.delete(words[1]); worker?.enemies.delete(words[1]); say(`Pace con ${words[1]}.`); }
  });

  // magazziniere giro add/remove x y z | qui, start, stop, elenco
  function tour(from, words) {
    const list = places()[STOPS] || [];
    const save = l => fs.writeFileSync(PLACES, JSON.stringify({ ...places(), [STOPS]: l }));
    const what = words[0]?.toLowerCase();
    const adding = /^(add|aggiungi)$/.test(what), removing = /^(remove|togli|rimuovi)$/.test(what);
    if (adding || removing) {
      const him = bot.players[from]?.entity?.position.floored();
      const p = coords(words.slice(1)) || (words[1] === 'qui' && him ? [him.x, him.y, him.z] : null);
      if (!p) return say(words[1] === 'qui' ? 'Non ti vedo da qui: scrivi le coordinate.' : `Dimmi dove: ${id} giro ${what} x y z`);
      const spot = p.map(Math.floor);
      if (adding) {
        const more = addStop(list, spot);
        if (more) save(more);
        return say(more ? `Aggiunta al giro la stanza ${spot.join(' ')}: ora sono ${more.length}.` : 'Questa stanza è già nel giro.');
      }
      const i = findStop(list, spot);
      if (i < 0) return say('Nel giro non c\'è una stanza lì vicino.');
      save(list.filter((_, k) => k !== i));
      if (i < round.leg) round.leg--;
      return say(`Tolta dal giro la stanza ${list[i].join(' ')}: ne restano ${list.length - 1}.`);
    }
    if (/^(start|inizia|parti)$/.test(what)) {
      if (!list.length) return say(`Il giro è vuoto: ${id} giro add x y z`);
      Object.assign(round, { on: true, leg: 0, moved: 0, until: 0 });
      working = true;
      worker?.stop('lascio questa stanza');
      return say(`Comincio il giro: ${list.length} stanze.`);
    }
    if (/^(stop|ferma)$/.test(what)) {
      if (!round.on) return say('Non sto facendo il giro.');
      round.on = working = false;
      jump = !!target; // "lavora" lo riporta al suo posto
      if (round.busy) worker?.stop('Giro fermato.'); else say('Giro fermato.');
      return;
    }
    say(list.length ? `Giro ${round.on ? 'in corso' : 'fermo'}, ${list.length} stanze: ${list.map(p => p.join(' ')).join(' / ')}` : `Il giro è vuoto: ${id} giro add x y z`);
  }
  // La stanza del magazziniere più vicina: il contadino ci porta quello che nel campo non ci sta, l'allevatore ci prende il cibo e ci posa la carne
  function depot(box) {
    const all = places(), pens = Object.keys(all).filter(k => /^(allevatore|contadino)[1-9]?$/.test(k)).map(k => all[k]);
    const room = depotFor([...(all['magazziniere:giro'] || []), ...(all.magazziniere ? [all.magazziniere] : [])], [box.x, box.y, box.z], pens, role === 'allevatore' ? 0 : 14);
    return room ? new Vec3(...room) : null;
  }
  // Prima di cambiare stanza posa quello che ha in mano in quella dov'è, altrimenti la roba finisce nell'altra
  async function pockets() {
    const box = bot.inventory.items().length && worker.chestsNear(bot.entity.position, 12)[0];
    if (box) await worker.unload(box);
  }
  // Una stanza del giro
  async function leg() {
    const list = places()[STOPS] || [];
    if (!list.length) { round.on = working = false; say('Il giro è vuoto: mi fermo.'); return; }
    if (Date.now() < round.until) { await wait(500); return; }
    if (round.leg >= list.length) {
      say(`Giro finito: ${list.length} stanze, ${round.moved ? `${round.moved} pile rimesse a posto` : 'era già tutto in ordine'}. Riparto tra ${REST / 60_000} minuti.`);
      Object.assign(round, { leg: 0, moved: 0, until: Date.now() + REST });
      return;
    }
    const p = new Vec3(...list[round.leg]), where = list[round.leg].join(' ');
    round.busy = true;
    try {
      await pockets();
      jump = false;
      if (!await appear(p, false)) { round.on = working = false; say('Per fare il giro mi serve il teletrasporto: attiva i comandi ("Allow Cheats").'); return; }
      const box = worker.chestsNear(p, 12)[0];
      if (!box) { say(`Giro: a ${where} non vedo casse, la salto.`); round.leg++; return; }
      home = box;
      const { found, rest, full } = await worker.tidyUp(home, ledger, Infinity, true);
      round.moved += Math.max(0, found - rest);
      if (full) say(`Giro: a ${where} le casse sono tutte piene, aggiungine una.`);
      else if (rest) say(`Giro: a ${where} restano ${rest} pile fuori posto, serve più spazio.`);
      round.leg++;
    } catch (e) {
      if (!alive || leaving || !working || !round.on || jump || bot.health <= 0 || /^(riparto|lascio questa stanza)$/.test(e.message)) throw e;
      say(`Giro: a ${where} ${e.message}`);
      round.leg++;
    } finally { round.busy = false; }
  }

  const exit = () => { alive = false; bot.removeAllListeners('end'); worker?.stop('esco'); bot.quit(); setTimeout(() => process.exit(), 500); };
  // Torna alla sua cassa, ci lascia tutto ed esce dal mondo
  async function leave() {
    worker?.dispose();
      worker = createWorker(bot, { say, fight, allies: n => /^guardia/i.test(n) });
    let box = home || (target && pick());
    const own = role === 'allevatore' && target && await appear(target, false) && worker.penChests(target)[0]; // le casse del suo recinto
    if (own) box = own;
    const store = role === 'allevatore' && target && !own && depot(target);
    if (store && await appear(store, false)) box = worker.chestsNear(store)[0] || box;
    try {
      if (!box) say('Non ho una cassa mia: tengo addosso quello che ho.');
      else {
        if (bot.entity.position.distanceTo(box) > 5 && !await appear(box, false)) { if (role === 'contadino') await worker.enter(box); else await worker.approach(box, 2); }
        let left = await worker.unload(box);
        const room = left && role === 'contadino' && depot(box);
        if (room && await appear(room, false)) { const chest = worker.chestsNear(room)[0]; if (chest) left = await worker.unload(chest, true); } // l'attrezzatura resta addosso: la ritrova quando rientra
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
    if (process.env.MC_USER && !process.env.POSTO) return; // nelle simulazioni no
    const all = places();
    if (site) all[`${id}:scavo`] = [site.x, site.y, site.z]; else delete all[`${id}:scavo`];
    all[id] = [target.x, target.y, target.z, ...(role === 'guardia' ? [house] : [])];
    if (leader) all.persona = leader;
    fs.writeFileSync(PLACES, JSON.stringify(all));
  }
  // Compagno: chi seguire dopo essere comparso al suo posto. Chi l'ha chiamato, l'ultima persona seguita, o l'unica nel mondo
  function person() {
    const people = Object.keys(bot.players).filter(n => !Object.keys(GENES).some(r => n.startsWith(nameOf(r))));
    const last = places().persona;
    return [leader, last].find(n => people.includes(n)) || (people.length === 1 ? people[0] : null);
  }
  // La cassa da usare vicino al punto dato
  function pick() {
    const list = worker.chestsNear(target, { guardia: 24, compagno: 12, magazziniere: 12, allevatore: 12 }[role] || 6);
    const outside = p => Math.max(Math.abs(p.x - target.x), Math.abs(p.z - target.z)) > house;
    if (role === 'guardia') { // sullo stesso piano: quella accanto al posto, poi una fuori casa, perché non sa aprire la porta
      const level = list.filter(p => Math.abs(p.y - target.y) <= 2);
      return level.find(p => p.distanceTo(target) <= 3) || level.find(outside) || level[0] || list.find(outside) || list[0] || null;
    }
    return list[0] || null;
  }
  // Va al posto assegnato e trova la cassa
  async function arrive() {
    jump = false;
    if (caller) { // non si vede da qui: lo raggiunge con il comando
      const who = caller;
      caller = null;
      if (!await command(`/tp ${name} ${who}`)) { working = false; say(`Non riesco a raggiungere ${who}: scrivi ${id} e le coordinate.`); return; }
      await bot.waitForTicks(20);
      target = bot.entity.position.offset(0, 0.2, 0).floored();
    }
    if (siteOf) { // "scava qui": va a vedere dove si trova chi l'ha chiesto
      const who = siteOf;
      siteOf = null;
      if (await command(`/tp ${name} ${who}`)) { await bot.waitForTicks(20); site = bot.entity.position.offset(0, 0.2, 0).floored(); } else say(`Non riesco a raggiungere ${who}: scrivi ${id} scava x y z.`);
    }
    remember();
    let put = await appear(target, role !== 'guardia');
    if (!put && bot.entity.position.distanceTo(target) > 12) {
      say(`Non ho il permesso per i comandi ("Allow Cheats"): vado a piedi a ${target}.`);
      await worker.approach(target, 8);
    }
    await bot.waitForChunksToLoad();
    if (role === 'compagno') {
      leader = person();
      remember();
      say(`Eccomi${put?.fixed ? ': rinasco qui' : ''}. ${leader ? 'Prendo la mia roba e vengo da te.' : 'Scrivi "compagno segui" e vengo con te.'}`);
      return;
    }
    home = (role === 'allevatore' && worker.penChests(target)[0]) || pick() || (role === 'allevatore' && depot(target) ? target : null); // gli basta il magazzino
    if (!home) {
      working = false;
      jump = true;
      say(`Eccomi, ma qui vicino non vedo una cassa: mettila e scrivi "${id} lavora".`);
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
    if (request) { // entrato per un ordine sul giro: se non deve partire, risponde ed esce
      const [from, ...words] = request;
      request = null;
      tour(from, words);
      if (!round.on) { await wait(1500); return exit(); }
    }
    if (!working) say(`Ci sono. Dimmi dove: ${id} x y z`);
    let told = '', toldAt = 0;
    while (alive) {
      if (leaving && bot.health > 0) return leave();
      if (!working || bot.health <= 0) { await wait(500); continue; }
      worker?.dispose();
      worker = createWorker(bot, { say, fight, journal, join: who => command(`/tp ${name} ${who}`), warp: async box => cheats && !!await appear(box, false), depot, field: box => { const p = places().contadino; return p && Math.hypot(p[0] - box.x, p[2] - box.z) < 60 ? new Vec3(...p.slice(0, 3)) : null; }, record: (k, n) => { tally[k] = (tally[k] || 0) + n; }, allies: n => /^guardia/i.test(n) });
      enemies.forEach(e => worker.enemies.add(e));
      try {
        if (role === 'compagno' && leader && !jump) {
          const box = worker.chestsNear(bot.entity.position, 12)[0]; // prima di partire: dopo, qui vicino non c'è più niente da prendere
          if (box && !bot.inventory.items().some(i => /_sword$/.test(i.name))) { home = box; await worker.takeKit(box, 'compagno').catch(() => {}); } // all'uscita riporta tutto qui
          // Dopo una morte riprende la roba dov'è caduta (resta a terra 5 minuti); non dalla lava o dal vuoto
          if (grave && cheats) {
            const g = grave.floored(), fresh = Date.now() - graveAt < 270_000 && !/lava|burn|flame|fire|out of the world/.test(lastDeath);
            grave = null;
            if (fresh && await appear(g, false)) { await worker.scavenge(10).catch(e => { if (!alive || leaving || jump) throw e; }); console.log('ripresa la roba persa'); }
          }
          if (!bot.players[leader]?.entity && bot.players[leader] && bot.players[leader].gamemode !== 3) { await command(`/tp ${name} ${leader}`); await bot.waitForTicks(20); } // lontano, per esempio dopo una morte
          await worker.companion(leader, genes);
          continue;
        }
        if (round.on) { await leg(); continue; }
        if (role === 'magazziniere' && jump) await pockets();
        if (jump || !home) await arrive();
        if (role === 'compagno') { working = !!leader; continue; }
        if (!home || !working || jump) continue;
        if (role === 'minatore') { await worker.mine(home, site || target, genes); working = false; if (!leaving) say(`Sono tornato. Scrivi "${id} lavora" per ripartire.`); }
        if (role === 'contadino') await worker.farm(home, genes);
        if (role === 'magazziniere') await worker.tidyUp(home, ledger);
        if (role === 'allevatore') await worker.ranch(home, target, genes);
        if (role === 'guardia') { const g = Date.now() - graveAt < 240_000 ? grave : null; grave = null; await worker.guard(home, genes, Infinity, target, house, g); }
      } catch (e) {
        if (!alive) break;
        if (leaving) continue;
        if (/^(riparto|lascio questa stanza)$/.test(e.message)) continue; // è un ordine, non un problema
        if (e.message !== told || Date.now() - toldAt > 300_000) { toldAt = Date.now(); say(e.message); } // lo stesso problema lo dice una volta ogni 5 minuti, ma continua a riprovare
        told = e.message;
        if (!jump && working) tally.trouble = e.message;
        await wait(jump ? 1500 : 5000);
      }
    }
  });
}
connect();

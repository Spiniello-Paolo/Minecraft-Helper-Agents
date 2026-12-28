// Apprendimento durante il gioco. Prudente, perché il mondo è quello vero: un solo parametro alla volta, di un passo,
// dentro limiti sicuri. Si alternano turni con il valore di adesso (a) e con quello nuovo (b); il nuovo resta solo se va
// chiaramente meglio, e una morte durante un turno di prova lo scarta subito.
import fs from 'fs';
import { saveJson } from './salva.js';

// gene: [minimo, massimo, passo, come si chiama in chat]
export const LIVE = {
  minatore: {
    vista: [8, 20, 2, 'distanza a cui vado a prendere un minerale'],
    bottino: [100, 200, 20, 'quanto raccolgo prima di tornare']
  },
  contadino: {
    attesa: [2, 12, 2, 'pausa tra un giro e l\'altro'],
    riserva: [24, 64, 8, 'semi che tengo addosso']
  },
  allevatore: { // il numero massimo di animali resta a chi gioca
    tieni: [0.4, 0.7, 0.1, 'parte degli adulti che tengo dopo aver macellato'],
    pasti: [0, 6, 1, 'bocconi che do a ogni cucciolo']
  },
  guardia: {
    ritmo: [9, 14, 1, 'tempo tra due colpi'],
    portata: [2.4, 3, 0.1, 'distanza da cui colpisco'],
    indietro: [0, 4, 1, 'passo indietro dopo il colpo'],
    laterale: [0, 1, 1, 'girare intorno al nemico'],
    critico: [0, 1, 1, 'colpo in salto'],
    folla: [3, 7, 1, 'quanti mostri affronto insieme'],
    mangia: [12, 18, 1, 'salute a cui mangio'],
    ritirata: [4, 9, 1, 'salute a cui mi ritiro'],
    giro: [2, 6, 1, 'distanza dalla casa']
  },
  compagno: {
    ritmo: [9, 14, 1, 'tempo tra due colpi'],
    vicino: [2, 4, 1, 'quanto ti sto vicino'],
    aiuto: [6, 14, 1, 'da quanto lontano ti difendo'],
    folla: [3, 7, 1, 'quanti mostri affronto insieme'],
    mangia: [12, 18, 1, 'salute a cui mangio'],
    ritirata: [4, 8, 1, 'salute a cui mi ritiro']
  }
};
const FIGHTER = /^(guardia|compagno)$/;
const VALUE = { coal: 1, raw_iron: 3, raw_gold: 4, redstone: 0.2, lapis_lazuli: 0.2, emerald: 6, diamond: 8, wheat: 1, carrot: 0.5, potato: 0.5, beetroot: 1, pumpkin: 2, melon_slice: 0.4, beef: 1, porkchop: 1, mutton: 1, chicken: 1, rabbit: 1, leather: 1, feather: 0.3 };
const worth = n => VALUE[n] ?? (/_wool$/.test(n) ? 0.5 : /egg$/.test(n) ? 0.3 : 0);
export const TURN = 10 * 60_000; // durata di un turno
const LONG = { allevatore: 4 * TURN }; // gli animali crescono in venti minuti: dieci non dicono niente
const MOST = 8; // turni per parte, al massimo

export const lesson = () => ({ since: Date.now(), got: {}, kills: 0, hurt: 0, deaths: 0 });
// Il turno è finito? Chi combatte deve aver combattuto davvero, altrimenti il voto non dice niente
export const over = (role, t, now = Date.now()) => t.deaths > 0 || (now - t.since >= (LONG[role] || TURN) && (!FIGHTER.test(role) || t.kills >= 4));
// Voto: per chi combatte la salute persa per ogni nemico, per gli altri il valore raccolto in dieci minuti
export function grade(role, t, now = Date.now()) {
  if (FIGHTER.test(role)) return -(t.hurt + t.deaths * 40) / Math.max(1, t.kills);
  const sum = Object.entries(t.got).reduce((s, [n, k]) => s + worth(n) * k, 0);
  return sum / Math.max(1, (now - t.since) / TURN) - t.deaths * 50;
}

const mean = l => l.reduce((s, x) => s + x, 0) / l.length;
const spreadOf = l => { const m = mean(l); return l.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, l.length - 1); };
// 'si' se b è chiaramente meglio, 'no' se non lo è, null se servono altri turni
export function verdict(a, b) {
  if (a.length < 3 || b.length < 3) return null;
  const error = Math.sqrt(spreadOf(a) / a.length + spreadOf(b) / b.length) || 1e-9;
  const t = (mean(b) - mean(a)) / error;
  if (a.length >= 4 && b.length >= 4 && t > 2) return 'si';
  if (t < -1.5 || (a.length >= MOST && b.length >= MOST)) return 'no';
  return null;
}

// genes: l'oggetto che il bot sta usando; cambia sul posto, senza interrompere il lavoro
export function createLive(file, role, genes, random = Math.random) {
  const range = LIVE[role];
  let s = { off: false, learned: {}, trial: null, tried: 0 };
  try { s = { ...s, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch { /* prima volta */ }
  const save = () => saveJson(file, s);
  if (range) for (const [k, v] of Object.entries(s.learned)) if (range[k]) genes[k] = v;
  const pick = () => {
    const [name, [min, max, step]] = Object.entries(range)[Math.floor(random() * Object.keys(range).length)];
    const old = genes[name] ?? min;
    const next = [old - step, old + step].map(v => Number(v.toFixed(2))).filter(v => v >= min && v <= max);
    if (next.length) s.trial = { name, old, value: next[Math.floor(random() * next.length)], a: [], b: [] };
  };
  // a b b a a b b a...: così il giorno e la notte pesano uguale sulle due parti
  const side = () => (s.trial.a.length + s.trial.b.length + 1) % 4 < 2 ? 'a' : 'b';
  const apply = () => { if (s.trial) genes[s.trial.name] = s.off || turn() === 'a' ? s.trial.old : s.trial.value; };
  const turn = () => { const { a, b } = s.trial; return a.length === b.length ? side() : a.length < b.length ? 'a' : 'b'; };
  if (range) { if (!s.trial) pick(); apply(); }
  return {
    get on() { return !!range && !s.off; },
    set(on) { s.off = !on; apply(); save(); },
    // Fine di un turno. Restituisce una frase se ha deciso qualcosa
    done(t, now) {
      if (!range || s.off || !s.trial) return null;
      const which = turn(), { name, old, value } = s.trial;
      s.trial[which].push(Number(grade(role, t, now).toFixed(2)));
      const say = range[name][3];
      const out = which === 'b' && t.deaths ? 'no' : verdict(s.trial.a, s.trial.b);
      let text = null;
      if (out) {
        genes[name] = out === 'si' ? value : old;
        if (out === 'si') { s.learned[name] = value; text = `Ho imparato una cosa: ${say}, meglio ${value} di ${old}.`; }
        s.tried++;
        s.trial = null;
        pick();
      }
      apply();
      save();
      return text;
    },
    status() {
      if (!range) return 'Nel mio mestiere non c\'è niente da imparare.';
      const known = Object.entries(s.learned).map(([k, v]) => `${range[k]?.[3] || k}: ${v}`).join('; ');
      if (s.off) return `Non sto imparando. ${known ? `So già: ${known}.` : ''}`;
      const p = s.trial;
      return `${p ? `Provo ${range[p.name][3]}: ${p.value} invece di ${p.old} (turni ${p.b.length} e ${p.a.length}). ` : ''}Prove finite: ${s.tried}. ${known ? `Imparato: ${known}.` : 'Ancora niente di sicuro.'}`;
    }
  };
}

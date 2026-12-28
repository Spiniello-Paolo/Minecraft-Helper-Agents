// Evoluzione delle strategie: ogni mestiere ha dei "geni" numerici. Si provano varianti,
// si misura il punteggio, si tengono le migliori e si mutano. Il file resta tra le partite.
import fs from 'fs';
import { saveJson } from './salva.js';

// gene: [minimo, massimo, passo, valore di partenza]
export const GENES = {
  magazziniere: {}, // riordina le casse di casa: niente da imparare
  allevatore: {
    massimo: [4, 40, 1, 16],     // quanti animali per specie; lo decide chi gioca
    tieni: [0.4, 0.7, 0.1, 0.5], // parte degli adulti che resta dopo aver macellato
    pasti: [0, 6, 1, 3]          // bocconi a ogni cucciolo: cresce prima
  },
  minatore: {
    quota: [-58, 40, 1, 14],     // altezza a cui scavare se non viene ordinata
    ramo: [6, 28, 2, 14],        // lunghezza delle gallerie laterali
    passo: [2, 7, 1, 3],         // distanza tra due gallerie laterali
    vista: [5, 22, 1, 12],       // entro quanti blocchi andare a prendere un minerale visibile
    valoreMinimo: [0, 3, 0.5, 0], // sotto questo valore il minerale si ignora
    bottino: [20, 200, 10, 70]   // con addosso almeno questo valore torna a depositare: se muore lo perde
  },
  contadino: {
    raggio: [2, 5, 1, 4],        // grandezza del recinto che si costruisce
    attesa: [2, 40, 2, 10],      // secondi tra un giro e l'altro
    riserva: [8, 64, 4, 24],     // semi tenuti da parte per ripiantare
    zappa: [2, 24, 2, 8],        // zolle nuove da preparare a ogni giro
    minimoMaturi: [1, 12, 1, 1], // piante mature necessarie per iniziare un raccolto
    zucche: [0, 2, 1, 1],        // per campo, coppie di file per zucche e angurie (una di piante, una libera per i frutti)
    alterna: [0, 1, 1, 1]        // file alternate di colture diverse
  },
  // sopra ai geni di combattimento della guardia migliore
  compagno: {
    vicino: [2, 6, 1, 3],        // a che distanza dalla persona si ferma
    lontano: [7, 22, 1, 12],     // oltre questa distanza lascia il combattimento e la raggiunge
    aiuto: [4, 16, 1, 9],        // entro quanti blocchi dalla persona un mostro diventa affar suo
    soccorso: [4, 20, 2, 12],    // salute della persona sotto cui pensa solo a chi le è più vicino
    ritirata: [2, 10, 1, 4],
    mangia: [8, 19, 1, 15],
    ritmo: [9, 16, 1, 12],
    folla: [3, 10, 1, 5],
    respiro: [4, 9, 1, 6]
  },
  guardia: {
    ritirata: [3, 14, 1, 7],     // salute sotto cui si allontana e mangia
    mangia: [8, 19, 1, 15],      // salute sotto cui mangia anche in mezzo alla mischia, se ha fame
    portata: [2.2, 3.2, 0.1, 2.9],
    ritmo: [9, 18, 1, 13],       // tick tra due colpi: la spada si ricarica in 12-13
    indietro: [0, 10, 1, 3],     // tick di passo indietro dopo ogni colpo
    scudo: [0, 1, 1, 1],
    critico: [0, 1, 1, 0],       // salta e colpisce mentre ricade: danno una volta e mezza
    laterale: [0, 1, 1, 0],      // gira intorno al nemico
    raggio: [8, 28, 2, 18],      // entro quanto dal punto protetto reagisce ai nemici
    distanzaCreeper: [2.8, 3.4, 0.1, 3.2], // da dove colpisce il creeper: sotto i 3 blocchi si accende
    esplodi: [0, 1, 1, 1],       // 1: con lo scudo lascia esplodere il creeper acceso, 0: prova sempre a scappare
    esca: [1, 5, 1, 2],          // con almeno tanti mostri attorno al creeper acceso lo lascia esplodere apposta
    allarme: [5, 14, 1, 9],      // entro quanti blocchi un creeper passa davanti a ogni altro nemico
    giro: [2, 9, 1, 4],          // distanza dai muri della casa a cui aspetta, ogni guardia sul suo lato
    insieme: [0, 1, 1, 0],       // 1: tutte sul nemico più vicino alla casa, 0: ognuna il suo
    folla: [3, 12, 1, 4],        // con tanti mostri entro 4 blocchi si sgancia di corsa invece di restare in mezzo
    respiro: [4, 12, 1, 7],      // quanto spazio si riprende prima di rigirarsi
    fiato: [6, 20, 1, 13],       // salute sotto cui la folla lo fa sganciare; con quattro mostri in più lo fa comunque
    soccorso: [0, 16, 2, 8]      // salute del compagno sotto cui corre ad aiutarlo
  }
};

export const base = role => Object.fromEntries(Object.entries(GENES[role]).map(([k, g]) => [k, g[3]]));
const snap = ([min, max, step], v) => Number(Math.min(max, Math.max(min, Math.round(v / step) * step)).toFixed(2));
const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());

export function mutate(role, genes, strength = 0.18) {
  const out = { ...base(role), ...genes }; // le strategie vecchie non hanno i geni nuovi
  const keys = Object.keys(GENES[role]);
  const sure = keys[Math.floor(Math.random() * keys.length)]; // almeno un gene cambia
  for (const k of keys) {
    if (k !== sure && Math.random() > 0.35) continue;
    const g = GENES[role][k];
    if (g[1] - g[0] <= g[2]) { out[k] = out[k] === g[0] ? g[1] : g[0]; continue; }
    const move = gauss() * strength * (g[1] - g[0]);
    out[k] = snap(g, out[k] + (Math.abs(move) < g[2] ? Math.sign(move || 1) * g[2] : move));
  }
  return out;
}

export function createStrategies(file) {
  // Un file per mestiere: due palestre con mestieri diversi possono lavorare insieme
  const fileOf = role => file.replace(/\.json$/, `-${role}.json`);
  const read = role => { try { return JSON.parse(fs.readFileSync(fileOf(role), 'utf8')); } catch { return []; } };
  const write = (role, list) => saveJson(fileOf(role), list);
  // Media prudente: chi ha giocato una volta sola e ha avuto fortuna non vince subito.
  // Contano anche le prove delle strategie simili, tanto più quanto le somigliano (NEAR = quanto lontano si guarda)
  const NEAR = 0.2;
  const ranked = (list, role) => {
    const full = new Map(list.map(v => [v, { ...base(role), ...v.genes }]));
    const like = (a, b) => (a === b ? 1 : Math.exp(-Object.entries(GENES[role]).reduce((s, [k, [min, max]]) => s + ((full.get(a)[k] - full.get(b)[k]) / (max - min)) ** 2, 0) / (2 * NEAR ** 2)));
    const trust = (v, mean) => { let sum = mean * 2, n = 2; for (const u of list) if (u.tries) { const w = like(v, u); sum += w * u.sum; n += w * u.tries; } return sum / n; };
    const tries = list.reduce((s, v) => s + v.tries, 0);
    const mean = tries ? list.reduce((s, v) => s + v.sum, 0) / tries : 0;
    return list.filter(v => v.tries).map(v => [v, trust(v, mean)]).sort((a, b) => b[1] - a[1]).map(([v]) => v);
  };
  return {
    // Strategia per l'allenamento
    next(role) {
      const list = read(role);
      if (!list.length) list.push({ id: 1, genes: base(role), tries: 0, sum: 0, scores: [], parent: null });
      const top = ranked(list, role);
      const least = l => l.sort((a, b) => a.tries + (a.running || 0) - b.tries - (b.running || 0))[0];
      // MIGLIORI=1: niente varianti nuove, solo le tre strategie migliori (per i test)
      let v = process.env.MIGLIORI && top.length ? least(top.slice(0, 3)) : list.find(x => !x.tries && !x.running);
      if (!v && list.length >= 5 && top.length && Math.random() < 0.6) v = top.slice(0, 3).sort((a, b) => a.tries + (a.running || 0) - b.tries - (b.running || 0))[0]; // riprova le migliori
      if (!v) {
        const parent = top[Math.floor(Math.random() * Math.min(2, top.length))] || list[0];
        v = { id: Math.max(...list.map(x => x.id)) + 1, genes: mutate(role, parent.genes, list.length < 5 ? 0.3 : 0.15), tries: 0, sum: 0, scores: [], parent: parent.id };
        list.push(v);
      }
      v.running = (v.running || 0) + 1;
      write(role, list);
      return { id: v.id, genes: { ...base(role), ...v.genes } };
    },
    report(role, id, score) {
      const list = read(role);
      const v = list.find(x => x.id === id);
      if (!v) return;
      if (!(--v.running > 0)) delete v.running;
      if (score !== null) { v.tries++; v.sum += score; v.scores.push(Number(score.toFixed(2))); }
      write(role, list);
    },
    // Chi è rimasto a metà per un'interruzione si può riprovare
    reset(roles) { for (const r of roles) { const l = read(r); if (l.length) { l.forEach(v => delete v.running); write(r, l); } } },
    // Strategia per giocare davvero: serve almeno una seconda prova, altrimenti quella di partenza
    best(role) {
      const list = read(role);
      const v = ranked(list, role).find(x => x.tries >= 2);
      return { ...base(role), ...(v || list[0])?.genes };
    },
    ranking: role => ranked(read(role), role)
  };
}

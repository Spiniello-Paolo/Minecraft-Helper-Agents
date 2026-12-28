// Libreria di abilità: procedure che hanno funzionato, condivise da tutti i bot e tra le partite.
// Un bot raggiunge un obiettivo -> si salvano solo le azioni servite davvero.
// La volta dopo si ripete la procedura senza chiedere a Qwen. Quelle che falliscono spesso si scartano.
import fs from 'fs';
import { saveJson } from './salva.js';
import { countItems } from './percezione.js';

const total = (inv, re) => Object.entries(inv).reduce((s, [k, n]) => s + (re.test(k) ? n : 0), 0);
const better = (inv, kind, tiers) => total(inv, new RegExp(`^(${tiers})_${kind}$`)) > 0;

// Obiettivi in ordine, letti dall'inventario VERO: se il bot muore e perde tutto, si riparte dal primo che manca.
export const GOALS = [
  { id: 'wooden_pickaxe', ask: 'have a pickaxe (wooden_pickaxe)', gives: /_pickaxe$/, done: i => total(i, /_pickaxe$/) > 0 },
  { id: 'stone_pickaxe', ask: 'have a stone_pickaxe', gives: /^stone_pickaxe$/, done: i => better(i, 'pickaxe', 'stone|iron|diamond') },
  { id: 'stone_sword', ask: 'have a stone_sword', gives: /^stone_sword$/, done: i => better(i, 'sword', 'stone|iron|diamond') },
  { id: 'raw_iron', ask: 'have 3 raw_iron (collect iron_ore, common around y=16)', gives: /^raw_iron$/, done: i => total(i, /^(raw_iron|iron_ingot)$/) >= 3 || better(i, 'pickaxe', 'iron|diamond') },
  { id: 'iron_ingot', ask: 'have 3 iron_ingot (smelt raw_iron)', gives: /^iron_ingot$/, done: i => total(i, /^iron_ingot$/) >= 3 || better(i, 'pickaxe', 'iron|diamond') },
  { id: 'iron_pickaxe', ask: 'have an iron_pickaxe', gives: /^iron_pickaxe$/, done: i => better(i, 'pickaxe', 'iron|diamond') },
  { id: 'diamond', ask: 'have 3 diamond (collect diamond_ore, around y=-58, iron_pickaxe needed)', gives: /^diamond$/, done: i => total(i, /^diamond$/) >= 3 || better(i, 'pickaxe', 'diamond') },
  { id: 'diamond_pickaxe', ask: 'have a diamond_pickaxe', gives: /^diamond_pickaxe$/, done: i => better(i, 'pickaxe', 'diamond') }
];
export const currentGoal = bot => { const inv = countItems(bot); return GOALS.find(g => !g.done(inv)) || null; };
export const isDone = (bot, goal) => goal.done(countItems(bot));

// Varianti equivalenti: quello imparato con l'abete deve valere anche con la quercia
const kind = n => (/_planks$/.test(n) ? 'planks' : /_log$/.test(n) ? 'log' : n === 'cobbled_deepslate' ? 'cobblestone' : n);
const WORK = ['collect', 'craft', 'smelt', 'attack'];

// Dall'ultima azione alla prima: tiene solo ciò che ha prodotto qualcosa che serviva dopo
export function distill(goal, actions) {
  const need = new Set();
  const steps = [];
  for (const a of [...actions].reverse()) {
    if (!a.ok) continue;
    if (a.name === 'go_to_depth') {
      if (steps[0]?.name === 'collect' && steps[0].args.block !== 'log') steps.unshift({ name: a.name, args: a.args });
      continue;
    }
    if (!WORK.includes(a.name)) continue; // coordinate ed esplorazioni valgono solo in quel punto del mondo
    const gains = Object.keys(a.delta).filter(k => a.delta[k] > 0);
    if (!gains.some(k => goal.gives.test(k) || need.has(kind(k)))) continue;
    for (const k of Object.keys(a.delta)) if (a.delta[k] < 0 && a.name !== 'collect') need.add(kind(k));
    const args = { ...a.args };
    if (args.block) args.block = kind(args.block);
    if (args.item) args.item = kind(args.item);
    if (a.name === 'collect' && args.block !== 'log') for (const t of ['wooden_pickaxe', 'stone_pickaxe', 'iron_pickaxe']) need.add(t);
    const key = args.block || args.item || args.mob;
    const next = steps[0];
    if (next?.name === a.name && key === (next.args.block || next.args.item || next.args.mob)) {
      if (a.name !== 'attack') next.args.count = Math.min(16, (Number(next.args.count) || 1) + (Number(args.count) || 1));
    } else steps.unshift({ name: a.name, args });
  }
  return steps.slice(-12);
}

export function createLibrary(file, author = '') {
  const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } };
  const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

  // Più bot scrivono lo stesso file: uno alla volta
  function change(edit) {
    const lock = `${file}.lock`;
    let fd = null;
    for (let i = 0; i < 100 && fd === null; i++) {
      try { fd = fs.openSync(lock, 'wx'); } catch {
        try { if (Date.now() - fs.statSync(lock).mtimeMs > 5000) fs.unlinkSync(lock); } catch { /* appena liberato */ }
        pause(20);
      }
    }
    if (fd === null) return null;
    try {
      const all = read();
      const out = edit(all);
      saveJson(file, all);
      return out;
    } finally { fs.closeSync(fd); try { fs.unlinkSync(lock); } catch { /* già tolto */ } }
  }

  const rate = v => (v.wins + 1) / (v.tries + 2);
  return {
    // Di solito la migliore, ogni tanto una poco provata; a volte nessuna, per lasciare inventare Qwen
    pick(goalId, avoid = [], free = 0.1) {
      const list = (read()[goalId] || []).filter(v => !v.discarded && !avoid.includes(v.id));
      if (!list.length || Math.random() < free) return null;
      const plays = list.reduce((s, v) => s + v.tries, 0);
      const slowest = Math.max(...list.map(v => v.seconds));
      const score = v => rate(v) + 0.35 * Math.sqrt(Math.log(plays + 1) / (v.tries + 1)) - 0.2 * (v.seconds / slowest);
      return list.sort((a, b) => score(b) - score(a))[0];
    },
    report(goalId, id, ok, seconds, error = '') {
      return change(all => {
        const v = all[goalId]?.find(x => x.id === id);
        if (!v) return null;
        v.tries++;
        if (ok) { v.wins++; v.seconds = Math.round(v.seconds + (seconds - v.seconds) / v.wins); } else v.lastError = error.slice(0, 160);
        if (v.tries >= 4 && v.wins / v.tries < 0.34) v.discarded = true;
        return v;
      });
    },
    learn(goal, actions, seconds) {
      const steps = distill(goal, actions);
      if (!steps.length) return null;
      return change(all => {
        const list = (all[goal.id] ||= []);
        const shape = s => JSON.stringify(s.map(x => [x.name, x.args.block || x.args.item || x.args.mob || x.args.y]));
        const same = list.find(v => shape(v.steps) === shape(steps));
        if (same) { // stessa procedura con altre quantità: tieni le più abbondanti
          same.steps.forEach((s, i) => { if (s.args.count) s.args.count = Math.max(s.args.count, steps[i].args.count || 1); });
          return null;
        }
        const id = `${goal.id}-${list.reduce((m, v) => Math.max(m, Number(v.id.split('-').at(-1))), 0) + 1}`;
        const v = { id, steps, tries: 1, wins: 1, seconds: Math.round(seconds), author };
        list.push(v);
        const alive = list.filter(x => !x.discarded);
        if (alive.length > 5) alive.filter(x => x !== v).sort((a, b) => rate(a) - rate(b))[0].discarded = true;
        return v;
      });
    }
  };
}

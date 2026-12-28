import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import mineflayer from 'mineflayer';
import pkg from 'mineflayer-pathfinder';
import { config } from './config.js';
import { chooseAction, makePlan } from './llm.js';
import { createSkills } from './abilita.js';
import { countItems, describe, isHostile, newMilestones, MILESTONES } from './percezione.js';
import { createLibrary, currentGoal, isDone } from './libreria.js';

const DIR = process.env.DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), 'dati');
fs.mkdirSync(DIR, { recursive: true });
const MEMORY = path.join(DIR, 'memoria.json');
const LOG = path.join(DIR, 'diario.jsonl');
// Lezioni in comune: tutti i bot della squadra leggono e scrivono lo stesso file
const LESSONS = process.env.LESSONS_FILE || path.join(DIR, 'lezioni.json');
const readLessons = () => { try { return JSON.parse(fs.readFileSync(LESSONS, 'utf8')); } catch { return []; } };
function addLesson(text) {
  const all = readLessons();
  const words = t => new Set(t.toLowerCase().match(/[a-z]{4,}/g) || []);
  const mine = words(text);
  const same = all.some(l => { const w = words(l); return [...mine].filter(x => w.has(x)).length > mine.size * 0.5; });
  if (same) return; // dice quasi la stessa cosa di una che c'è già
  fs.writeFileSync(LESSONS, JSON.stringify([...all, text].slice(-8), null, 2));
}
// Procedure imparate: un solo file per tutti i bot e tutte le partite
const library = createLibrary(process.env.LIBRARY_FILE || path.join(path.dirname(fileURLToPath(import.meta.url)), 'dati', 'libreria.json'),
  process.env.AUTHOR || config.username);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Memoria permanente: resta anche se il bot muore o riavvii il programma
const memory = { notes: [], milestones: [], deaths: 0, steps: 0, plan: '', usage: {} };
if (fs.existsSync(MEMORY)) Object.assign(memory, JSON.parse(fs.readFileSync(MEMORY, 'utf8')));
const save = () => fs.writeFileSync(MEMORY, JSON.stringify(memory, null, 2));
const log = entry => fs.appendFileSync(LOG, JSON.stringify({ time: new Date().toISOString(), ...entry }) + '\n');

const history = [];
let stepsThisRun = 0;
let started = false;
let sincePlan = Infinity; // azioni dall'ultimo piano
let replan = false;
let died = false;
let startedAt = Date.now();
// Obiettivo in corso: azioni fatte, procedura provata, azioni decise da Qwen
let task = null;

// Consumi separati, per confrontare i due ruoli
function addUsage(role, model, usage) {
  const u = (memory.usage[`${role}:${model}`] ||= { calls: 0, input: 0, output: 0 });
  u.calls++;
  u.input += usage.input;
  u.output += usage.output;
}

const SYSTEM = `You are an autonomous player in Minecraft Java survival mode. Nobody will help you: decide what to do yourself.
GOAL: ${config.goal}

Each turn you receive the real state of the world and must call exactly ONE tool. The tools handle walking, aiming and tool selection.
Rules:
- Trust the inventory and the action results, not your assumptions.
- If an action failed, read the error and fix its cause. Never repeat the same failing action.
- Usual progression: logs -> planks -> crafting_table and sticks -> wooden_pickaxe -> cobblestone -> stone_pickaxe, stone_sword, furnace -> coal and food -> raw_iron -> iron_ingot -> iron_pickaxe and armor -> diamonds -> diamond_pickaxe -> 10 obsidian and flint_and_steel -> build_nether_portal -> use_portal.
- A pickaxe costs 3 material + 2 sticks. Gather enough material for the next steps, not one block at a time.
- Keep food in the inventory. At night the surface is deadly: use sleep if you have a bed, otherwise shelter.
- Follow the CURRENT PLAN if there is one, unless the state shows it is already done or impossible.
- Use remember only for important facts such as the base position.`;

const PLANNER = `You are the strategist of an autonomous Minecraft Java survival player. A small fast model executes your plan with these tools only:
{TOOLS}
GOAL: ${config.goal}
The plan must reach the "Next milestone" as directly as possible; other things only if survival requires them.
Exact ids look like: planks, stick, crafting_table, wooden_pickaxe, stone_sword, raw_iron, iron_pickaxe. A pickaxe always needs 2 stick + 3 of its material. Sticks and planks are crafted, never collected. Cobblestone comes from collect(block=stone). Diamonds need an iron_pickaxe. Read the state and the recent results, find what is going wrong, then write the plan for the next ~${config.planEvery} actions: at most 6 numbered steps, each naming the tool, the exact item id and the quantity. Count the materials carefully. Output only the plan.`;

async function updatePlan(bot, api) {
  const fails = history.slice(-3);
  const failing = fails.length === 3 && fails.every(h => !h.ok) && sincePlan >= 3;
  if (!config.plannerModel || !(replan || failing || sincePlan >= config.planEvery)) return;
  const learn = died; // le lezioni scritte per semplici errori erano ripetitive e a volte false
  replan = died = false;
  sincePlan = 0; // anche se fallisce, si riprova più avanti senza bloccare il gioco
  try {
    const tools = Object.entries(api.skills).map(([n, k]) => `- ${n}(${Object.keys(k.params).join(', ')}): ${k.description}`).join('\n');
    const ask = 'Write the new plan.' + (learn ? ' You died: see the cause in the recent actions. After the plan add one last line "LESSON: " with one short general rule that would have avoided THIS death (name the danger and what to do; no coordinates).' : '');
    const { plan, lesson, usage } = await makePlan(PLANNER.replace('{TOOLS}', () => tools), buildPrompt(bot, ask));
    if (learn && lesson) {
      addLesson(lesson);
      log({ event: 'lesson', lesson });
      console.log(`📘 Lezione: ${lesson}`);
    }
    memory.plan = plan;
    addUsage('planner', config.plannerModel, usage);
    save();
    log({ event: 'plan', plan, usage });
    console.log(`\n🧠 Nuovo piano (${config.plannerModel}):\n${plan}`);
  } catch (e) {
    log({ event: 'plan_error', error: e.message });
    console.log(`Pianificatore non disponibile (${e.message}): continuo con il piano precedente.`);
  }
}

function buildPrompt(bot, request = 'Call the tool for the best next action.') {
  const goal = currentGoal(bot);
  const next = MILESTONES.find(([m]) => !memory.milestones.includes(m))?.[0] || 'the End';
  const last = history.slice(-3);
  const stuck = last.length === 3 && last.every(h => !h.ok && h.call === last[0].call);
  return [
    `CURRENT STATE\n${describe(bot)}`,
    `MILESTONES REACHED: ${memory.milestones.join(', ') || 'none'}. Next milestone: ${goal ? goal.ask : next}. Deaths: ${memory.deaths}.`,
    memory.plan ? `CURRENT PLAN\n${memory.plan}` : '',
    readLessons().length ? `LESSONS FROM PAST GAMES\n${readLessons().map(l => `- ${l}`).join('\n')}` : '',
    `YOUR NOTES\n${memory.notes.map(n => `- ${n}`).join('\n') || '(none)'}`,
    `RECENT ACTIONS (oldest first)\n${history.map(h => `- ${h.call} => ${h.ok ? 'OK' : 'FAILED'}: ${h.result}`).join('\n') || '(none)'}`,
    stuck ? 'WARNING: the same action failed 3 times. You MUST do something different now.' : '',
    request
  ].filter(Boolean).join('\n\n');
}

function remember(note) {
  const text = String(note || '').slice(0, 200);
  if (!text) throw new Error('Empty note.');
  if (!memory.notes.includes(text)) memory.notes.push(text);
  memory.notes = memory.notes.slice(-15);
  return 'Note saved.';
}

// Esegue un'abilità con tempo massimo e possibilità di interromperla
async function runSkill(api, name, args, control) {
  const skill = api.skills[name];
  if (!skill) throw new Error(`Tool "${name}" does not exist. Available: ${Object.keys(api.skills).join(', ')}.`);
  if (name === 'remember') return remember(args.note);

  const abort = new AbortController();
  control.interrupt = why => { abort.abort(why); api.stop(); };
  const timer = setTimeout(() => control.interrupt(`time limit of ${skill.seconds}s reached`), skill.seconds * 1000);
  const interrupted = new Promise((_, reject) => abort.signal.addEventListener('abort', () =>
    // lascia un attimo all'abilità per fermarsi e raccontare il risultato parziale
    setTimeout(() => reject(new Error(`Interrupted: ${abort.signal.reason}`)), 3000)));
  interrupted.catch(() => {});
  try {
    const result = await Promise.race([skill.run(args, abort.signal), interrupted]);
    return abort.signal.aborted ? `${result} (interrupted: ${abort.signal.reason})` : result;
  } finally {
    clearTimeout(timer);
    control.interrupt = null;
  }
}

function connect() {
  const bot = mineflayer.createBot({
    host: config.host, port: config.port, username: config.username, version: config.version, checkTimeoutInterval: 60_000
  });
  bot.loadPlugin(pkg.pathfinder);
  const control = { interrupt: null, alive: true };
  let threat = null;
  let lastHit = 0;
  let deathCause = 'unknown cause';
  bot.on('messagestr', text => {
    if (text.startsWith(`${config.username} `) && !/joined|left|advancement/.test(text)) {
      deathCause = text.slice(0, 100);
      const last = history.findLast(h => h.call === 'EVENT'); // il messaggio può arrivare dopo la morte
      if (last) last.result = last.result.replace('unknown cause', deathCause);
    }
  });

  // Riflessi: troppo veloci per aspettare il modello
  bot.on('physicsTick', () => {
    if (!bot.entity || !control.alive || control.sheltered) return;
    const foe = bot.nearestEntity(e => isHostile(e) && e.position.distanceTo(bot.entity.position) < 6);
    if (!foe) return;
    const dist = foe.position.distanceTo(bot.entity.position);
    if ((foe.name === 'creeper' || bot.health <= 7) && !threat) {
      threat = foe;
      control.interrupt?.(`danger, ${foe.name} very close`);
    } else if (foe.name !== 'creeper' && dist < 3.3 && Date.now() - lastHit > 650) {
      lastHit = Date.now();
      bot.attack(foe);
    }
  });

  bot.on('death', () => {
    const p = bot.entity?.position.floored();
    const where = p ? `at x=${p.x} y=${p.y} z=${p.z}` : 'where you died';
    memory.deaths++;
    replan = died = true;
    history.push({ call: 'EVENT', ok: false, result: `You DIED (${deathCause}) and respawned. Your items are on the ground ${where} for 5 minutes: go_to there only if it is safe.` });
    control.interrupt?.('you died');
    console.log('💀 Morto');
    log({ event: 'death' });
    save();
  });
  bot.on('kicked', reason => console.log('Espulso dal server:', JSON.stringify(reason)));
  bot.on('error', err => console.log('Errore di connessione:', err.message || err.code));
  bot.once('end', () => {
    control.alive = false;
    control.interrupt?.('disconnected');
    console.log('Disconnesso. Riprovo tra 10 secondi (Ctrl+C per uscire).');
    setTimeout(connect, 10_000);
  });

  // once: 'spawn' scatta a ogni respawn e avvierebbe più cicli insieme
  bot.once('spawn', async () => {
    console.log(`Connesso (Minecraft ${bot.version}). Gioca: ${config.playerModel}. Pianifica: ${config.plannerModel || 'nessuno'}`);
    await bot.waitForChunksToLoad();
    const api = createSkills(bot, control);
    // Prima di ogni azione: scappa, mangia, libera l'inventario
    const ready = async () => {
      if (threat) {
        if (threat.isValid) {
          console.log(`⚠️  Fuga da ${threat.name}`);
          await Promise.race([api.fleeFrom(threat), sleep(6000)]).catch(() => {});
          api.stop();
        }
        threat = null;
      }
      if (bot.food < 15) await api.eat().catch(() => {});
      await api.dropJunk().catch(() => {});
    };
    if (process.env.WAIT_START && !started) { // in allenamento il server prima prepara posizione e inventario
      await new Promise(resolve => {
        bot.on('messagestr', t => { if (t.includes('INIZIO-PARTITA')) resolve(); });
        setTimeout(resolve, 120_000);
      });
      await bot.waitForChunksToLoad();
      startedAt = Date.now();
      log({ event: 'start' });
    }
    started = true;

    while (control.alive) {
      if (bot.health <= 0) { await sleep(1000); continue; }
      try {
        await ready();
        await advance(bot, api, control, ready);
      } catch (e) {
        if (!control.alive) break;
        console.log(`❌ ${e.message}`);
        log({ event: 'error', error: e.message });
        await sleep(3000);
      }
      const timeUp = config.maxMinutes && Date.now() - startedAt > config.maxMinutes * 60_000;
      if (timeUp || (config.maxSteps && stepsThisRun >= config.maxSteps)) {
        console.log(`Fine: ${stepsThisRun} azioni. Traguardi: ${memory.milestones.join(', ') || 'nessuno'}`);
        process.exit(0);
      }
    }
  });
}

// Decide chi guida: una procedura della libreria oppure Qwen
async function advance(bot, api, control, ready) {
  track(bot);
  if (task && !task.failed.length && !task.tried || task?.byModel >= 12) {
    task.tried = true;
    task.byModel = 0;
    const v = library.pick(task.goal.id, task.failed);
    if (v) return replay(bot, api, control, ready, v);
  }
  if (task) task.byModel++;
  await step(bot, api, control);
  track(bot);
}

// Obiettivo raggiunto -> impara. Obiettivo cambiato (o perso morendo) -> si ricomincia da quello che manca.
function track(bot) {
  if (bot.health <= 0) return;
  const goal = currentGoal(bot);
  if (goal?.id === task?.goal.id) return;
  if (task && isDone(bot, task.goal)) {
    const seconds = (Date.now() - task.since) / 1000;
    log({ event: 'goal', goal: task.goal.id, seconds: Math.round(seconds), at: Math.round((Date.now() - startedAt) / 1000), by: task.replayed || 'qwen' });
    console.log(`🎯 Obiettivo: ${task.goal.id} in ${Math.round(seconds)}s`);
    if (!task.replayed) {
      const v = library.learn(task.goal, task.actions, seconds);
      if (v) {
        log({ event: 'learned', id: v.id, steps: v.steps });
        console.log(`📚 Nuova abilità ${v.id}: ${v.steps.map(s => `${s.name} ${s.args.block || s.args.item || s.args.mob || s.args.y}`).join(' → ')}`);
      }
    }
  }
  task = goal && { goal, since: Date.now(), actions: [], failed: [], tried: false, byModel: 0, replayed: null };
  replan = true; // il vecchio piano parlava di un altro obiettivo
}

const HEADINGS = ['north', 'east', 'south', 'west'];
let heading = Math.floor(Math.random() * 4);

// Ripete una procedura imparata. Se si inceppa, Qwen riprende da lì e la versione riparata viene salvata.
async function replay(bot, api, control, ready, v) {
  const current = task;
  const { goal } = current;
  const begin = Date.now();
  const deaths = memory.deaths;
  console.log(`\n📖 Uso l'abilità ${v.id} (${v.wins}/${v.tries} riuscite)`);
  log({ event: 'replay', id: v.id });
  let error = '';
  for (const s of v.steps) {
    error = '';
    for (let attempt = 0, moves = 0; attempt < 3; attempt++) {
      await ready();
      const r = await act(bot, api, control, s.name, s.args, `abilità ${v.id}`);
      if (!control.alive) return; // disconnesso: non è colpa della procedura
      if (memory.deaths > deaths) { error = 'died'; break; }
      error = r.ok ? '' : r.result;
      if (r.ok || isDone(bot, goal)) break;
      if (/within 48m|No \w+ within 32m/.test(error) && moves < 4) {
        const walk = await act(bot, api, control, 'explore', { direction: HEADINGS[heading], distance: 64 }, 'cerco altrove');
        if (!walk.ok) heading = (heading + 1) % 4;
        moves++;
        attempt--;
      } else if (!/Interrupted/.test(error)) break; // riprovare uguale non serve
    }
    if (error === 'died' || isDone(bot, goal) || error) break;
  }
  while (control.alive && bot.health <= 0) await sleep(500);
  if (!control.alive) return;
  const ok = memory.deaths === deaths && isDone(bot, goal);
  library.report(goal.id, v.id, ok, (Date.now() - begin) / 1000, error || 'steps finished, goal not reached');
  log({ event: 'replay_end', id: v.id, ok, error });
  if (ok) current.replayed = v.id;
  else {
    current.failed.push(v.id);
    console.log(`📕 ${v.id} non è bastata: ${error || 'obiettivo non raggiunto'}`);
  }
  replan = true;
  track(bot);
}

async function step(bot, api, control) {
  await updatePlan(bot, api);
  if (bot.health <= 0) return;
  const asked = Date.now();
  const { name, args, usage } = await chooseAction(SYSTEM, buildPrompt(bot), api.tools);
  const { reason, ...params } = args;
  addUsage('player', config.playerModel, usage);
  await act(bot, api, control, name, params, reason, { thinkMs: Date.now() - asked, usage });
}

// Esegue un'azione, la registra e controlla i traguardi
async function act(bot, api, control, name, params, reason, extra = {}) {
  stepsThisRun++;
  sincePlan++;
  const call = `${name}(${Object.entries(params).map(([k, v]) => `${k}=${v}`).join(', ')})`;
  console.log(`\n💭 ${reason || ''}\n▶  ${call}${extra.thinkMs ? `  [${(extra.thinkMs / 1000).toFixed(1)}s]` : ''}`);

  const before = countItems(bot);
  const deaths = memory.deaths;
  const current = task;
  let ok = true;
  let result;
  try { result = await runSkill(api, name, params, control); } catch (e) { ok = false; result = e.message; }
  result = String(result).slice(0, 400);
  console.log(`${ok ? '✅' : '⛔'} ${result}`);

  const after = countItems(bot);
  const delta = {};
  for (const k of Object.keys({ ...before, ...after })) if ((after[k] || 0) !== (before[k] || 0)) delta[k] = (after[k] || 0) - (before[k] || 0);
  if (memory.deaths > deaths) { if (current) current.actions = []; } // ciò che c'era prima è perso
  else current?.actions.push({ name, args: params, ok, delta });

  history.push({ call, ok, result });
  while (history.length > config.historyLength) history.shift();
  for (const m of newMilestones(bot, memory.milestones)) {
    memory.milestones.push(m);
    replan = true;
    console.log(`🏆 Traguardo: ${m}`);
    log({ event: 'milestone', milestone: m, step: memory.steps + 1, at: Math.round((Date.now() - startedAt) / 1000) });
  }
  memory.steps++;
  save();
  log({ step: memory.steps, reason, call, ok, result, ...extra });
  return { ok, result };
}

process.on('SIGINT', () => { save(); process.exit(0); });
connect();

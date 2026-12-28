// Il giocatore finto: sta al posto della persona vera per allenare il compagno. Non è bravo apposta:
// cambia idea, si ferma, scava dove capita, attira i mostri e a volte scappa dalla parte sbagliata.
import pkg from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { isHostile } from './percezione.js';
const { goals, Movements } = pkg;

// tappa: lunghezza degli spostamenti; pausa: quanto spesso si ferma; ripensa: quanto spesso cambia direzione a metà strada;
// scava: quanto spesso scava; coraggio: salute sotto cui scappa; ritmo: tick tra due colpi; caccia: va a cercarsi i mostri
export const CHARACTERS = {
  prudente: { corre: false, tappa: [6, 16], pausa: 0.45, ripensa: 0.1, scava: 0.2, coraggio: 14, ritmo: 16, caccia: 5 },
  spericolato: { corre: true, tappa: [10, 28], pausa: 0.1, ripensa: 0.35, scava: 0.15, coraggio: 4, ritmo: 11, caccia: 14 },
  corridore: { corre: true, tappa: [25, 45], pausa: 0.08, ripensa: 0.2, scava: 0.05, coraggio: 10, ritmo: 14, caccia: 4 },
  scavatore: { corre: false, tappa: [5, 12], pausa: 0.2, ripensa: 0.1, scava: 0.7, coraggio: 8, ritmo: 14, caccia: 5 }
};

export function createPlayer(bot, character) {
  const c = CHARACTERS[character];
  let stop = false;
  const sleep = t => bot.waitForTicks(t);
  const between = ([a, b]) => a + Math.random() * (b - a);
  const far = p => bot.entity.position.distanceTo(p);
  const mob = r => bot.nearestEntity(e => e !== bot.entity && isHostile(e) && e.isValid && far(e.position) < r && Math.abs(e.position.y - bot.entity.position.y) < 4);
  const moves = new Movements(bot);
  moves.canDig = false;
  moves.allowSprinting = c.corre;
  moves.maxDropDown = 4;
  const digs = new Movements(bot);
  digs.allowSprinting = false;
  digs.dontCreateFlow = true;
  bot.pathfinder.tickTimeout = 10;
  bot.pathfinder.thinkTimeout = 4000;
  const done = { tappe: 0, scavi: 0, fughe: 0 };

  // Cammina finché arriva, cambia idea o spunta un mostro
  async function walk(goal, ms, m = moves) {
    const end = Date.now() + ms;
    const change = Math.random() < c.ripensa ? Date.now() + 1000 + Math.random() * 4000 : Infinity;
    let spot = bot.entity.position.clone(), still = Date.now();
    bot.pathfinder.setMovements(m);
    bot.pathfinder.setGoal(goal);
    try {
      while (!stop && bot.health > 0 && Date.now() < Math.min(end, change) && !goal.isEnd(bot.entity.position.floored()) && !mob(c.caccia)) {
        if (far(spot) > 0.5 || bot.targetDigBlock) { spot = bot.entity.position.clone(); still = Date.now(); }
        if (Date.now() - still > 3500) break;
        await sleep(3);
      }
    } finally { bot.pathfinder.setGoal(null); bot.clearControlStates(); }
  }
  async function fight(e) {
    const sword = bot.inventory.items().find(i => /_sword$/.test(i.name));
    if (sword) await bot.equip(sword, 'hand').catch(() => {});
    let wait = 0;
    for (let t = 0; t < 200 && !stop && e.isValid && bot.health > 0 && far(e.position) < 16; t++) {
      const scared = bot.health <= c.coraggio || (e.name === 'creeper' && far(e.position) < 3.5 && Math.random() < 0.7);
      const me = bot.entity.position, d = far(e.position);
      if (scared) { // scappa voltando le spalle, come viene
        if (!t || t % 20 === 0) done.fughe++;
        await bot.lookAt(me.plus(me.minus(e.position).scaled(5 / Math.max(0.5, d))).offset(0, 1.6, 0), true);
        if (d > 12) break;
      } else await bot.lookAt(e.position.offset(0, (e.height || 1.8) * 0.7, 0), true);
      bot.setControlState('forward', scared || d > 2.4);
      bot.setControlState('sprint', scared || (c.corre && d > 5));
      bot.setControlState('jump', !!bot.entity.isCollidedHorizontally);
      if (!scared && d < 3 && ++wait >= c.ritmo) { bot.attack(e); wait = 0; }
      await sleep(1);
    }
    bot.clearControlStates();
  }
  async function eat() {
    const f = bot.inventory.items().find(i => i.name === 'bread');
    if (!f || bot.food > 16) return;
    await bot.equip(f, 'hand').catch(() => {});
    bot.activateItem();
    for (let i = 0; i < 40 && !mob(4) && !stop; i++) await sleep(1);
    bot.deactivateItem();
  }
  // Una galleria in discesa o nella parete, lunga pochi blocchi
  async function tunnel() {
    done.scavi++;
    const pick = bot.inventory.items().find(i => /_pickaxe$/.test(i.name));
    if (pick) await bot.equip(pick, 'hand').catch(() => {});
    const a = Math.floor(Math.random() * 4) * Math.PI / 2, n = 4 + Math.random() * 6;
    const p = bot.entity.position.offset(Math.cos(a) * n, -Math.random() * n, Math.sin(a) * n).floored();
    await walk(new goals.GoalNear(p.x, p.y, p.z, 1), 25_000, digs);
  }

  return {
    done,
    stop() { stop = true; bot.pathfinder.setGoal(null); bot.clearControlStates(); },
    async play() {
      while (!stop) {
        try {
          if (bot.health <= 0 || !bot.entity) { await new Promise(r => setTimeout(r, 300)); continue; }
          const e = mob(c.caccia);
          if (e) { await fight(e); await sleep(1); continue; } // almeno un tick: se il mostro è già lontano finisce subito e il ciclo girerebbe a vuoto
          await eat();
          if (Math.random() < c.pausa) { // si guarda attorno
            for (let i = 0, n = 1 + Math.random() * 5; i < n && !stop && !mob(c.caccia); i++) { await bot.look(Math.random() * 2 * Math.PI, Math.random() - 0.5, false); await sleep(12); }
            continue;
          }
          if (Math.random() < c.scava) { await tunnel(); continue; }
          done.tappe++;
          const a = Math.random() * 2 * Math.PI, n = between(c.tappa), p = bot.entity.position;
          await walk(new goals.GoalNearXZ(p.x + Math.cos(a) * n, p.z + Math.sin(a) * n, 2), 15_000);
        } catch (err) { if (bot.gone) return; await new Promise(r => setTimeout(r, 200)); }
      }
    }
  };
}

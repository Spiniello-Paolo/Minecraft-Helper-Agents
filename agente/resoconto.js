// L'aggiornamento periodico in chat: cosa ha fatto un bot dall'ultimo messaggio, e un avviso se qualcosa non va
const NAMES = {
  wheat: 'grano', carrot: 'carote', potato: 'patate', beetroot: 'barbabietole', melon_slice: 'fette di anguria', melon: 'angurie', pumpkin: 'zucche', sugar_cane: 'canna da zucchero',
  beef: 'manzo', porkchop: 'maiale', mutton: 'montone', chicken: 'pollo', rabbit: 'coniglio', leather: 'pelle', feather: 'piume', egg: 'uova', white_wool: 'lana',
  coal: 'carbone', raw_iron: 'ferro', raw_gold: 'oro', raw_copper: 'rame', diamond: 'diamanti', emerald: 'smeraldi', redstone: 'redstone', lapis_lazuli: 'lapislazzuli', quartz: 'quarzo'
};
const CROPS = /^(wheat|carrot|potato|beetroot|melon_slice|melon|pumpkin|sugar_cane)$/;
const GOODS = /^(beef|porkchop|mutton|chicken|rabbit|leather|feather|\w*egg|\w+_wool)$/;
const ORES = /^(coal|raw_\w+|diamond|emerald|redstone|lapis_lazuli|quartz)$/;
export const fresh = () => ({ since: Date.now(), dug: 0, got: {}, kills: 0, deaths: 0, moved: 0, trouble: '' });
const join = l => (l.length > 1 ? `${l.slice(0, -1).join(', ')} e ${l.at(-1)}` : l[0]);
const listOf = (got, test) => Object.entries(got).filter(([n]) => test.test(n)).sort((a, b) => b[1] - a[1]).map(([n, k]) => `${k} ${NAMES[n] || n.replace(/_/g, ' ')}`);

// t: conteggi; state: { working, pos, tool } del momento
export function report(role, t, state) {
  const min = Math.max(1, Math.round((Date.now() - t.since) / 60_000));
  const span = min === 1 ? "nell'ultimo minuto" : `negli ultimi ${min} minuti`;
  let text, idle = false;
  if (role === 'minatore') {
    const ores = listOf(t.got, ORES);
    idle = !t.dug;
    text = `ho scavato ${t.dug} blocchi${ores.length ? ` e raccolto ${join(ores)}` : ', nessun minerale'} ${span}. Sono a ${state.pos}`;
  } else if (role === 'contadino') {
    const crops = listOf(t.got, CROPS);
    idle = !crops.length;
    text = crops.length ? `ho raccolto ${join(crops)} ${span}` : `nessun raccolto ${span}`;
    if (t.meal) text += `, e fatto ${t.meal} farina d'ossa`;
  } else if (role === 'magazziniere') text = t.moved ? `ho spostato ${Math.ceil(t.moved)} pile ${span}` : `niente da riordinare ${span}`;
  else if (role === 'allevatore') {
    const goods = listOf(t.got, GOODS);
    text = `${t.born ? `${t.born} cuccioli nati` : 'nessun cucciolo nato'}${t.culled ? `, ${t.culled} animali macellati` : ''}${t.cooked ? `, ${t.cooked} pezzi di carne cotti` : ''}${goods.length ? `, raccolto ${join(goods)}` : ''} ${span}`;
  } else text = `${t.kills} mostri morti vicino a me ${span}`;
  const alarms = [];
  if (t.deaths) alarms.push(`sono morto ${t.deaths} ${t.deaths > 1 ? 'volte' : 'volta'}${t.causes ? ` (${t.causes.join(', ')})` : ''}`);
  if (idle && min >= 5) alarms.push(role === 'minatore' ? 'non ho scavato niente' : 'controlla se il campo sta crescendo');
  if (role === 'minatore' && !state.tool) alarms.push('sono senza piccone');
  if (role === 'guardia' && !state.tool) alarms.push('sono senza spada');
  if (t.trouble) alarms.push(t.trouble);
  return `Update: ${text}.${alarms.length ? ` ATTENZIONE: ${alarms.join('; ')}.` : ''}`;
}

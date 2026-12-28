// Il ragionamento del magazziniere: che categoria ha ogni oggetto e in quale cassa deve stare. Qui non si muove niente.
const WOOD = '(oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|pale_oak|bamboo|crimson|warped)';
export const FLOWERS = 'dandelion|poppy|blue_orchid|allium|azure_bluet|\\w+_tulip|oxeye_daisy|cornflower|lily_of_the_valley|wither_rose|sunflower|lilac|rose_bush|peony|torchflower|wildflowers|pink_petals|\\w*eyeblossom|cactus_flower';
// La prima categoria che corrisponde vince
export const SHELVES = [
  ['attrezzi e armi', /_(sword|pickaxe|axe|shovel|hoe|spear|helmet|chestplate|leggings|boots|horse_armor|nautilus_armor|harness)$|^(bow|crossbow|trident|mace|shield|shears|flint_and_steel|fishing_rod|brush|spyglass|compass|recovery_compass|clock|elytra|arrow|spectral_arrow|tipped_arrow|totem_of_undying|saddle|lead|name_tag|\w*bucket|wolf_armor|firework_rocket|map|filled_map|bundle|\w+_bundle|\w+_smithing_template)$/],
  ['pozioni e incantesimi', /potion$|^(enchanted_book|experience_bottle|blaze_rod|blaze_powder|breeze_rod|nether_wart|brewing_stand|ghast_tear|magma_cream|fermented_spider_eye|glistering_melon_slice|glass_bottle|dragon_breath|enchanting_table|anvil|chipped_anvil|damaged_anvil|ender_pearl|ender_eye|book|bookshelf)$/],
  ['raccolto e semi', /_seeds$|^(wheat|carrot|potato|beetroot|pumpkin|carved_pumpkin|melon|melon_slice|sugar_cane|sugar|paper|cactus|cocoa_beans|kelp|dried_kelp_block|hay_block|egg|brown_egg|blue_egg|sweet_berries|glow_berries|bone_meal|composter|pitcher_pod|honeycomb|honey_block|honeycomb_block)$/],
  ['resti dei mostri', /^(rotten_flesh|bone|bone_block|string|cobweb|gunpowder|spider_eye|slime_ball|slime_block|phantom_membrane|leather|feather|rabbit_hide|rabbit_foot|ink_sac|glow_ink_sac|\w*scute|nautilus_shell|shulker_shell|prismarine_shard|prismarine_crystals|poisonous_potato|\w+_skull|\w+_head|nether_star|resin_clump)$/],
  ['cibo', 'FOOD'],
  ['minerali', /^raw_|_(ingot|nugget|ore)$|^(coal|charcoal|diamond|emerald|lapis_lazuli|quartz|amethyst_shard|echo_shard|ancient_debris|netherite_scrap|flint)$|^(iron|gold|copper|diamond|emerald|lapis|coal|netherite)_block$/],
  ['redstone', /^(redstone\w*|repeater|comparator|piston|sticky_piston|observer|hopper|dropper|dispenser|crafter|lever|tnt|daylight_detector|tripwire_hook|target|note_block|jukebox|lightning_rod)$|_(button|pressure_plate)$|rail$|minecart$/],
  ['casa e decorazioni', /torch$|lantern$|_(wool|carpet|bed|banner|candle|dye|glass|glass_pane|sign|pot|pottery_sherd|shulker_box|glazed_terracotta)$|^(candle|glass|glass_pane|furnace|blast_furnace|smoker|chest|trapped_chest|barrel|ender_chest|crafting_table|cartography_table|fletching_table|smithing_table|loom|stonecutter|grindstone|cauldron|campfire|soul_campfire|item_frame|glow_item_frame|painting|armor_stand|flower_pot|ladder|scaffolding|chain|iron_bars|bell|lectern|shulker_box|bricks?|music_disc_\w+)$/],
  ['terra e piante', new RegExp(`^(dirt|coarse_dirt|rooted_dirt|grass_block|podzol|mycelium|mud|packed_mud|clay|clay_ball|sand|red_sand|gravel|snow|snowball|snow_block|soul_sand|soul_soil|short_grass|tall_grass|fern|large_fern|\\w*bush|leaf_litter|vine|lily_pad|moss_\\w+|\\w*mushroom|seagrass|hanging_roots|${FLOWERS})$|_(sapling|leaves|propagule|roots|fungus|dry_grass|coral|coral_fan|coral_block)$`)],
  ['legno', new RegExp(`^(stripped_)?${WOOD}_|^(stick|bamboo|bowl)$`)],
  ['pietra', /stone|deepslate|granite|diorite|andesite|tuff|calcite|basalt|netherrack|nether_brick|obsidian|terracotta|concrete|brick|prismarine|purpur|quartz_|magma_block|glowstone|amethyst|sculk|ice$|copper/],
  ['altro', /./]
];
export function categoryOf(name, foods = {}) {
  for (const [cat, test] of SHELVES) if (test === 'FOOD' ? foods[name] : test.test(name)) return cat;
  return 'altro';
}

// Categorie che stanno bene vicine: più alto il numero, più conta tenerle accanto
const LIKE = [
  ['cibo', 'raccolto e semi', 2], ['raccolto e semi', 'terra e piante', 1], ['terra e piante', 'legno', 1], ['legno', 'casa e decorazioni', 1],
  ['legno', 'pietra', 1], ['casa e decorazioni', 'pietra', 1], ['pietra', 'minerali', 2], ['minerali', 'redstone', 1], ['minerali', 'attrezzi e armi', 1],
  ['attrezzi e armi', 'pozioni e incantesimi', 1], ['pozioni e incantesimi', 'resti dei mostri', 1], ['resti dei mostri', 'altro', 1]
];
const alike = (a, b) => (a === b ? 5 : LIKE.find(([x, y]) => (x === a && y === b) || (x === b && y === a))?.[2] || 0);
// Quanto sono lontane tra loro le casse simili: più basso, meglio è
const spot = key => key.split(',').map(Number);
export function spread(labels) {
  const all = [...labels];
  let sum = 0;
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
    const like = Math.max(...all[i][1].flatMap(a => all[j][1].map(b => alike(a, b))));
    if (like) { const [a, b] = [spot(all[i][0]), spot(all[j][0])]; sum += like * Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); }
  }
  return sum;
}
// Scambia le categorie tra due casse grandi uguali finché quelle simili si avvicinano. Un guadagno minimo non vale lo spostamento,
// e partendo da una stanza già sistemata non cambia più niente
function gatherAlike(labels, chests) {
  const list = [...chests].filter(c => labels.has(c.key)).sort((a, b) => (a.key < b.key ? -1 : 1));
  const swap = (a, b) => { const x = labels.get(a.key); labels.set(a.key, labels.get(b.key)); labels.set(b.key, x); };
  for (let turn = 0; turn < 50; turn++) {
    const now = spread(labels);
    let best = null, gain = 2;
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      if (list[i].size !== list[j].size) continue;
      swap(list[i], list[j]);
      const g = now - spread(labels);
      swap(list[i], list[j]);
      if (g > gain) { gain = g; best = [list[i], list[j]]; }
    }
    if (!best) return;
    swap(...best);
  }
}

const slotsOf = i => Math.ceil(i.count / i.stack);
const dist = (a, b) => Math.hypot(a.pos.x - b.pos.x, a.pos.y - b.pos.y, a.pos.z - b.pos.z);
// Giro del magazziniere: elenco di stanze [x, y, z]. Due punti vicini sono la stessa stanza
// Quanto sono lontane due stanze: l'altezza conta il triplo, perché una può stare sopra l'altra
export const apart = (p, q) => Math.hypot(p[0] - q[0], 3 * (p[1] - q[1]), p[2] - q[2]);
// La stanza dove portare la roba: la più vicina entro 48 blocchi, ma non le casse di un allevatore o di un campo, che sono loro
export const depotFor = (rooms, from, pens = [], min = 0) => rooms.filter(p => !pens.some(q => Math.abs(p[1] - q[1]) < 3 && Math.hypot(p[0] - q[0], p[2] - q[2]) <= 12))
  .map(p => [Math.hypot(p[0] - from[0], p[1] - from[1], p[2] - from[2]), p]).filter(([d]) => d >= min && d < 48).sort((a, b) => a[0] - b[0])[0]?.[1] || null;
export const addStop = (list, p) => (list.some(q => apart(p, q) <= 6) ? null : [...list, p]);
// La posizione nell'elenco della stanza più vicina al punto dato, -1 se non ce n'è
export const findStop = (list, p) => {
  const best = list.map((q, i) => [apart(p, q), i]).sort((a, b) => a[0] - b[0])[0];
  return best && best[0] <= 8 ? best[1] : -1;
};

// chests: [{ key, pos, size, items: [{ name, count, stack }] }]; saved: { key: categoria } dell'ultima volta; carried: oggetti in mano al bot
// Restituisce labels (cassa -> categorie) e allowed (oggetto -> casse in cui può stare)
export function planShelves(chests, saved = {}, carried = [], foods = {}) {
  const total = new Map();
  for (const i of [...chests.flatMap(c => c.items), ...carried]) { const t = total.get(i.name) || { name: i.name, count: 0, stack: i.stack }; t.count += i.count; total.set(i.name, t); }
  const need = {};
  for (const t of total.values()) { t.cat = categoryOf(t.name, foods); t.slots = slotsOf(t); need[t.cat] = (need[t.cat] || 0) + t.slots; }
  const byKey = new Map(chests.map(c => [c.key, c]));
  const labels = new Map(); // cassa -> [categorie]
  const mine = cat => chests.filter(c => labels.get(c.key)?.includes(cat));
  const room = cat => mine(cat).reduce((s, c) => s + c.size, 0);
  const inside = (c, cat) => c.items.filter(i => categoryOf(i.name, foods) === cat).length;
  const cats = Object.keys(need).sort((a, b) => need[b] - need[a] || (a < b ? -1 : 1)); // a parità decide il nome: l'ordine non deve dipendere da cosa ha in mano
  // Le scelte già fatte restano, così il giocatore ritrova le cose dove le ha viste
  const old = Object.fromEntries(Object.entries(saved).map(([k, v]) => [k, [v].flat()])); // [principale, ...ospiti]
  for (const [key, [cat]] of Object.entries(old)) if (byKey.has(key) && need[cat]) labels.set(key, [cat]);
  const claim = cat => {
    const near = mine(cat)[0];
    const free = chests.filter(c => !labels.has(c.key));
    const best = free.sort((a, b) => inside(b, cat) - inside(a, cat) || (near ? dist(a, near) - dist(b, near) : a.items.length - b.items.length))[0];
    if (best) labels.set(best.key, [cat]);
    return !!best;
  };
  const tight = cat => room(cat) * 0.9 < need[cat];
  for (const cat of cats) if (!mine(cat).length) claim(cat);
  for (const cat of cats) while (tight(cat) && claim(cat));
  // Più categorie che casse: quelle rimaste senza dividono la cassa con più spazio
  for (const cat of cats.filter(k => !mine(k).length)) {
    const load = c => labels.get(c.key).reduce((s, k) => s + need[k] / mine(k).length, 0);
    const c = chests.find(c => labels.has(c.key) && old[c.key]?.slice(1).includes(cat) && c.size - load(c) >= need[cat])
      || chests.filter(c => labels.has(c.key)).sort((a, b) => (b.size - load(b)) - (a.size - load(a)))[0];
    if (c) labels.get(c.key).push(cat);
  }
  // Dentro la categoria ogni oggetto ha la sua cassa: quella dove ce n'è già di più, se ci sta tutto
  const pack = () => {
    const used = new Map(chests.map(c => [c.key, 0]));
    const allowed = new Map();
    const extra = []; // quello che non sta nelle casse della sua categoria
    let split = null; // categoria di un oggetto diviso in due casse che in una vuota starebbe tutto insieme
    for (const t of [...total.values()].sort((a, b) => b.slots - a.slots || (a.name < b.name ? -1 : 1))) {
      const amount = c => c.items.filter(i => i.name === t.name).reduce((s, i) => s + i.count, 0);
      const list = mine(t.cat).sort((a, b) => amount(b) - amount(a) || used.get(a.key) - used.get(b.key));
      let rest = t.slots;
      const out = [];
      const whole = list.find(c => c.size - used.get(c.key) >= rest);
      if (!whole && chests.some(c => !labels.has(c.key) && c.size >= t.slots)) split ||= t.cat;
      for (const c of whole ? [whole] : list) {
        const n = Math.min(rest, c.size - used.get(c.key));
        if (n <= 0) continue;
        used.set(c.key, used.get(c.key) + n);
        out.push(c.key);
        if (!(rest -= n)) break;
      }
      allowed.set(t.name, out);
      if (rest > 0) extra.push({ t, rest });
    }
    return { used, allowed, extra, split };
  };
  gatherAlike(labels, chests);
  let done = pack();
  for (let k = 0; k < chests.length && done.split && claim(done.split); k++) { gatherAlike(labels, chests); done = pack(); }
  const { used, allowed, extra } = done;
  // L'eccedenza va dove c'è posto, tutta insieme se possibile: prima dove ce n'è già, poi nella cassa più libera
  for (const { t, rest: over } of extra) {
    let rest = over;
    const amount = c => c.items.filter(i => i.name === t.name).reduce((s, i) => s + i.count, 0);
    const free = c => c.size - used.get(c.key);
    const list = chests.filter(c => !allowed.get(t.name).includes(c.key) && free(c) > 0).sort((a, b) => (free(b) >= rest) - (free(a) >= rest) || amount(b) - amount(a) || free(b) - free(a) || (a.key < b.key ? -1 : 1));
    for (const c of list) {
      const n = Math.min(rest, free(c));
      used.set(c.key, used.get(c.key) + n);
      allowed.get(t.name).push(c.key);
      if (!(rest -= n)) break;
    }
  }
  return { labels, allowed, need };
}
// Ordine dentro la cassa: oggetti simili vicini (iron_ingot accanto a gold_ingot)
export const shelfOrder = (a, b) => { const k = n => n.split('_').reverse().join('_'); return k(a.name) < k(b.name) ? -1 : k(a.name) > k(b.name) ? 1 : b.count - a.count; };
// In ordine: niente buchi, niente pile divise per niente, nomi in fila
export const isSorted = items => items.every((i, k) => i.slot === k && (!k || (shelfOrder({ ...items[k - 1], count: 0 }, { ...i, count: 0 }) <= 0 && (items[k - 1].name !== i.name || items[k - 1].count === i.stack || i.odd))));

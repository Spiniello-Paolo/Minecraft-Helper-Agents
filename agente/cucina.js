// Cucina e dispensa dell'allevatore: cosa va in quale forno e in quale cassa. Qui non si muove niente, così si può provare con i test.
export const COOKED = { beef: 'cooked_beef', porkchop: 'cooked_porkchop', mutton: 'cooked_mutton', chicken: 'cooked_chicken', rabbit: 'cooked_rabbit' };
export const isRaw = n => n in COOKED;
export const FUEL = { coal: 8, charcoal: 8, coal_block: 80 }; // quanti pezzi cuoce uno

// ovens: [{ key, input: { name, count } | null, fuel: { name, count } | null, lit }]; have: { nome: quanti } tra carne cruda e carbone
// Restituisce cosa aggiungere in ogni forno: [{ key, kind, n, fuel, k }]. Un forno senza fuoco e senza carbone non riceve carne
export function planOvens(ovens, have) {
  const left = { ...have }, out = [];
  const cold = o => !o.lit && !o.fuel;
  const coal = () => Object.keys(FUEL).find(n => left[n] > 0);
  // Prima quelli già avviati con la stessa carne, poi i vuoti
  const order = [...ovens].sort((a, b) => !!b.input - !!a.input);
  order.forEach((o, i) => {
    const free = order.slice(i).filter(x => !x.input).length;
    const kind = o.input ? o.input.name : Object.keys(left).filter(n => isRaw(n) && left[n] > 0).sort((a, b) => left[b] - left[a] || (a < b ? -1 : 1))[0];
    if (!kind || !(left[kind] > 0)) return;
    // Con più tipi di carne che forni liberi, ogni tipo prende un forno; altrimenti si divide
    const kinds = Object.keys(left).filter(n => isRaw(n) && left[n] > 0).length;
    const share = o.input ? left[kind] : Math.ceil(left[kind] / Math.max(1, free - kinds + 1));
    const n = Math.min(64 - (o.input?.count || 0), share);
    if (n <= 0) return;
    let fuel = null, k = 0;
    if (cold(o)) {
      fuel = coal();
      if (!fuel) return;
      k = Math.min(left[fuel], 64, Math.ceil(((o.input?.count || 0) + n) / FUEL[fuel]));
      left[fuel] -= k;
    }
    left[kind] -= n;
    out.push({ key: o.key, kind, n, fuel, k });
  });
  return out;
}

// Le famiglie: roba della stessa famiglia sta nella stessa cassa
export const family = n => (isRaw(n) || /^cooked_/.test(n) ? 'carne' : /_wool$|^(leather|feather|rabbit_hide|rabbit_foot)$|egg$/.test(n) ? 'materiali'
  : /^(wheat|carrot|potato|beetroot|\w+_seeds)$/.test(n) ? 'mangime' : /_(sword|axe|helmet|chestplate|leggings|boots)$|^shield$/.test(n) ? 'attrezzi' : 'altro');

// chests: [{ key, size, items: [{ name, count }] }]. In quale cassa va questo oggetto, dalla migliore: dove c'è già lui,
// dove c'è la sua famiglia, una vuota, quella con più posto. Le casse piene non ci sono
export function shelves(name, chests, stack = 64) {
  const room = c => c.items.length < c.size || c.items.some(i => i.name === name && i.count < stack);
  const rank = c => (c.items.some(i => i.name === name) ? 0 : c.items.some(i => family(i.name) === family(name)) ? 1 : !c.items.length ? 2 : 3);
  return chests.filter(room).sort((a, b) => rank(a) - rank(b) || (b.size - b.items.length) - (a.size - a.items.length));
}

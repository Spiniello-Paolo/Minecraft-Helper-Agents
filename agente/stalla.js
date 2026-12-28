// Il ragionamento dell'allevatore: chi nutrire e chi macellare. Qui non si muove niente, così si può provare con i test.
export const DIET = {
  cow: ['wheat'], mooshroom: ['wheat'], sheep: ['wheat'], goat: ['wheat'],
  pig: ['carrot', 'potato', 'beetroot'],
  chicken: ['wheat_seeds', 'beetroot_seeds', 'pumpkin_seeds', 'melon_seeds'],
  rabbit: ['carrot', 'dandelion']
};
export const KINDS = { cow: 'mucche', mooshroom: 'mucche fungo', sheep: 'pecore', goat: 'capre', pig: 'maiali', chicken: 'galline', rabbit: 'conigli' };

export const ONE = { cow: 'mucca', mooshroom: 'mucca fungo', sheep: 'pecora', goat: 'capra', pig: 'maiale', chicken: 'gallina', rabbit: 'coniglio' };

// animals: [{ id, kind, baby, named, ready }] dentro il recinto; ready: può accoppiarsi adesso; max: quanti per specie
// Si fanno riprodurre finché sono meno di max. Quando gli adulti arrivano a max se ne tiene una parte (part, di norma metà), mai meno di quattro:
// mai i cuccioli, mai quelli con un nome
export function planHerd(animals, max, part = 0.5) {
  const feed = [], cull = [], alone = [];
  for (const kind of [...new Set(animals.map(a => a.kind))].sort()) {
    const all = animals.filter(a => a.kind === kind), adults = all.filter(a => !a.baby);
    if (adults.length >= max) {
      const keep = Math.max(4, Math.ceil(max * part));
      cull.push(...adults.filter(a => !a.named).slice(0, Math.max(0, adults.length - keep)));
      continue;
    }
    if (all.length === 1) alone.push(kind);
    const pairs = Math.min(max - all.length, Math.floor(adults.filter(a => a.ready).length / 2));
    if (pairs > 0) feed.push(...adults.filter(a => a.ready).slice(0, pairs * 2));
  }
  return { feed, cull, alone };
}

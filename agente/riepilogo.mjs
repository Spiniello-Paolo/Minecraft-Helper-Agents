// Allenamento lungo con riepilogo: node agente/riepilogo.mjs [minuti] [spegni]
// Alla fine archivia i dati, scrive i risultati in cima a DA-VEDERE.md e, con "spegni", spegne il PC dopo 10 minuti
import { spawnSync, execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
const here = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(here, 'dati', 'mestieri');
const DOC = path.join(here, '..', 'DA-VEDERE.md');
const minutes = process.argv[2] || '180';
const begun = new Date();
const run = spawnSync(process.execPath, [path.join(here, 'notte.js'), minutes], { stdio: 'inherit', env: process.env });
const read = f => { try { return fs.readFileSync(path.join(DATA, f), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
const eps = read('episodi.jsonl').filter(e => new Date(e.time) >= begun);
const avg = l => (l.length ? (l.reduce((a, b) => a + b, 0) / l.length).toFixed(1).replace('.', ',') : '-');
const tally = l => Object.entries(l.reduce((m, x) => ({ ...m, [x]: (m[x] || 0) + 1 }), {})).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} (${n})`).join(', ') || 'nessuna';
const clock = d => d.toLocaleString('it-IT', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
let t = `## Allenamento automatico, da ${clock(begun)} a ${clock(new Date())}\n\n${run.status === 0 ? 'Finito regolarmente.' : `Finito con un errore (codice ${run.status}): vedi i file schermo-*.txt.`}\n\n|Mestiere|Prove valide|Non valide|Prove con morti|Punteggio medio|Primo terzo|Ultimo terzo|\n|-|-|-|-|-|-|-|\n`;
for (const role of ['minatore', 'contadino', 'guardia', 'compagno']) {
  const all = eps.filter(e => e.role === role), ok = all.filter(e => e.score !== null), s = ok.map(e => e.score), k = Math.ceil(s.length / 3);
  t += `|${role}|${ok.length}|${all.length - ok.length}|${ok.filter(e => e.died).length}|${avg(s)}|${avg(s.slice(0, k))}|${avg(s.slice(-k))}|\n`;
}
t += '\n**Cause di morte**\n\n';
for (const role of ['minatore', 'contadino', 'guardia', 'compagno']) t += `* ${role}: ${tally(eps.filter(e => e.role === role && e.died).flatMap(e => e.info?.cause || [e.info?.causa || 'sconosciuta']))}\n`;
const g = eps.filter(e => e.role === 'guardia' && e.score !== null).map(e => e.info);
if (g.length) t += `\n**Guardie, medie per prova di squadra:** uccisioni ${avg(g.map(i => i.uccisioni.reduce((a, b) => a + b, 0)))}, pasti ${avg(g.map(i => i.pasti.reduce((a, b) => a + b, 0)))}, blocchi della casa distrutti ${avg(g.map(i => i.casa))}, creeper esplosi vicino a un compagno ${avg(g.map(i => i.creeper.compagni))}, abitante morto in ${g.filter(i => i.abitante === 'morto').length} prove su ${g.length}.\n`;
const c = eps.filter(e => e.role === 'contadino' && e.score !== null).map(e => e.info);
if (c.length) t += `\n**Contadini, medie per prova:** raccolti ${avg(c.map(i => i.harvested || 0))}, zucche e meloni ${avg(c.map(i => i.frutti || 0))}, farina d'ossa ${avg(c.map(i => i.farina || 0))}, recinto chiuso in ${c.filter(i => i.closed).length} prove su ${c.length}.\n`;
const h = eps.filter(e => e.role === 'compagno' && e.score !== null).map(e => e.info);
if (h.length) t += `\n**Compagni, medie per prova:** tempo entro 9 blocchi ${avg(h.map(i => i.vicino * 100))}%, danni alla persona ${avg(h.map(i => i.dannoPersona))}, persona morta ${avg(h.map(i => i.mortiPersona))} volte, creeper esplosi vicino a lei ${avg(h.map(i => i.creeper.compagni))}.\n`;
const errs = tally(eps.filter(e => e.score === null).map(e => `${e.role}: ${e.error}`));
if (errs !== 'nessuna') t += `\n**Prove non valide:** ${errs}\n`;
t += '\n**Strategie migliori**\n\n';
for (const role of ['minatore', 'contadino', 'guardia', 'compagno']) try {
  const l = JSON.parse(fs.readFileSync(path.join(DATA, `strategie-${role}.json`), 'utf8')).filter(v => v.tries >= 3).sort((a, b) => b.sum / b.tries - a.sum / a.tries)[0];
  if (l) t += `* ${role}: #${l.id}, media ${avg([l.sum / l.tries])} su ${l.tries} prove, \`${JSON.stringify(l.genes)}\`\n`;
} catch { /* nessuna */ }
const box = path.join(DATA, `allenamento-${begun.toISOString().slice(0, 16).replace(/[:T]/g, '-')}`);
fs.mkdirSync(path.join(box, 'codice'), { recursive: true });
for (const f of fs.readdirSync(DATA)) if (/\.(jsonl?|md|txt)$/.test(f)) fs.copyFileSync(path.join(DATA, f), path.join(box, f));
for (const f of fs.readdirSync(here)) if (/\.m?js$/.test(f)) fs.copyFileSync(path.join(here, f), path.join(box, 'codice', f));
t += `\nDati completi in \`agente/dati/mestieri/${path.basename(box)}\`.\n\n`;
const doc = fs.readFileSync(DOC, 'utf8'), at = doc.indexOf('\n## ');
fs.writeFileSync(DOC, doc.slice(0, at + 1) + t + doc.slice(at + 1));
console.log(t);
if (process.argv[3] === 'spegni') execSync('shutdown /s /t 600 /c "Allenamento dei bot finito: il PC si spegne tra 10 minuti. Per annullare: shutdown /a"');

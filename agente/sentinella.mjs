// Sorveglia il programma principale da un thread a parte: se resta bloccato più di 3 secondi scrive in quale punto del codice si trova
import { Worker, isMainThread, workerData } from 'worker_threads';
import { Session } from 'inspector';
import fs from 'fs';
import { fileURLToPath } from 'url';

export function watchFreeze(file) {
  const beat = new Int32Array(new SharedArrayBuffer(4));
  setInterval(() => Atomics.add(beat, 0, 1), 500).unref();
  const w = new Worker(fileURLToPath(import.meta.url), { workerData: { beat, file, pid: process.pid } });
  w.on('error', () => {});
  w.unref();
}

if (!isMainThread && workerData?.beat) {
  const { beat, file, pid } = workerData;
  let last = -1, since = Date.now(), notes = 0, busy = false;
  const session = new Session();
  session.connectToMainThread();
  const post = (m, p) => new Promise((ok, no) => session.post(m, p, (e, r) => (e ? no(e) : ok(r))));
  const write = t => fs.appendFileSync(file, `${new Date().toLocaleTimeString('it-IT')} [${pid}] ${t}\n`);
  session.on('Debugger.paused', async ({ params }) => {
    try {
      let text = `BLOCCATO da ${((Date.now() - since) / 1000).toFixed(0)} s`;
      for (const f of params.callFrames.slice(0, 14)) {
        text += `\n    ${f.functionName || '(anonima)'} ${f.url.split(/[\\/]/).slice(-3).join('/')}:${f.location.lineNumber + 1}`;
        for (const s of f.scopeChain.filter(s => s.type === 'local' || s.type === 'block').slice(0, 2)) {
          const { result } = await post('Runtime.getProperties', { objectId: s.object.objectId, ownProperties: true, generatePreview: true });
          text += ` {${result.slice(0, 14).map(p => `${p.name}=${p.value?.value ?? p.value?.preview?.properties?.map(q => `${q.name}:${q.value}`).join(',') ?? p.value?.type}`).join('; ').slice(0, 420)}}`;
        }
      }
      write(text);
    } catch (e) { write(`sentinella: ${e.message}`); }
    await post('Debugger.resume').catch(() => {});
    await post('Debugger.disable').catch(() => {});
    busy = false;
  });
  setInterval(async () => {
    const now = Atomics.load(beat, 0);
    if (now !== last) { last = now; since = Date.now(); return; }
    if (busy || notes > 12 || Date.now() - since < 3000) return;
    busy = true; notes++;
    try { await post('Debugger.enable'); await post('Debugger.pause'); } catch (e) { write(`sentinella: ${e.message}`); busy = false; }
  }, 1000);
}

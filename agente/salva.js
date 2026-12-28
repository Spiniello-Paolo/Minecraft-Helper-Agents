import fs from 'fs';

// Scrive tutto o niente. Su Windows l'antivirus può bloccare il file per un attimo: riprova.
export function saveJson(file, data) {
  const text = JSON.stringify(data, null, 2);
  fs.writeFileSync(`${file}.tmp`, text);
  for (let i = 0; i < 40; i++) {
    try { return fs.renameSync(`${file}.tmp`, file); } catch (e) {
      if (!/EPERM|EBUSY|EACCES/.test(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  fs.writeFileSync(file, text);
}

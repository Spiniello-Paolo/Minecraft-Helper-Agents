// Come si leggono gli ordini in chat: uguale per la centrale e per i bot
import { GENES } from './strategie.js';

const plain = w => (w || '').toLowerCase().replace(/[^a-z]/g, '');

// "minatore 2 scava 1 2 - 3" -> ['minatore2', 'scava', '1', '2', '-3']
export function readOrder(text) {
  const words = text.trim().replace(/-\s+(?=\d)/g, '-').split(/\s+/);
  if (words.length === 2 && GENES[plain(words[1])] && !GENES[plain(words[0])]) words.reverse(); // "stop contadino"
  if (words.length === 2 && plain(words[1]) === 'tutti') words.reverse(); // "update tutti"
  words[0] = words[0].toLowerCase().replace(/[^a-z0-9]/g, '');
  // il numero staccato è il secondo bot, non una coordinata: "guardia 2 64 -60 5" invece sono le coordinate della guardia
  const numeric = words.slice(1).filter(w => /^-?\d+([.,]\d*)?[,;]?$/.test(w)).length;
  const size = Number(words.at(-1)); // per la guardia il quarto numero è la mezza larghezza della casa: negativo o enorme non lo è
  const place = numeric === words.length - 1 && (numeric === 3 || (numeric === 4 && words[0] === 'guardia' && size >= 1 && size <= 32));
  if (GENES[words[0]] && /^[1-9]$/.test(words[1] || '') && !place) words.splice(0, 2, words[0] + words[1]);
  return words;
}

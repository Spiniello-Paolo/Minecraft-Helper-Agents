import { config } from './config.js';

async function request(model, system, user, { tools, format, maxTokens }) {
  const res = await fetch(`${config.ollamaUrl}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      ...(tools ? { tools } : {}),
      ...(format ? { format } : {}),
      stream: false, think: false, keep_alive: '30m',
      // senza num_ctx Ollama può troncare il prompt in silenzio
      options: { num_ctx: config.contextTokens, temperature: 0.4, num_predict: maxTokens }
    }),
    signal: AbortSignal.timeout(180_000)
  }).catch(e => {
    if (e.name === 'TimeoutError') throw new Error('Ollama non ha risposto entro 3 minuti');
    throw new Error(`Ollama non raggiungibile su ${config.ollamaUrl}: avvialo (basta il comando "ollama list")`);
  });
  if (!res.ok) throw new Error(`Ollama HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  return { message: data.message || {}, usage: { input: data.prompt_eval_count || 0, output: data.eval_count || 0 } };
}

// Giocatore: sceglie UNA azione. Restituisce { name, args, usage }.
export async function chooseAction(system, user, tools) {
  const { message, usage } = await request(config.playerModel, system, user, { tools, maxTokens: 500 });
  const call = message.tool_calls?.[0]?.function; // se ne propone diverse, eseguiamo solo la prima
  if (call) return { name: call.name, args: call.arguments || {}, usage };
  return forceAction(system, user, tools, usage);
}

// Se il giocatore si perde a ragionare a parole, si ripete la domanda con una risposta
// vincolata: Ollama può produrre solo il JSON di uno strumento esistente.
export async function forceAction(system, user, tools, spent = { input: 0, output: 0 }) {
  const fns = tools.map(t => t.function);
  const format = {
    anyOf: fns.map(f => ({
      type: 'object',
      properties: { tool: { type: 'string', enum: [f.name] }, args: f.parameters },
      required: ['tool', 'args']
    }))
  };
  const list = fns.map(f => `- ${f.name}(${Object.keys(f.parameters.properties || {}).join(', ')}): ${f.description}`).join('\n');
  const ask = `${user}\n\nTOOLS\n${list}\n\nDecide now, without explanations. Answer only with JSON: {"tool": name, "args": {...}}`;
  const { message, usage } = await request(config.playerModel, system, ask, { format, maxTokens: 300 });
  const total = { input: spent.input + usage.input, output: spent.output + usage.output };
  try {
    const { tool, args } = JSON.parse(message.content);
    if (!fns.some(f => f.name === tool)) throw new Error();
    return { name: tool, args: args || {}, usage: total };
  } catch {
    throw new Error(`Il modello non ha scelto un'azione: "${(message.content || '').slice(0, 150)}"`);
  }
}

// Pianificatore: scrive un piano breve ed eventualmente una lezione. Restituisce { plan, lesson, usage }.
// think resta spento: con il ragionamento Qwen 9B usa tutti i token (70 s) e restituisce un piano vuoto.
export async function makePlan(system, user) {
  const { message, usage } = await request(config.plannerModel, system, user, { maxTokens: 700 });
  const text = (message.content || '').trim();
  const lesson = text.match(/^\W*LESSON\W+(.+)$/im)?.[1].replace(/\*/g, '').trim().slice(0, 200) || '';
  const plan = text.replace(/^\W*LESSON\W+.*$/im, '').trim();
  if (!plan) throw new Error('piano vuoto');
  return { plan: plan.slice(0, 1200), lesson, usage };
}

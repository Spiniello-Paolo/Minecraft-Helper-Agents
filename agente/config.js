// Tutto si può cambiare qui oppure con variabili d'ambiente.
// I modelli girano solo in locale con Ollama: nessun servizio a pagamento, nessuna chiave.
const env = process.env;

export const config = {
  // --- Minecraft ---
  host: env.MC_HOST || 'localhost',
  port: Number(env.MC_PORT || 25565),
  username: env.MC_USER || 'Agente',
  version: env.MC_VERSION || false, // false = rileva da solo

  // --- Modelli (Ollama) ---
  ollamaUrl: (env.OLLAMA_URL || 'http://localhost:11434').replace(/\/$/, ''),
  // giocatore: sceglie ogni azione, senza ragionare a lungo
  playerModel: env.PLAYER_MODEL || 'qwen3.5:9b',
  // pianificatore: guarda più avanti e viene chiamato di rado. PLANNER_MODEL=off lo spegne.
  // Conviene lo stesso modello del giocatore: in 8 GB non ce ne stanno due insieme.
  plannerModel: env.PLANNER_MODEL === 'off' ? null : env.PLANNER_MODEL || 'qwen3.5:9b',
  planEvery: Number(env.PLAN_EVERY || 15), // azioni tra un piano e l'altro
  contextTokens: Number(env.LLM_CTX || 8192),

  // --- Esperimento ---
  goal: env.GOAL ||
    'Beat Minecraft by defeating the Ender Dragon, starting from nothing. Get there step by step: wood, stone and iron tools, food, armor, diamonds, then the Nether and the End.',
  maxMinutes: Number(env.MAX_MINUTES || 0), // 0 = senza limite
  maxSteps: Number(env.MAX_STEPS || 0), // 0 = senza limite
  historyLength: 12
};

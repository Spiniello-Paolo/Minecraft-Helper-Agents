// Dove stanno le cose fuori dal progetto
import os from 'os';
import path from 'path';

// La cartella di Minecraft: mondi salvati, registri del gioco
export const MINECRAFT = process.platform === 'win32' ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), '.minecraft')
  : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support', 'minecraft')
    : path.join(os.homedir(), '.minecraft');
export const SAVES = path.join(MINECRAFT, 'saves');
// Il server per allenamento e simulazioni: server.jar ed eula.txt. Fuori dal progetto, così una pulizia di git non cancella i mondi
export const SERVER = process.env.SERVER_DIR || path.join(MINECRAFT, 'server-bot');

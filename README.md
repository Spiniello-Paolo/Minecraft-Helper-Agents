**English** · [Italiano](README.it.md)

# Minecraft Helper Agents

Bots that work on their own in a Minecraft world and take orders in chat. They run locally on [mineflayer](https://github.com/PrismarineJS/mineflayer): no paid services, no API keys.

Chat orders, bot messages and code comments are in Italian. The table below explains every order.

| Bot | Chat name | What it does |
|---|---|---|
| **Miner** | `minatore` | Digs tunnels, collects and smelts ores, crafts its own pickaxes, throws away excess stone debris. Avoids lava lakes and stalagmites and remembers where it stopped |
| **Farmer** | `contadino` | Harvests and replants a fenced field, clears weeds and flowers, balances the crops, uses the composter |
| **Breeder** | `allevatore` | Works inside a closed pen: feeds pairs so they breed, and when a species gets crowded butchers some adults. Never babies or named animals. Takes feed from the farmer's chests, cooks the meat in the smokers and furnaces it can reach from the pen, and sorts everything into the chests there |
| **Storekeeper** | `magazziniere` | Tidies the chests of a room: one category per chest, stacks merged and sorted |
| **Guard** | `guardia` | Defends a spot or a house from mobs, and recovers its gear after dying |
| **Companion** | `compagno` | Follows a player, fights alongside them, places torches, warns about lava, creepers and ores |

## Requirements

- Node.js 22 or later
- Minecraft Java 1.21.11 and a world that accepts players without an account (a LAN world in offline mode, or a server with `online-mode=false`)
- Commands allowed for guests ("Allow Cheats"): the bots use `/tp` and `/spawnpoint`. Without them they walk

> A server with `online-mode=false` lets anyone join under any name. Use it only locally or with friends.

## Getting started

```
npm install
npm run bot
```

On Windows you can double-click `avvia-bot.bat` instead. This window reads the chat from the game log, so run it on the PC that hosts the world. With Lunar Client the port is found automatically; otherwise set `MC_PORT`.

Then place a chest with some tools where a bot should work, and write in the game chat, for example, `contadino 120 70 45`.

## Chat orders

These work for every bot. `contadino` is just the example.

| Order | Effect |
|---|---|
| `contadino 120 70 45` | The bot joins, appears there, sets its spawn point and uses the nearest chest |
| `contadino qui` | Same, at your position |
| `contadino torna` | Goes back to the last place it worked in |
| `contadino stop` / `lavora` / `esci` | Stop / resume / store everything in the chest and leave |
| `contadino update` | Reports what it has done. It also does this every 15 minutes |
| `tutti stop` / `lavora` / `esci` / `update` | Same, for all bots in the world |

Orders for a single bot:

| Order | Effect |
|---|---|
| `minatore2 scava 120 40 45` | A second miner: same base and chests as the first, but it digs at that spot and teleports back and forth. `scava qui` uses your position. Any bot can have a second one this way: `guardia2`, `minatore3`... |
| `minatore torna` | While digging: come back to base |
| `guardia 120 70 45 5` | Defend a house about 10 blocks wide (5 on each side of the centre) |
| `guardia attacca Name` / `guardia pace Name` | Add a player to its enemies / remove them |
| `compagno torna` / `segui` | Go back to its spot, take its gear and come to you / follow you from where it is |
| `guardia impara` / `impara no` / `impara si` | Show what it is learning while you play / turn it off / on |
| `allevatore massimo 20` | How many animals of each species to keep at most (16 if not set). When adults reach it, it keeps half |
| `magazziniere elenco` | List which category is in which chest |
| `magazziniere giro add 120 40 45` / `giro remove 120 40 45` | Add a chest room to its round / remove it. `qui` instead of the coordinates uses your position |
| `magazziniere giro start` / `giro stop` / `giro` | Tidy every room of the round, one after the other, again every 5 minutes / stop / list the rooms |

## Training

The guard, companion, farmer and miner have numeric parameters (when to retreat, at what distance to strike, how often to check the field) that are tuned by many trials on a separate server, keeping variants of the best strategies. The results are in `agente/dati/mestieri/strategie-*.json`. In a real world the bots use the best strategy and do not change it.

```
npm run palestra     one training server
npm run notte        long training on several servers
npm run simula -- x y z       guard and companion at night, on a copy of the last world played
```

These need the official Minecraft server. Download it from [minecraft.net](https://www.minecraft.net/download/server), put `server.jar` in a `server-bot` folder inside `.minecraft` (on Windows `%APPDATA%\.minecraft\server-bot`), run it once and accept the EULA in `eula.txt`. To use another folder, set `SERVER_DIR`. You do not need this server just to use the bots.

To train guards around your own house, close the game and run `notte` with the environment variable `CASA=1`. It uses the last place you sent a guard to, on a copy of the world with every torch removed.

For `simula`, `x y z` is the spot to defend: pick one near a chest with a sword and armour. The original world is only read.

## Code layout

| File | Contents |
|---|---|
| `agente/centrale.js` | Listens to the chat and starts the bots |
| `agente/lavora.js` | One bot in a real world: orders, deaths, returning |
| `agente/ruoli.js` | What each job can do: movement, chests, digging, farming, fighting |
| `agente/magazzino.js` | How the storekeeper assigns items to chests |
| `agente/resoconto.js` | The chat reports |
| `agente/percorsi.js` | Where worlds and the server are |
| `agente/palestra.js`, `notte.js`, `strategie.js` | Training |
| `agente/simula.js` | Trials on a copy of a world |
| `agente/index.js`, `giocatore.js`, `llm.js`, `squadra.js` | A separate experiment: a local language model (Ollama) playing by itself |

## Contributing

`npm test` runs the tests. Notes for anyone changing the code, including coding assistants, are in [AGENTS.md](AGENTS.md); changes are listed in [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE)

# Istruzioni per chi modifica questo progetto

Bot Minecraft (Node.js, ESM, mineflayer + mineflayer-pathfinder) per Minecraft Java 1.21.11. Codice, commenti e messaggi sono in italiano semplice; i nomi delle funzioni in inglese.

## Dove sta cosa

* `agente/centrale.js`: legge la chat dal registro del gioco e avvia un processo `lavora.js` per ogni bot chiamato.
* `agente/lavora.js`: un bot nel mondo vero. Ordini, teletrasporto e rinascita, morti, uscita, conteggi per gli aggiornamenti.
* `agente/ruoli.js`: `createWorker(bot, opzioni)` con tutti i mestieri: `mine`, `farm`, `tidyUp`, `guard`, `companion`, `ranch`. `KIT` = attrezzatura per mestiere.
* `agente/magazzino.js`: piano del magazziniere, senza dipendenze dal gioco. È coperto dai test.
* `agente/stalla.js`: quali animali nutrire e quali macellare, senza dipendenze dal gioco. Il lavoro nel recinto è `ranch` in `ruoli.js`.
* `agente/cucina.js`: cosa cuocere in quale forno e in quale cassa mettere ogni cosa, senza dipendenze dal gioco.
* `agente/resoconto.js`: testo degli aggiornamenti.
* `agente/ordini.js`: come si legge un ordine in chat, uguale per centrale e bot.
* `agente/vivo.js`: apprendimento durante il gioco; quello che ha imparato ogni bot è in `dati/mestieri/vivo-<bot>.json`.
* `agente/copia.js`: copie dei mondi veri (solo lettura) e repliche dei dintorni di una casa. `CASA=1 npm run notte` allena le guardie lì, senza torce.
* `agente/palestra.js`, `notte.js`, `strategie.js`: allenamento; `giocatore.js` è la persona finta seguita dal compagno. `agente/simula.js`: prova su una copia di un mondo.
* `agente/index.js`, `llm.js`, `abilita.js`, `libreria.js`, `squadra.js`, `allena.js`: esperimento separato con un modello locale (Ollama).

## Regole

* Tutto gratuito e locale: nessun servizio a pagamento.
* Codice modulare: deve funzionare in qualunque mondo. Mai coordinate, nomi di giocatori o disposizioni di un mondo scritti nel codice; le decisioni stanno in moduli senza dipendenze dal gioco, con i test.
* I bot non partono mai da soli: solo con un ordine in chat.
* Mai allenare o provare in un mondo vero: usare `npm run simula`, che lavora su una copia. Unica eccezione, voluta dall'utente: `vivo.js`, che ritocca un parametro alla volta di un passo, dentro i limiti di `LIVE`. Non allargare quei limiti senza chiedere.
* Prima di uscire un bot posa tutto nella sua cassa. Dopo una morte riparte dal suo posto.
* Ogni mestiere nuovo ha un resoconto in `resoconto.js` e una riga nel README.
* In un mondo vero un bot raccoglie e agisce subito: le soglie ottimizzate in allenamento da fuori sembrano guasti.

## Verifiche

`npm test` e `node --check` sul file modificato. Il codice nuovo si carica facendo uscire e rientrare il bot (`X esci`, `X torna`); `centrale.js` va riavviata solo se cambia lei o l'elenco dei mestieri.

## Trappole già incontrate

* Con una cassa aperta `bot.inventory` non si aggiorna: contare da sé gli oggetti presi.
* `/data get` e la posizione a video sono più affidabili di quello che dice il bot quando sembra bloccato.
* Nei dati della 1.21.11 i minerali hanno un materiale sbagliato: `createWorker` lo corregge, altrimenti lo scavo dura 6 volte tanto.
* A mezz'aria si scava 5 volte più piano. Uno scavo interrotto dal server può restare in attesa per sempre: `bot.dig` ha un limite di tempo.
* Ogni `createWorker` registra dei riflessi (`hook`): chiamare `dispose()` prima di crearne un altro.
* Il pathfinder controlla quanto è alto un salto, non dove si atterra: vedi `getLandingBlock` per le stalagmiti.
* Ogni ciclo di un bot deve aspettare almeno un tick a giro: un'azione che finisce subito, ripetuta senza pause, blocca tutto il processo senza dare errori.
* Senza piccone le tappe del ritorno falliscono: per questo il minatore si fabbrica i picconi e ha il teletrasporto di riserva (`warp`).
* Un piano che dipende da cosa ha in mano il bot può cambiare idea all'infinito: gli spareggi vanno decisi sul nome.
* Blocchi piazzati subito dopo aver cambiato oggetto in mano possono essere rifiutati: attendere qualche tick.
- Espulsioni `chat_validation_failed`: la libreria perdeva il conto dei messaggi firmati dei giocatori quando mandava un comando. `lavora.js` manda i comandi da sé (`bot.chat` ridefinita): non usare `_client.chat` per i comandi.
* Il pietrisco in eccesso non va in cassa: il minatore lo butta in galleria e appena prima di uscire (`RUBBLE`, `throwRubble`), tenendone un po' per tappare la lava. Gli oggetti buttati si possono riprendere dopo un paio di secondi se si resta fermi lì.
* Nel campo si tolgono erbacce e fiori: l'elenco dei fiori è `FLOWERS` in `magazzino.js` e serve sia al magazziniere sia al contadino.

## Rami e versioni

`main` funziona sempre. Una modifica = un ramo breve (`minatore/…`, `fix/…`), poi si unisce in `main`. Versioni `0.x.0` per le novità e `0.x.y` per le correzioni: aggiornare `CHANGELOG.md`, poi `npm version minor` (o `patch`) e `git push --follow-tags`.


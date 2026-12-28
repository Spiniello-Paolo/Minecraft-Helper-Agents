[English](README.md) · **Italiano**

# Minecraft Helper Agents

Bot che lavorano da soli in un mondo Minecraft e rispondono agli ordini in chat. Girano in locale con [mineflayer](https://github.com/PrismarineJS/mineflayer): niente servizi a pagamento, niente chiavi.

|Bot|Cosa fa|
|-|-|
|**Minatore**|Scava gallerie, raccoglie i minerali, li cuoce nelle fornaci, si fabbrica i picconi e butta il pietrisco in eccesso. Evita laghi di lava e stalagmiti e ricorda dov'era arrivato|
|**Contadino**|Raccoglie e ripianta il campo dentro il recinto, toglie erbacce e fiori, alterna le colture, usa il composter|
|**Allevatore**|Sta dentro un recinto chiuso: dà da mangiare alle coppie per farle riprodurre e, quando una specie è numerosa, macella alcuni adulti. Mai i cuccioli o gli animali con un nome. Prende il mangime dalle casse del contadino, cuoce la carne negli affumicatoi e nelle fornaci che tocca dal recinto e smista tutto nelle casse lì accanto|
|**Magazziniere**|Riordina le casse di una stanza: una categoria per cassa, pile unite e in fila|
|**Guardia**|Difende un punto o una casa dai mostri|
|**Compagno**|Segue un giocatore, lo difende, mette torce, avvisa di lava, creeper e minerali|

## Cosa serve

* Node.js 22 o più recente
* Minecraft Java 1.21.11, con un mondo che accetta giocatori senza account (LAN aperta in modalità offline, oppure un server con `online-mode=false`)
* Comandi permessi agli ospiti ("Allow Cheats"): i bot usano `/tp` e `/spawnpoint`. Senza, ci vanno a piedi

> Un server con `online-mode=false` fa entrare chiunque con qualunque nome: usalo solo in locale o tra amici.

## Avvio

```
npm install
npm run bot
```

Su Windows basta un doppio clic su `avvia-bot.bat`. La finestra legge la chat dal registro del gioco, quindi va aperta sul PC che ospita il mondo. La porta viene trovata da sola con Lunar Client; altrimenti va indicata con la variabile `MC\_PORT`.

## Ordini in chat

|Ordine|Effetto|
|-|-|
|`contadino 120 70 45`|Il bot entra, compare lì, ci fissa la rinascita e usa la cassa più vicina|
|`contadino qui`|Come sopra, dove si trova chi scrive|
|`contadino torna`|Torna all'ultimo posto in cui ha lavorato|
|`contadino stop` / `lavora` / `esci`|Si ferma / riparte / posa tutto nella cassa ed esce|
|`contadino update`|Dice cosa ha fatto. Lo fa comunque ogni 15 minuti|
|`minatore2 scava 120 40 45`|Un secondo minatore: stessa base e stesse casse del primo, ma scava in quel punto e fa avanti e indietro con il teletrasporto. `scava qui` usa la tua posizione. Vale per tutti i bot: `guardia2`, `minatore3`...|
|`minatore torna`|Se sta scavando, rientra alla base|
|`guardia 120 70 45 5`|Difende una casa larga circa 10 blocchi (5 per lato dal centro)|
|`guardia attacca Nome` / `pace Nome`|Aggiunge o toglie un giocatore dai nemici|
|`compagno torna` / `segui`|Torna al suo posto, prende la sua roba e viene da te / ti segue da dove si trova|
|`guardia impara` / `impara no` / `impara si`|Dice cosa sta imparando mentre giochi / lo spegne / lo riaccende|
|`allevatore massimo 20`|Quanti animali tenere al massimo per ogni specie (16 se non lo dici). Quando gli adulti ci arrivano ne tiene metà|
|`magazziniere elenco`|Dice quale categoria sta in quale cassa|
|`magazziniere giro add 120 40 45` / `giro remove 120 40 45`|Aggiunge o toglie una stanza dal giro. `qui` al posto delle coordinate usa la tua posizione|
|`magazziniere giro start` / `giro stop` / `giro`|Riordina tutte le stanze del giro, una dopo l'altra, e ricomincia ogni 5 minuti / si ferma / elenca le stanze|
|`tutti stop` / `lavora` / `esci` / `update`|Vale per tutti i bot presenti|

Gli stessi ordini valgono per ogni mestiere. Ogni bot prende gli attrezzi dalle casse vicine al suo posto.

## Allenamento

Guardia, contadino, minatore e compagno hanno dei parametri (quando ritirarsi, a che distanza colpire, quanto spesso controllare il campo...) che si regolano da soli: tante prove su un server a parte, con varianti delle strategie migliori. I risultati sono in `agente/dati/mestieri/strategie-\*.json`. Nel mondo vero i bot usano la strategia migliore e non la cambiano.

```
npm run palestra     una palestra sola
npm run notte        allenamento lungo su più server
npm run simula -- x y z       guardia e compagno di notte, su una copia dell'ultimo mondo giocato
```

Serve il server ufficiale di Minecraft: scaricalo da [minecraft.net](https://www.minecraft.net/download/server), metti `server.jar` nella cartella `server-bot` dentro `.minecraft` (su Windows `%APPDATA%\.minecraft\server-bot`), avvialo una volta e accetta la EULA in `eula.txt`. Per usare un'altra cartella: variabile `SERVER_DIR`. Per i soli bot in chat questo server non serve.

Per allenare le guardie attorno alla tua casa, chiudi il gioco e lancia `notte` con la variabile d'ambiente `CASA=1`. Usa l'ultimo posto dove hai mandato una guardia, in una copia del mondo senza torce.

Per `simula`, `x y z` è il posto da difendere: scegline uno vicino a una cassa con spada e armatura. Il mondo originale viene solo letto.

## Com'è fatto

|File|Contenuto|
|-|-|
|`agente/centrale.js`|Ascolta la chat e fa entrare i bot|
|`agente/lavora.js`|Un bot nel mondo vero: ordini, morti, rientri|
|`agente/ruoli.js`|Cosa sanno fare i mestieri: movimento, casse, scavo, campo, combattimento|
|`agente/magazzino.js`|Come il magazziniere divide gli oggetti tra le casse|
|`agente/resoconto.js`|Gli aggiornamenti in chat|
|`agente/palestra.js`, `notte.js`, `strategie.js`|Allenamento|
|`agente/simula.js`|Prova su una copia di un mondo|
|`agente/index.js`, `giocatore.js`, `llm.js`, `squadra.js`|Esperimento separato: un modello linguistico locale (Ollama) che gioca da solo|

## Modifiche

`npm test` esegue i test. Le istruzioni per chi modifica il codice, anche con un assistente, sono in [AGENTS.md](AGENTS.md); le novità in [CHANGELOG.md](CHANGELOG.md).


## Licenza

[MIT](LICENSE)

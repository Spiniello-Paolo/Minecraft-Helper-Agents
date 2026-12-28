# Novità

## 0.2.1

- Nuove strategie: guardia allenata attorno a una casa vera senza torce, e prima strategia allenata per il compagno
- Tutti i bot: fermi sott'acqua con poca aria nuotano verso l'alto invece di annegare
- Guardia: controlla di avere davvero addosso armatura e spada dopo averle prese dalla cassa, e se mancano riprova
- Compagno: con la folla addosso e nessuna via libera non può più bloccare il programma
- Allenamento: il giocatore finto non si incanta più davanti a un mostro lontano, e una palestra ferma viene riavviata da sola
- Allenamento: ondate regolabili (`ONDA`), stesse persone per ogni strategia del compagno, prove senza armatura scartate, uccisioni contate nella prova giusta

## 0.2.0

- Minatore: butta in galleria il pietrisco in eccesso, tenendone un po' per tappare la lava, così non riempie le casse
- Contadino: toglie dal campo anche i fiori, non solo le erbacce
- I bot non vengono più cacciati dal server (`chat_validation_failed`) quando parlano dopo un comando
- Minatore: se non c'è una strada non conta più la tappa come scavata, così non salta i rami laterali
- Guardia: usa la cassa accanto al suo posto, sullo stesso piano, e non quella dentro casa
- Più bot dello stesso mestiere: `minatore2` (o `minatore 2`), `guardia2`... ognuno con il suo posto
- Minatore: `scava x y z` o `scava qui` per scavare lontano dalla base, per esempio in alto per il carbone
- Minatore: nel mondo vero lascia stare il rame, che gli portava via quasi tutto il tempo (`genes.evita` in `lavora.js`)
- Magazziniere: `giro add/remove x y z`, `giro start`, `giro stop` per riordinare più stanze da solo
- Contadino: quando le casse del campo sono piene porta il raccolto nella stanza del magazziniere più vicina
- Contadino: con un banco da lavoro nel campo (per esempio sotto una cassa) trasforma il grano in balle di fieno e le fette in angurie intere
- Nuovo mestiere: allevatore. Fa riprodurre gli animali di un recinto e ne macella alcuni quando sono troppi
- L'allevatore porta armatura, spada e scudo, prende il mangime dal contadino, cuoce la carne e la smista nelle casse del suo recinto
- Anche l'allevatore impara giocando: quanti adulti tenere e quanto cibo dare ai cuccioli. Il numero massimo resta a chi gioca
- I bot imparano anche mentre giochi: un ritocco piccolo alla volta, tenuto solo se va chiaramente meglio (`impara`, `impara no`)
- Magazziniere: in un campo o in una stalla usa tutte le casse che si toccano da dentro, anche lontane tra loro, e lascia stare quelle fuori dalla staccionata; due stanze una sopra l'altra sono diverse
- Contadino: lascia nelle casse un po' di semi, che servono alle galline
- Allenamento: con `CASA=1` le guardie si allenano attorno alla tua casa, in una copia del mondo senza torce
- Magazziniere: un oggetto non finisce in due casse se ne basta una
- Magazziniere: le casse di cose simili stanno vicine (cibo e raccolto, pietra e minerali...)
- Contadino: due contadini nello stesso campo si dividono le file
- Le coordinate con uno spazio dopo il meno (`- 61`) ora si capiscono
- Contadino: in un campo grande dedica quattro file a zucche e meloni, se trova i semi nella cassa; prende anche patate e barbabietole, non solo le carote
- Contadino: in un campo grande ogni fila ha una coltura sola e tutte hanno lo stesso spazio; a una coltura nuova fa posto subito
- Compagno: sale in barca con te se c'è un posto libero, e scende quando scendi
- Compagno: richiamato torna al suo posto, prende la sua roba e ti raggiunge da solo, senza `compagno segui`; dopo una morte si riarma e torna a riprendere la roba caduta
- Compagno: se passi in spettatore ti aspetta, invece di teletrasportarsi da te in volo o dentro la roccia

## 0.1.0

Prima versione pubblica.

- Minatore, contadino, magazziniere, guardia e compagno, con ordini in chat
- Aggiornamento in chat ogni 15 minuti, con avviso quando qualcosa non va
- Palestra per regolare le strategie e simulazione su una copia di un mondo vero

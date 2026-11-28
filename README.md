# Stampanti Skip Tap (programma per il PC)

Ponte di stampa locale per **Skip Tap**: stampa scontrini e comande in modo
silenzioso su stampanti termiche, direttamente dal browser, senza dialog di
stampa e senza cloud.

Si chiama **Stampanti Skip Tap**, come l'app per il tablet Android, e si comporta allo stesso
modo (stessi passi, stesse parole). Nei testi si dice «PC».

## Un codice per il locale (come si collega)

1. Admin → Stampanti → **«Collega il tablet o il PC»**: compare un codice di 10 caratteri.
2. Sul PC si apre `http://localhost:9100/collega` (o lo chiede la finestra al primo avvio) e si
   scrive il codice. La pagina dice **«Collegato a <locale>»**, poi
   **«Trovate N stampanti: dagli un nome nell'admin»**.
3. Su ogni stampante delle comande nuova (mai sulla fiscale, mai su una «forse fiscale», solo
   su una stampante che risponde davvero) esce UNA volta un foglietto grande **«STAMPANTE N»**
   con sotto «Dalle un nome nell'admin di Skip Tap › Stampanti». Lo stesso numero è nell'admin.
4. Nell'admin si dà il nome (Cucina, Bar…): il programma chiede l'elenco all'avvio, ogni 60
   secondi e dopo ogni ricerca, e da lì quella stampante riceve le comande.
5. Il codice del locale vale per tutto (scontrini fiscali compresi). Se l'admin scollega il PC
   (o ne collega un altro) il programma si ferma, dimentica il codice e le stampanti venute dal
   locale, e la pagina dice **«Scollegato dall'admin: scrivi un codice nuovo»**.

Il codice di UNA stampante (il modo di prima) funziona ancora; le stampanti collegate così restano.
Contratto in rete: skip-tap-flow `docs/modules/stampanti-ponte-del-locale.md`.

Dalla v2.1.0 fa anche due cose da solo, senza browser aperti:

- **comande dalla coda Skip Tap**: chiede al server le comande di ogni
  stampante collegata, le stampa e conferma (vedi «Coda Skip Tap»);
- **scontrini fiscali** del modulo Cassa sulla stampante fiscale del locale
  (Custom / ITAL Retail PR2), con annullo, chiusura, cassetto e preconto
  (vedi «Stampante fiscale»). **Spenta** finché non si fa la prova sul posto.

Gira come piccolo server su `http://localhost:9100`. La dashboard Skip Tap, dal
browser sullo stesso PC del locale, gli invia i job di stampa. Solo il bridge —
che sta sulla **LAN del locale** — può raggiungere una stampante con IP privato:
per questo non passa dal cloud.

```
  Browser (dashboard Skip Tap)
        │  POST http://localhost:9100/print  { content: "<html>…", printer }
        ▼
  Print Bridge (questo programma, sul PC del locale)
        │  ESC/POS
        ▼
  Stampante termica  (Wi-Fi / Ethernet / USB)
```

## Compatibilità

**Trasporti** (come il bridge raggiunge la stampante, campo `interface`):

| Interface              | Tecnologia                         | Note |
|------------------------|------------------------------------|------|
| `tcp://IP:9100`        | Rete LAN / Wi-Fi (raw socket 9100) | **Consigliato.** Ogni termica con Ethernet o Wi-Fi. Robusto, con retry. |
| `printer:NOME`         | Stampante di sistema (CUPS/Windows)| Richiede il driver nativo opzionale (`@thiagoelg/node-printer`). |
| `/dev/usb/lp0`, `COM3` | Device raw                         | Scrittura diretta sul device. |

**Marche** (`brand`): `epson`, `generic`, `star`, `tanca`, `daruma`, `brother`.
La maggior parte delle termiche cinesi/no-brand sono compatibili `epson` o `generic`.

**Larghezza carta** (`width`): `58` mm (32 colonne) o `80` mm (48 colonne).

**Code page** (`codepage`): `pc858` (default, € + accenti latini), `wpc1252`,
`iso8859_15`, `pc850`, `pc437`.

**Cassetto** (`openCashDrawer`): apre il cassetto a fine scontrino, se pilotato
dalla stampante.

La dashboard scopre dinamicamente le opzioni supportate via `GET /capabilities`,
quindi UI e bridge restano sempre allineati.

## Installazione

Il bridge si installa come **servizio persistente**: parte da solo all'accensione
e si riavvia se si blocca. Non va tenuto aperto a mano.

**macOS / Linux**
```bash
curl -fsSL https://raw.githubusercontent.com/saxolino/skip-tap-print-bridge/main/install.sh | bash
```
(macOS → LaunchAgent launchd · Linux → systemd `--user` con linger)

**Windows** (PowerShell, non serve come amministratore)
```powershell
irm https://raw.githubusercontent.com/saxolino/skip-tap-print-bridge/main/install-windows.ps1 | iex
```
(Scheduled Task all'avvio + riavvio automatico)

Prerequisito: [Node.js LTS](https://nodejs.org). Al primo avvio il bridge cerca
da solo le stampanti in rete e USB e le pre-configura.

## API

| Metodo | Endpoint              | Descrizione |
|--------|-----------------------|-------------|
| GET    | `/health`             | Stato + versione + `systemPrinting` (driver disponibile). |
| GET    | `/capabilities`       | Marche, code page, larghezze supportate + default. |
| GET    | `/printers`           | Stampanti configurate con stato online/offline. |
| GET    | `/discover`           | Scansione rete (porta 9100) + stampanti di sistema. |
| POST   | `/configure`          | Aggiunge una stampante (`name`, `interface`, `brand`, `width`, `codepage`, `openCashDrawer`). |
| DELETE | `/configure/:name`    | Rimuove una stampante. |
| POST   | `/print`              | Stampa uno scontrino HTML (`{ content, printer?, type:"html" }`). |
| POST   | `/print-test/:name`   | Stampa una ricevuta di prova (accenti, €, larghezza, marca). |
| GET    | `/skiptap`            | Stato dei cicli (comande e fiscale); i codici non si mostrano mai. |
| POST   | `/skiptap`            | Collega una stampante alla sua coda: `{ stampante, indirizzo, sostituisci? }`, intestazione `X-Codice-Ponte`. |
| GET    | `/collega`            | Pagina per collegare una stampante col codice breve dell'admin (solo da questo PC). |
| POST   | `/collega`            | `{ stampante, codice, sostituisci? }`: scambia il codice e collega (solo dalla pagina). |
| DELETE | `/skiptap/:stampante` | Scollega (stessa intestazione). |

## Coda Skip Tap (comande)

1. Nell'admin Skip Tap → Stampanti: «Aggiungi stampante», tipo **Stampante su un PC**, poi
   «Collega»: compare un **codice di 10 caratteri** («K7Q2 M9XD 3P», senza 0/O/1/I/L), che
   vale 10 minuti e una volta sola.
2. Sul PC del ponte apri **http://localhost:9100/collega**, scegli la stampante e scrivi il
   codice (minuscolo o maiuscolo, con o senza spazi). Se il ponte è partito a mano in una
   finestra (il file .bat su Windows, `start.sh`) e nessuna stampante è collegata, il codice
   lo chiede anche lì. Il ponte lo scambia con la edge `stampanti-abbina` e salva l'indirizzo
   di sempre in `locale.json`.
3. Da lì il ponte chiede ogni 3 secondi le comande di quella stampante, le stampa e conferma.

Il modo di prima resta: copiare l'indirizzo lungo dall'admin («Usa l'indirizzo lungo») e
mandarlo con `POST http://localhost:9100/skiptap` `{ "stampante": "Cucina", "indirizzo": "…" }`
e l'intestazione `X-Codice-Ponte: <codice del ponte>` (8 caratteri, scritto nel registro al suo
avvio e in `locale.json`).

La pagina `/collega` risponde solo a sé stessa su questo PC: Host `localhost` o `127.0.0.1`
(un sito che si fa risolvere su 127.0.0.1 riceve 403) e, dal browser, Origin uguale a quella
della pagina (la guardia lascia passare l'origine propria solo lì; un altro sito, anche la
dashboard, riceve 403). Non chiede il codice del ponte: la prova è il codice breve dell'admin.
Prima di spendere il codice controlla da qui stampante, «Sostituisci il collegamento di prima»
e forma; manda UNA richiesta (se la risposta si perde: «Nuovo codice» nell'admin); accetta solo
un indirizzo di un server Skip Tap; dopo 5 codici sbagliati aspetta un minuto (il server conta
anche per rete e per codice: 5 sbagliati sullo stesso codice lo annullano).

Protezioni delle rotte `/skiptap`: rispondono solo ai siti della dashboard (`skiptap.com`, altri
in `locale.json` → `originiDashboard`), accettano solo il server Skip Tap di produzione (altri in
`serverAmmessi`), non sostituiscono un collegamento senza `"sostituisci": true`, 5 codici
sbagliati = un minuto di attesa. Le rotte di sempre (`/print`, `/configure`…) sono come prima.

Cosa fa il ciclo (`src/comande/ciclo.js`): a stampante spenta non chiede niente (ogni richiesta
consuma un tentativo sul server; una stampante che ha risposto non si ridomanda per 30 s); riprova la stampa due volte dentro i 90 secondi; scrive l'esito
su `dati/giornale.json` **prima** di confermarlo, così una comanda stampata e riconsegnata perché
la conferma si è persa non esce due volte; con il server giù aspetta sempre di più (fino a 60 s).
Carta e coperchio: prima e dopo ogni comanda il ponte fa la domanda di stato ESC/POS (`DLE EOT`)
sulla 9100. Carta finita o coperchio aperto = la comanda torna in coda col motivo («Carta finita»,
visibile nella coda dell'admin) e il ponte non ne chiede altre finché non è a posto; finita durante
la stampa = la comanda si rifà. Una stampante che non risponde alla domanda (alcune Star, quelle di
sistema o USB) si stampa come prima: lì una comanda senza carta risulta ancora stampata.

## Stampante fiscale (modulo Cassa)

Il ponte prende dal server (edge `cassa-ponte`, stesso codice di una stampante «Stampante su un
PC» del locale) gli scontrini già incassati dalla cassa e i comandi (annullo, chiusura
giornaliera, cassetto, preconto), li fa sulla stampante fiscale e scrive il numero.

- **Driver**: `src/fiscale/custom/` per la famiglia Custom (ITAL Retail PR2, Custom K3…) col
  servizio web XML (`POST http://<ip>/xml/printer.htm`). Altre marche: un driver nuovo con gli
  stessi metodi in `src/fiscale/driver.js`.
- **Uno scontrino esce una volta sola**: prima di mandarlo il ponte legge l'ultimo documento
  della stampante e lo scrive sul server; se la risposta si perde lo rilegge e decide (uscito,
  non uscito, o «incerto»: si ferma e una persona guarda la carta); senza poter leggere
  l'ultimo documento non stampa; l'esito va sul giornale prima del server.
- **Uno alla volta**: il server non ridà mai uno scontrino preso da poco (presa viva), neanche
  allo stesso ponte: dopo un riavvio a metà scontrino si aspetta al massimo 3 minuti.
- **Fermo di sicurezza**: se dopo uno scontrino la stampante dice un totale diverso da quello
  della cassa, il ponte lo registra e si ferma. Per ripartire, dopo aver corretto il profilo:
  togliere la voce `fiscale:fermo` da `dati/giornale.json` e riavviare.
- **Ricerca**: all'avvio, ogni 6 ore e quando una stampante non risponde cerca in rete (porte
  9100 e 80). Riconosce la Custom con domande che non stampano, ed è certa solo con una
  risposta Custom vera; una pagina con la password o un servizio che risponde a tutto restano
  un'ipotesi: nel rapporto sì, ma mai scelta come fiscale né tolta dalle comande. Una fiscale
  certa non viene mai usata per le comande. Lo dice al server (indirizzi, porte, modelli, MAC; della matricola solo le
  ultime 4 cifre).
  - **Fiscale a un altro indirizzo**: il ponte NON si sposta da solo (chiunque nella rete può
    rispondere con la stessa matricola). Lo propone al server e continua sull'indirizzo di prima;
    una persona conferma dalla cassa (funzione `cassa_ponte_conferma_cambio`); allora il server
    non dà lavoro, il ponte ricontrolla la matricola al nuovo indirizzo e si sposta fra un lavoro
    e l'altro, mai con uno scontrino in volo.
  - **Stampante delle comande a un altro indirizzo**: automatico, ma solo se per 3 ricerche di
    fila in almeno 2 minuti l'indirizzo di prima non risponde e lo stesso MAC sta allo stesso
    indirizzo nuovo; il cambio va nel registro e al server PRIMA di salvarlo.

### NON verificato: prova sul posto prima di accendere

Niente del driver è stato provato su una PR2 vera: le fonti pubbliche
(lyancoder/fiscal-printer e DeusAcc/rt-fiscale, MIT; i fatti del protocollo da
Andry018/IlMondoDelRisparmio, MPL) non sono d'accordo tra loro. Tutti i punti aperti stanno in
**`src/fiscale/custom/profilo.js`** con la scelta più prudente e l'alternativa accanto, e si
correggono in `locale.json` → `fiscale.profilo` senza toccare il codice. I test (`npm test`)
usano una PR2 finta che legge **lo stesso profilo**: provano che il driver fa quello che dice il
profilo, non che il profilo sia giusto.

Con un tecnico e la stampante in modalità prova (o con documenti da annullare subito):

1. `queryPrinterStatus` con e senza la matricola (accesso), **con RistorAndro acceso**: il
   servizio web risponde? convive con RistorAndro?
2. `getInfo` e `getVatTotalsOnDemand`: matricola, chiusure fatte, ultimo documento e totale
   (senza ultimo documento il ponte non stampa).
3. Uno scontrino da 0,01 € (un reparto di prova): formato degli importi (`importi`), quantità
   (`quantita`), descrizione (`descrizioneMax`, accenti), `paymentType` dei pagamenti, nomi dei
   campi della risposta (`campi`), `endFiscalReceipt` o `…Cut`.
4. Annullo di quello scontrino (data a 6 o 8 cifre), chiusura giornaliera, cassetto, preconto.
5. Carta finita, coperchio aperto, stampante spenta durante uno scontrino, cavo staccato dopo
   l'invio: lo scontrino non deve uscire due volte.

Solo dopo: `locale.json` → `"fiscale": { "attivo": true, … }`.

## Configurazione

Si configura tutto dalla **dashboard Skip Tap → Stampanti**. Il file `config.json`
(generato automaticamente) contiene porta e stampanti. Vedi `config.sample.json`
per lo schema completo dei campi.

## Sviluppo

```bash
npm install
npm test          # renderer e profili, poi coda, rotte, fiscale (PR2 finta) e ricerca
npm run dev       # avvio con --watch
```

Architettura dei moduli (niente monoliti):

- `printerProfiles.js` — mappe marca/codepage/larghezza + default e fallback.
- `printerFactory.js`  — costruisce `ThermalPrinter` dal config (trasporto + driver).
- `renderer.js`        — HTML scontrino → blocchi strutturati (testo/colonne/QR/separatori).
- `escposRender.js`    — blocchi → comandi ESC/POS.
- `printer.js`         — orchestrazione job: raggiungibilità, taglio, cassetto, retry.
- `scanner.js`         — discovery rete + stampanti di sistema.
- `config.js`          — load/save + normalizzazione config.
- `server.js`          — API HTTP.
- `ponte/`             — coda Skip Tap: avvio, giornale su disco, `locale.json`, cliente HTTP, rotte `/skiptap`,
  pagina `/collega` e codice breve (`abbina.js`, `paginaCollega.js`, `primoAvvio.js`).
- `comande/`           — ciclo delle comande e traduzione dei blocchi del server.
- `fiscale/`           — ciclo fiscale, verifica dopo una risposta persa, driver (`custom/`: profilo, XML, trasporto).
- `scoperta/`          — ricerca in rete, riconoscimento delle fiscali, ARP, stampanti ritrovate.

`config.json` è nel repository e non ha segreti; `locale.json` (codici delle stampanti,
matricola) e `dati/` (giornale) sono fuori da git.

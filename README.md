# Skip Tap Print Bridge

Ponte di stampa locale per **Skip Tap**: stampa scontrini e comande in modo
silenzioso su stampanti termiche, direttamente dal browser, senza dialog di
stampa e senza cloud.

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

## Configurazione

Si configura tutto dalla **dashboard Skip Tap → Stampanti**. Il file `config.json`
(generato automaticamente) contiene porta e stampanti. Vedi `config.sample.json`
per lo schema completo dei campi.

## Sviluppo

```bash
npm install
npm test          # test dei moduli puri (renderer + profili)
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

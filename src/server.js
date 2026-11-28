const { creaApp } = require("./app");
const { loadConfig, saveConfig, normalizePrinter, configDir } = require("./config");
const { printHtml, printBlocks, isReachable, printTest, checkPrinter } = require("./printer");
const { discoverAll } = require("./scanner");
const { SUPPORTED } = require("./printerProfiles");
const { systemTransportAvailable } = require("./printerFactory");
const { avviaPonte } = require("./ponte/avvio");
const { proteggiProcesso } = require("./ponte/processo");
const { creaScoperta } = require("./scoperta/avvio");
const { cercaInRete } = require("./scoperta/rete");
const { riconosciFiscale } = require("./scoperta/fiscale");
const { tabellaArp } = require("./scoperta/arp");
const { creaClienteSkipTap } = require("./ponte/skiptap");
const { statoCartaPerCfg, chiediStatoCarta } = require("./comande/statoCarta");
const { creaSincro } = require("./ponte/sincro");
const { creaAbbina, creaScambio } = require("./ponte/abbina");
const { chiediCodiceAlPrimoAvvio } = require("./ponte/primoAvvio");

const VERSION = "2.1.0";
const config = loadConfig();
let ponte = null;

// Errori mai gestiti: scritti, il ponte resta acceso (vedi ponte/processo.js).
proteggiProcesso(process);

let scoperta = null;
let sincro = null;

// Collegare questo PC col codice dell'admin: dalla pagina /collega e, al primo
// avvio in una finestra, dal terminale (ponte/abbina.js). Col codice del
// locale: subito elenco delle stampanti e ricerca in rete.
const collegaConCodice = creaAbbina({
  ponte: () => ponte,
  stampanti: () => config.printers,
  scambia: creaScambio(),
  dopoPonte: async () => {
    if (sincro) await sincro.giro();
    if (scoperta) await scoperta.giro();
  },
});

// Tutte le rotte locali, con la guardia (solo la dashboard Skip Tap; codice del
// ponte per i cambi): vedi app.js.
const app = creaApp({
  collegaConCodice,
  ultimaRicerca: () => (scoperta ? scoperta.ultimaRicerca() : null),
  config,
  saveConfig,
  normalizePrinter,
  ponte: () => ponte,
  printHtml,
  printTest,
  checkPrinter,
  discoverAll,
  systemTransportAvailable,
  SUPPORTED,
  versione: VERSION,
});

// ---------------------------------------------------------------------------
// Coda Skip Tap (comande dal server, scontrini fiscali): vedi src/ponte/.
// ---------------------------------------------------------------------------
function accendiPonte() {
  try {
    ponte = avviaPonte({
      config,
      cartella: configDir(),
      stampa: (blocchi, cfg) => printBlocks(blocchi, cfg),
      versione: VERSION,
      raggiungibile: (cfg) => isReachable(cfg),
      statoCarta: (cfg) => statoCartaPerCfg(cfg),
    });
  } catch (err) {
    console.error(`[Ponte] non acceso: ${err.message}`);
    return;
  }

  // Stampanti che l'admin ha chiamato per nome (col codice del locale): all'avvio,
  // ogni 60 secondi e dopo ogni rapporto (ponte/sincro.js).
  const server = creaClienteSkipTap();
  sincro = creaSincro({ ponte: () => ponte, server });

  // Scoperta: ritrova le stampanti che hanno cambiato indirizzo e lo dice al
  // server (subito, poi ogni minuto si guarda se serve; vedi scoperta/avvio.js).
  scoperta = creaScoperta({
    ponte,
    config,
    salvaConfig: saveConfig,
    cerca: () => cercaInRete(),
    riconosci: (ip) => {
      const f = ponte.leggiLocale().fiscale;
      return riconosciFiscale(ip, { porta: f.porta, matricola: f.matricola });
    },
    arp: tabellaArp,
    raggiungibile: (cfg) => isReachable(cfg),
    server,
    // Foglietto «STAMPANTE N» solo dove risponde una stampante vera (domanda di stato ESC/POS).
    stampanteCerta: async (ip, porta) => (await chiediStatoCarta(ip, porta, { attesaMs: 800 })).risposta === true,
    stampa: (blocchi, cfg) => printBlocks(blocchi, cfg),
    dopoRapporto: () => sincro.giro(),
    versione: VERSION,
  });
  sincro.giro().finally(() => scoperta.giro());
  setInterval(() => {
    sincro.giro();
    scoperta.controlla();
  }, 60 * 1000).unref();
}

// ---------------------------------------------------------------------------
// Auto-discovery on first boot (empty config)
// ---------------------------------------------------------------------------
async function autoDiscoverOnFirstBoot() {
  if (config.printers.length > 0) return; // Already configured

  console.log("");
  console.log("  🔍 Prima esecuzione — ricerca automatica stampanti...");

  try {
    const { networkPrinters, usbPrinters } = await discoverAll((scanned, total) => {
      if (scanned % 100 === 0) process.stdout.write(".");
    });
    console.log("");

    let added = 0;

    // Auto-add network printers (non le fiscali: anche loro possono avere la
    // 9100 aperta, ma le comande non vanno lì; le usa il ciclo fiscale).
    for (let i = 0; i < networkPrinters.length; i++) {
      const p = networkPrinters[i];
      const fiscale = await riconosciFiscale(p.ip, { attesaMs: 1500 }).catch(() => null);
      if (fiscale && fiscale.certo) {
        console.log(`  · ${p.ip}: stampante fiscale (${fiscale.modello}), non la uso per le comande`);
        continue;
      }
      const name = `Stampante ${added + 1}`;
      config.printers.push(normalizePrinter({ name, interface: `tcp://${p.ip}:${p.port}` }));
      console.log(`  ✓ Trovata: ${name} → tcp://${p.ip}:${p.port}`);
      added++;
    }

    // Auto-add USB printers
    for (const p of usbPrinters) {
      const name = p.name || `USB Stampante ${added + 1}`;
      config.printers.push(normalizePrinter({ name, interface: p.interface }));
      console.log(`  ✓ Trovata: ${name} → ${p.interface}`);
      added++;
    }

    if (added > 0) {
      saveConfig(config);
      console.log(`\n  ✅ ${added} stampant${added === 1 ? "e" : "i"} configurata/e automaticamente!`);
      console.log("  Puoi rinominarle dalla dashboard Skip Tap → Stampanti.\n");
    } else {
      console.log("  Nessuna stampante trovata. Collegane una e riavvia,");
      console.log("  oppure usa 'Cerca stampanti' dalla dashboard.\n");
    }
  } catch (err) {
    console.error("  Errore durante la ricerca:", err.message);
  }
}

// ---------------------------------------------------------------------------
// Start server
// ---------------------------------------------------------------------------
const PORT = config.port || 9100;

// Bind SOLO su localhost: il bridge e la dashboard girano sullo stesso PC.
// Senza host Express ascolterebbe su 0.0.0.0 → qualunque device in LAN potrebbe
// stampare o aprire il cassetto. 127.0.0.1 chiude l'esposizione.
app.listen(PORT, "127.0.0.1", async () => {
  console.log("");
  console.log("  ╔══════════════════════════════════════════╗");
  console.log(`  ║   Stampanti Skip Tap v${VERSION}              ║`);
  console.log(`  ║   http://localhost:${PORT}                  ║`);
  console.log("  ╚══════════════════════════════════════════╝");

  // Auto-discover on first boot
  await autoDiscoverOnFirstBoot();

  if (config.printers.length > 0) {
    console.log(`  Stampanti configurate: ${config.printers.length}`);
    config.printers.forEach((p, i) => {
      console.log(`  ${i + 1}. ${p.name} → ${p.interface}`);
    });
  }
  console.log("");
  console.log("  Pronto.");
  console.log("");

  // Coda Skip Tap: comande dal server e scontrini fiscali.
  accendiPonte();

  // PC non ancora collegato: dove si fa (e, in una finestra, si chiede qui).
  const indirizzoPagina = `http://localhost:${PORT}/collega`;
  const l = ponte ? ponte.leggiLocale() : null;
  const nessunaCollegata = l && !l.ponte && l.comande.length === 0;
  if (l && l.scollegato && !l.ponte) console.log("  Scollegato dall'admin: scrivi un codice nuovo");
  if (nessunaCollegata) console.log(`  Per collegare questo PC a Skip Tap apri ${indirizzoPagina}\n`);
  if (nessunaCollegata && process.stdin.isTTY) {
    const readline = require("readline");
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.on("SIGINT", () => process.exit(0)); // Ctrl+C chiude il ponte come sempre
    chiediCodiceAlPrimoAvvio({
      domanda: (t) => new Promise((r) => rl.question(t, r)),
      scrivi: (t) => console.log(t),
      stampanti: () => config.printers,
      collegaConCodice,
      indirizzoPagina,
    })
      .catch((err) => console.error(`[Ponte] collegamento dal terminale: ${err.message}`))
      .finally(() => rl.close());
  }
});

// Graceful shutdown
process.on("SIGINT", () => {
  console.log("\n[Server] Shutting down...");
  process.exit(0);
});

process.on("SIGTERM", () => {
  process.exit(0);
});

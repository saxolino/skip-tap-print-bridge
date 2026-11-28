const express = require("express");
const cors = require("cors");
const { loadConfig, saveConfig, normalizePrinter, configDir } = require("./config");
const { printHtml, printBlocks, isReachable, printTest, checkPrinter } = require("./printer");
const { discoverAll } = require("./scanner");
const { SUPPORTED } = require("./printerProfiles");
const { systemTransportAvailable } = require("./printerFactory");
const { avviaPonte } = require("./ponte/avvio");
const { indirizzoValido, indirizzoNascosto } = require("./ponte/locale");

const VERSION = "2.1.0";
const config = loadConfig();
const app = express();

app.use(cors());
app.use(express.json({ limit: "5mb" }));

// ---------------------------------------------------------------------------
// GET /health
// ---------------------------------------------------------------------------
app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    version: VERSION,
    printers: config.printers.length,
    systemPrinting: systemTransportAvailable(), // driver USB/CUPS disponibile?
    timestamp: new Date().toISOString(),
  });
});

// ---------------------------------------------------------------------------
// GET /capabilities — opzioni di compatibilità che la dashboard può offrire
// (marche, code page, larghezze + default). Tiene UI e bridge allineati.
// ---------------------------------------------------------------------------
app.get("/capabilities", (_req, res) => {
  res.json({ version: VERSION, ...SUPPORTED, systemPrinting: systemTransportAvailable() });
});

// ---------------------------------------------------------------------------
// GET /printers — list configured printers with live status
// ---------------------------------------------------------------------------
app.get("/printers", async (_req, res) => {
  try {
    const results = await Promise.all(
      config.printers.map(async (p) => {
        const status = await checkPrinter(p);
        return {
          ...status,
          interface: p.interface,
          brand: p.brand,
          width: p.width,
          codepage: p.codepage,
          openCashDrawer: p.openCashDrawer,
        };
      })
    );
    res.json(results);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// GET /discover — full discovery: network scan + USB/system printers
// ---------------------------------------------------------------------------
let isScanning = false;

app.get("/discover", async (_req, res) => {
  if (isScanning) {
    return res.status(409).json({ error: "Scansione già in corso" });
  }

  isScanning = true;
  console.log("[Server] Starting full printer discovery (network + USB)...");

  try {
    const { networkPrinters, usbPrinters } = await discoverAll((scanned, total) => {
      if (scanned % 50 === 0) {
        console.log(`[Scanner] ${scanned}/${total} hosts scanned...`);
      }
    });

    // Mark already-configured printers
    const configuredInterfaces = new Set(config.printers.map((p) => p.interface));

    const networkResults = networkPrinters.map((f) => ({
      ip: f.ip,
      port: f.port,
      interface: `tcp://${f.ip}:${f.port}`,
      type: "network",
      alreadyConfigured: configuredInterfaces.has(`tcp://${f.ip}:${f.port}`),
    }));

    const usbResults = usbPrinters.map((p) => ({
      name: p.name,
      interface: p.interface,
      type: "usb",
      alreadyConfigured: configuredInterfaces.has(p.interface),
    }));

    console.log(`[Server] Discovery done: ${networkPrinters.length} network, ${usbPrinters.length} USB`);
    res.json({ network: networkResults, usb: usbResults });
  } catch (err) {
    console.error("[Server] Discovery error:", err);
    res.status(500).json({ error: err.message });
  } finally {
    isScanning = false;
  }
});

// ---------------------------------------------------------------------------
// POST /configure — add a printer to config.json from the web app
// Body: { name: string, interface: string, type?: string, width?: number }
//   or: { name: string, ip: string, type?: string, width?: number } (legacy)
// ---------------------------------------------------------------------------
app.post("/configure", (req, res) => {
  const { name } = req.body;
  // Support both "interface" (new) and "ip" (legacy)
  const iface = req.body.interface || (req.body.ip ? `tcp://${req.body.ip}:9100` : null);

  if (!name || !iface) {
    return res.status(400).json({ error: "name and interface (or ip) are required" });
  }

  // Check if already exists
  const existing = config.printers.find((p) => p.interface === iface);
  if (existing) {
    return res.status(409).json({
      error: `Stampante già configurata come "${existing.name}"`,
    });
  }

  // Normalizza: accetta brand/codepage/width/openCashDrawer (+ legacy type),
  // applica i default e scarta i valori non supportati.
  const newPrinter = normalizePrinter({
    name,
    interface: iface,
    brand: req.body.brand,
    type: req.body.type,
    width: req.body.width,
    codepage: req.body.codepage,
    openCashDrawer: req.body.openCashDrawer,
  });
  config.printers.push(newPrinter);
  const saved = saveConfig(config);

  if (saved) {
    console.log(`[Server] Added printer "${name}" → ${iface}`);
    res.json({ success: true, printer: newPrinter });
  } else {
    res.status(500).json({ error: "Failed to save config" });
  }
});

// ---------------------------------------------------------------------------
// DELETE /configure/:name — remove a printer from config.json
// ---------------------------------------------------------------------------
app.delete("/configure/:name", (req, res) => {
  const name = decodeURIComponent(req.params.name);
  const index = config.printers.findIndex((p) => p.name === name);

  if (index === -1) {
    return res.status(404).json({ error: `Stampante "${name}" non trovata` });
  }

  config.printers.splice(index, 1);
  const saved = saveConfig(config);

  if (saved) {
    console.log(`[Server] Removed printer "${name}"`);
    res.json({ success: true });
  } else {
    res.status(500).json({ error: "Failed to save config" });
  }
});

// ---------------------------------------------------------------------------
// POST /print — the main endpoint, matches printService.ts client contract
// Body: { printer?: string, content: string, type: "html" }
// ---------------------------------------------------------------------------
app.post("/print", async (req, res) => {
  const { printer: printerName, content, type } = req.body;

  if (!content) {
    return res.status(400).json({ success: false, error: "Missing content" });
  }

  if (type !== "html") {
    return res.status(400).json({ success: false, error: `Unsupported type: ${type}. Only "html" is supported.` });
  }

  const printerConfig = printerName
    ? config.printers.find((p) => p.name === printerName)
    : config.printers[0];

  if (!printerConfig) {
    return res.status(404).json({
      success: false,
      error: printerName
        ? `Stampante "${printerName}" non trovata`
        : "Nessuna stampante configurata",
    });
  }

  try {
    console.log(`[Server] Print job → "${printerConfig.name}" (${printerConfig.interface})`);
    const result = await printHtml(content, printerConfig);

    if (result.success) {
      res.json({ success: true });
    } else {
      res.status(500).json({ success: false, error: result.error });
    }
  } catch (err) {
    console.error("[Server] Print error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ---------------------------------------------------------------------------
// POST /print-test/:name — stampa una ricevuta di prova reale sulla stampante
// (verifica accenti/€, larghezza, marca). La dashboard la usa per il "Test".
// ---------------------------------------------------------------------------
app.post("/print-test/:name", async (req, res) => {
  const name = decodeURIComponent(req.params.name);
  const printerConfig = config.printers.find((p) => p.name === name);
  if (!printerConfig) {
    return res.status(404).json({ success: false, error: `Stampante "${name}" non trovata` });
  }
  try {
    const result = await printTest(printerConfig);
    if (result.success) res.json({ success: true });
    else res.status(500).json({ success: false, error: result.error });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ---------------------------------------------------------------------------
// Coda Skip Tap (comande dal server, scontrini fiscali): vedi src/ponte/.
//   GET    /skiptap              stato dei cicli (i codici non si mostrano mai)
//   POST   /skiptap              { stampante, indirizzo } collega una stampante
//                                di questo PC all'indirizzo dato dall'admin
//                                («Collega», tipo «Stampante su un PC»)
//   DELETE /skiptap/:stampante   scollega
// ---------------------------------------------------------------------------
let ponte = null;

app.get("/skiptap", (_req, res) => {
  if (!ponte) return res.json({ acceso: false, cicli: [] });
  const locale = ponte.leggiLocale();
  res.json({
    acceso: true,
    collegate: locale.comande.map((c) => ({ stampante: c.stampante, indirizzo: indirizzoNascosto(c.indirizzo) })),
    fiscale: { attivo: locale.fiscale.attivo, driver: locale.fiscale.driver, indirizzo: locale.fiscale.indirizzo },
    cicli: ponte.stato(),
  });
});

app.post("/skiptap", async (req, res) => {
  const { stampante, indirizzo } = req.body || {};
  if (!ponte) return res.status(503).json({ error: "Ponte non ancora acceso" });
  if (!config.printers.some((p) => p.name === stampante)) {
    return res.status(404).json({ error: `Stampante "${stampante}" non trovata su questo PC` });
  }
  if (!indirizzoValido(indirizzo, "print-cloud")) {
    return res.status(400).json({ error: "Indirizzo non valido: copialo intero dall'admin (Stampanti → Collega)" });
  }
  const locale = ponte.leggiLocale();
  locale.comande = locale.comande.filter((c) => c.stampante !== stampante).concat([{ stampante, indirizzo }]);
  try {
    ponte.salvaLocale(locale);
    await ponte.ricarica();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete("/skiptap/:stampante", async (req, res) => {
  if (!ponte) return res.status(503).json({ error: "Ponte non ancora acceso" });
  const nome = decodeURIComponent(req.params.stampante);
  const locale = ponte.leggiLocale();
  locale.comande = locale.comande.filter((c) => c.stampante !== nome);
  try {
    ponte.salvaLocale(locale);
    await ponte.ricarica();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

function accendiPonte() {
  try {
    ponte = avviaPonte({
      config,
      cartella: configDir(),
      stampa: (blocchi, cfg) => printBlocks(blocchi, cfg),
      raggiungibile: (cfg) => isReachable(cfg),
    });
  } catch (err) {
    console.error(`[Ponte] non acceso: ${err.message}`);
  }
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

    // Auto-add network printers
    for (let i = 0; i < networkPrinters.length; i++) {
      const p = networkPrinters[i];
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
  console.log(`  ║   Skip Tap Print Bridge v${VERSION}           ║`);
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
  console.log("  Pronto! La dashboard rileva il bridge automaticamente.");
  console.log("");

  // Coda Skip Tap: comande dal server e scontrini fiscali.
  accendiPonte();
});

// Graceful shutdown
process.on("SIGINT", () => {
  console.log("\n[Server] Shutting down...");
  process.exit(0);
});

process.on("SIGTERM", () => {
  process.exit(0);
});

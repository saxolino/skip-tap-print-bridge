/**
 * app — tutte le rotte locali del ponte (http://localhost:9100), senza
 * effetti all'avvio: server.js la crea e la mette in ascolto, i test la
 * provano da sola.
 *
 * Protezione (ponte/rotte.js, creaGuardia), su TUTTE le rotte:
 * - dal browser rispondono solo i siti della dashboard Skip Tap (prima c'era
 *   cors aperto a tutti: qualunque sito aperto sul PC poteva stampare, aprire
 *   il cassetto o cambiare le stampanti);
 * - le rotte che cambiano le impostazioni o cercano in rete chiedono anche il
 *   codice del ponte (X-Codice-Ponte): /configure, /discover, /skiptap.
 * /collega (pagina del ponte, col codice breve dell'admin) accetta solo sé
 * stessa: Host localhost/127.0.0.1 e Origin uguale (ponte/paginaCollega.js).
 * Le rotte che il sito usa oggi (src/services/printService.ts di skip-tap-flow:
 * /health, /printers, /print, /print-test/:name) vogliono solo l'origine
 * della dashboard, perché il sito non manda il codice.
 */

const express = require("express");
const { rotteSkipTap, creaGuardia, asincrono } = require("./ponte/rotte");
const { rotteCollega } = require("./ponte/paginaCollega");
const { creaAbbina, creaScambio } = require("./ponte/abbina");

/**
 * @param {{ config: { printers: object[] }, saveConfig: Function, normalizePrinter: Function, ponte: () => any,
 *           printHtml: Function, printTest: Function, checkPrinter: Function, discoverAll: Function,
 *           systemTransportAvailable: () => boolean, SUPPORTED: object, versione: string,
 *           log?: Console, ora?: () => number }} d
 */
function creaApp(d) {
  const log = d.log || console;
  const { config } = d;
  const app = express();
  const guardia = creaGuardia({ ponte: d.ponte, log, ora: d.ora });

  app.use(guardia.origine);
  app.use(rotteSkipTap({ ponte: d.ponte, stampanti: () => config.printers, guardia, log }));
  // Pagina per collegare una stampante col codice breve dell'admin (vedi ponte/paginaCollega.js).
  const collegaConCodice = d.collegaConCodice ||
    creaAbbina({ ponte: d.ponte, stampanti: () => config.printers, scambia: d.scambia || creaScambio(), dopoPonte: d.dopoPonte || null, log, ora: d.ora });
  // Stato per la pagina: collegato col codice del locale? quante stampanti trovate nell'ultima ricerca?
  const statoCollegamento = () => {
    const p = d.ponte();
    if (!p) return null;
    const l = p.leggiLocale();
    const ultima = d.ultimaRicerca ? d.ultimaRicerca() : null;
    return {
      collegato: Boolean(l.ponte),
      scollegato: l.scollegato === true,
      locale: l.ponte ? l.ponte.locale : null,
      trovate: l.ponte && ultima && Number.isInteger(ultima.trovate) ? ultima.trovate : null,
    };
  };
  app.use(rotteCollega({ ponte: d.ponte, stampanti: () => config.printers, collegaConCodice, statoCollegamento, log }));
  app.use(express.json({ limit: "5mb" }));

  app.get("/health", (_req, res) => {
    res.json({
      status: "ok",
      version: d.versione,
      printers: config.printers.length,
      systemPrinting: d.systemTransportAvailable(), // driver USB/CUPS disponibile?
      timestamp: new Date().toISOString(),
    });
  });

  // Opzioni di compatibilità che la dashboard può offrire (marche, code page, larghezze).
  app.get("/capabilities", (_req, res) => {
    res.json({ version: d.versione, ...d.SUPPORTED, systemPrinting: d.systemTransportAvailable() });
  });

  // Stampanti configurate con lo stato dal vivo.
  app.get(
    "/printers",
    asincrono(async (_req, res) => {
      const results = await Promise.all(
        config.printers.map(async (p) => ({
          ...(await d.checkPrinter(p)),
          interface: p.interface,
          brand: p.brand,
          width: p.width,
          codepage: p.codepage,
          openCashDrawer: p.openCashDrawer,
        })),
      );
      res.json(results);
    }, log),
  );

  // Ricerca in rete e USB: col codice (fa domande a tutta la rete del locale).
  let isScanning = false;
  app.get(
    "/discover",
    guardia.codice,
    asincrono(async (_req, res) => {
      if (isScanning) return res.status(409).json({ error: "Scansione già in corso" });
      isScanning = true;
      try {
        const { networkPrinters, usbPrinters } = await d.discoverAll(() => {});
        const configurate = new Set(config.printers.map((p) => p.interface));
        return res.json({
          network: networkPrinters.map((f) => ({
            ip: f.ip,
            port: f.port,
            interface: `tcp://${f.ip}:${f.port}`,
            type: "network",
            alreadyConfigured: configurate.has(`tcp://${f.ip}:${f.port}`),
          })),
          usb: usbPrinters.map((p) => ({ name: p.name, interface: p.interface, type: "usb", alreadyConfigured: configurate.has(p.interface) })),
        });
      } finally {
        isScanning = false;
      }
    }, log),
  );

  // Aggiunge una stampante a config.json: col codice.
  // Body: { name, interface } oppure { name, ip } (vecchio), più brand, width, codepage, openCashDrawer.
  app.post("/configure", guardia.codice, (req, res) => {
    const body = req.body || {};
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const iface = typeof body.interface === "string" && body.interface ? body.interface : typeof body.ip === "string" && body.ip ? `tcp://${body.ip}:9100` : null;
    if (!name || !iface) return res.status(400).json({ error: "name and interface (or ip) are required" });
    const existing = config.printers.find((p) => p.interface === iface || p.name === name);
    if (existing) return res.status(409).json({ error: `Stampante già configurata come "${existing.name}"` });
    const newPrinter = d.normalizePrinter({
      name,
      interface: iface,
      brand: body.brand,
      type: body.type,
      width: body.width,
      codepage: body.codepage,
      openCashDrawer: body.openCashDrawer,
    });
    config.printers.push(newPrinter);
    if (!d.saveConfig(config)) return res.status(500).json({ error: "Failed to save config" });
    log.log(`[Server] Aggiunta la stampante "${name}" → ${iface}`);
    return res.json({ success: true, printer: newPrinter });
  });

  // Toglie una stampante da config.json: col codice.
  app.delete("/configure/:name", guardia.codice, (req, res) => {
    const name = req.params.name; // già decodificato da Express
    const index = config.printers.findIndex((p) => p.name === name);
    if (index === -1) return res.status(404).json({ error: `Stampante "${name}" non trovata` });
    config.printers.splice(index, 1);
    if (!d.saveConfig(config)) return res.status(500).json({ error: "Failed to save config" });
    log.log(`[Server] Tolta la stampante "${name}"`);
    return res.json({ success: true });
  });

  // Stampa dal browser (printService.ts): { printer?, content, type: "html" }.
  app.post(
    "/print",
    asincrono(async (req, res) => {
      const { printer: printerName, content, type } = req.body || {};
      if (!content) return res.status(400).json({ success: false, error: "Missing content" });
      if (type !== "html") return res.status(400).json({ success: false, error: `Unsupported type: ${type}. Only "html" is supported.` });
      const printerConfig = printerName ? config.printers.find((p) => p.name === printerName) : config.printers[0];
      if (!printerConfig) {
        return res.status(404).json({ success: false, error: printerName ? `Stampante "${printerName}" non trovata` : "Nessuna stampante configurata" });
      }
      const result = await d.printHtml(content, printerConfig);
      return result.success ? res.json({ success: true }) : res.status(500).json({ success: false, error: result.error });
    }, log),
  );

  // Stampa di prova reale (la dashboard la usa per «Test»).
  app.post(
    "/print-test/:name",
    asincrono(async (req, res) => {
      const printerConfig = config.printers.find((p) => p.name === req.params.name);
      if (!printerConfig) return res.status(404).json({ success: false, error: `Stampante "${req.params.name}" non trovata` });
      const result = await d.printTest(printerConfig);
      return result.success ? res.json({ success: true }) : res.status(500).json({ success: false, error: result.error });
    }, log),
  );

  // Corpo illeggibile o troppo grande, codifica dell'indirizzo rotta: una risposta, mai un crash.
  app.use((err, _req, res, _next) => {
    if (res.headersSent) return;
    res.status(err && (err.status === 413 || err.status === 400) ? err.status : 400).json({ error: "Richiesta non valida" });
  });

  return app;
}

module.exports = { creaApp };

/**
 * printer — orchestrazione della stampa: connessione, rendering, taglio,
 * cassetto, retry. La compatibilità (marca/codepage/larghezza/trasporto) vive
 * in printerFactory+printerProfiles; il rendering in escposRender. Qui resta
 * solo il "come eseguire un job in modo robusto".
 */

const { createPrinter, systemTransportAvailable } = require("./printerFactory");
const { parseReceiptHtml } = require("./renderer");
const { renderBlocks } = require("./escposRender");

const PRINT_RETRIES = 2; // tentativi totali su errore di esecuzione (blip rete)
const RETRY_DELAY_MS = 400;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Verifica preliminare comune (connessione + driver per il path di sistema). */
async function ensureReachable(printer, transport, cfg) {
  if (transport === "system" && !systemTransportAvailable()) {
    return `Stampante di sistema "${cfg.name}" non pilotabile: driver di stampa non installato sul bridge. Usa la stampante in rete (porta 9100).`;
  }
  // isPrinterConnected può lanciare un boolean `false` (non un Error) sul path
  // di sistema → niente `.message`. Lo normalizziamo a "non raggiungibile".
  let connected = false;
  try {
    connected = await printer.isPrinterConnected();
  } catch {
    connected = false;
  }
  if (!connected) {
    return `Stampante "${cfg.name}" non raggiungibile (${cfg.interface}).`;
  }
  return null;
}

/** Aggiunge taglio + eventuale apertura cassetto e finalizza con retry. */
async function executeWithRetry(printer, cfg) {
  let lastErr;
  for (let attempt = 1; attempt <= PRINT_RETRIES; attempt++) {
    try {
      await printer.execute();
      return { success: true };
    } catch (err) {
      lastErr = err;
      console.error(`[Printer] Tentativo ${attempt}/${PRINT_RETRIES} fallito su "${cfg.name}": ${err.message}`);
      if (attempt < PRINT_RETRIES) await sleep(RETRY_DELAY_MS);
    }
  }
  return { success: false, error: lastErr ? lastErr.message : "Errore di stampa" };
}

/**
 * Stampa uno scontrino HTML.
 * @param {string} html
 * @param {object} cfg - { name, brand|type, interface, width, codepage, openCashDrawer }
 */
async function printHtml(html, cfg) {
  try {
    // createPrinter dentro al try: per il path di sistema senza driver lancia
    // sincrono ("No driver set!") e vogliamo il messaggio chiaro, non l'opaco.
    const { printer, transport } = createPrinter(cfg);
    const unreachable = await ensureReachable(printer, transport, cfg);
    if (unreachable) return { success: false, error: unreachable };

    renderBlocks(printer, parseReceiptHtml(html));
    printer.newLine();

    if (cfg.openCashDrawer) {
      try { printer.openCashDrawer(); } catch { /* non supportato: ignora */ }
    }

    printer.cut();

    const result = await executeWithRetry(printer, cfg);
    if (result.success) {
      console.log(`[Printer] Stampato su "${cfg.name}" (${cfg.interface}) [${transport}]`);
    }
    return result;
  } catch (err) {
    console.error(`[Printer] Errore su "${cfg.name}": ${err.message}`);
    return { success: false, error: err.message };
  }
}

/**
 * Stampa una lista di BLOCCHI già pronti (le comande della coda del server,
 * vedi comande/blocchi.js). Mai il cassetto: una comanda di cucina non apre
 * la cassa.
 * @param {Array<object>} blocks
 * @param {object} cfg
 */
async function printBlocks(blocks, cfg) {
  try {
    const { printer, transport } = createPrinter(cfg);
    const unreachable = await ensureReachable(printer, transport, cfg);
    if (unreachable) return { success: false, error: unreachable, reachable: false };

    renderBlocks(printer, blocks);
    printer.newLine();
    printer.cut();

    const result = await executeWithRetry(printer, cfg);
    if (result.success) {
      console.log(`[Printer] Comanda stampata su "${cfg.name}" [${transport}]`);
    }
    return { ...result, reachable: true };
  } catch (err) {
    console.error(`[Printer] Errore su "${cfg.name}": ${err.message}`);
    return { success: false, error: err.message, reachable: true };
  }
}

/** Raggiungibile adesso? (niente stampa: solo il collegamento). */
async function isReachable(cfg) {
  try {
    const { printer, transport } = createPrinter(cfg);
    return (await ensureReachable(printer, transport, cfg)) === null;
  } catch {
    return false;
  }
}

/** Stampa di prova reale (così la dashboard testa la stampante, non il browser). */
async function printTest(cfg) {
  try {
    const { printer, transport } = createPrinter(cfg);
    const unreachable = await ensureReachable(printer, transport, cfg);
    if (unreachable) return { success: false, error: unreachable };

    printer.alignCenter();
    printer.setTextDoubleHeight();
    printer.setTextDoubleWidth();
    printer.bold(true);
    printer.println("SKIP TAP");
    printer.setTextNormal();
    printer.bold(false);
    printer.println("Stampa di prova");
    printer.drawLine();
    printer.alignLeft();
    printer.leftRight(cfg.name || "Stampante", "OK");
    printer.leftRight("Accenti", "àèéìòù €");
    printer.leftRight("Larghezza", `${cfg.width || 80}mm`);
    printer.leftRight("Marca", String(cfg.brand || cfg.type || "epson"));
    printer.drawLine();
    printer.alignCenter();
    printer.println(new Date().toLocaleString("it-IT"));
    printer.newLine();
    printer.cut();

    return executeWithRetry(printer, cfg);
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/** Stato di raggiungibilità di una stampante. */
async function checkPrinter(cfg) {
  try {
    const { printer } = createPrinter(cfg);
    const connected = await printer.isPrinterConnected();
    return { name: cfg.name, status: connected ? "online" : "offline" };
  } catch {
    return { name: cfg.name, status: "offline" };
  }
}

module.exports = { printHtml, printBlocks, isReachable, printTest, checkPrinter };

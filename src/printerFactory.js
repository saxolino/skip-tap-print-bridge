/**
 * printerFactory — costruisce un'istanza ThermalPrinter da una config
 * stampante, applicando marca, code page, larghezza e trasporto.
 *
 * Trasporti riconosciuti dall'`interface`:
 *   - `tcp://IP:PORT`   → rete LAN/Wi-Fi (raw socket 9100). È il path primario
 *                         e più robusto: ogni termica con Ethernet/Wi-Fi.
 *   - `printer:NOME`    → stampante di sistema (CUPS/Windows). Richiede il
 *                         driver nativo opzionale `@thiagoelg/node-printer`:
 *                         se installato si usa, altrimenti si fallisce con un
 *                         messaggio chiaro (la libreria altrimenti lanciava
 *                         un opaco "No driver set!").
 *   - path device       → es. `/dev/usb/lp0` (Linux) o `\\.\COM3`: scrittura
 *                         raw sul device (File interface).
 */

const { ThermalPrinter } = require("node-thermal-printer");
const {
  resolveBrand,
  resolveCodepage,
  resolveWidthCols,
} = require("./printerProfiles");

/** Driver CUPS/Windows nativo, opzionale. Caricato lazy una volta sola. */
let cupsDriver;
let cupsDriverResolved = false;
function getCupsDriver() {
  if (cupsDriverResolved) return cupsDriver;
  cupsDriverResolved = true;
  try {
    cupsDriver = require("@thiagoelg/node-printer");
  } catch {
    cupsDriver = null;
  }
  return cupsDriver;
}

/** Classifica il trasporto dall'interface, per diagnostica + driver. */
function transportOf(iface) {
  const s = String(iface || "");
  if (s.startsWith("tcp://")) return "network";
  if (s.startsWith("printer:")) return "system";
  return "device";
}

/**
 * Crea un ThermalPrinter pronto per stampare/verificare.
 * @param {{name?:string, type?:string, brand?:string, interface:string,
 *          width?:number, codepage?:string}} cfg
 * @returns {{ printer: import('node-thermal-printer').ThermalPrinter,
 *             transport: 'network'|'system'|'device' }}
 */
function createPrinter(cfg) {
  const transport = transportOf(cfg.interface);

  const opts = {
    // `brand` è il nome nuovo; `type` resta per retro-compatibilità config.
    type: resolveBrand(cfg.brand || cfg.type),
    interface: cfg.interface,
    characterSet: resolveCodepage(cfg.codepage),
    width: resolveWidthCols(cfg.width),
    removeSpecialCharacters: false,
    options: { timeout: 5000 },
  };

  // Solo per il path "stampante di sistema": aggancia il driver nativo se c'è.
  if (transport === "system") {
    const driver = getCupsDriver();
    if (driver) {
      opts.driver = driver;
    }
  }

  return { printer: new ThermalPrinter(opts), transport };
}

/** True se il trasporto di sistema è effettivamente stampabile (driver presente). */
function systemTransportAvailable() {
  return !!getCupsDriver();
}

module.exports = { createPrinter, transportOf, systemTransportAvailable };

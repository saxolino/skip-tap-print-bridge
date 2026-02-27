const {
  ThermalPrinter,
  PrinterTypes,
} = require("node-thermal-printer");
const { parseReceiptHtml } = require("./renderer");

/**
 * Map config type string to node-thermal-printer PrinterTypes
 */
const PRINTER_TYPE_MAP = {
  epson: PrinterTypes.EPSON,
  star: PrinterTypes.STAR,
  tanca: PrinterTypes.TANCA,
  daruma: PrinterTypes.DARUMA,
  brother: PrinterTypes.BROTHER,
};

/**
 * Create a ThermalPrinter instance from config.
 */
function createPrinter(printerConfig) {
  const printerType = PRINTER_TYPE_MAP[printerConfig.type] || PrinterTypes.EPSON;

  return new ThermalPrinter({
    type: printerType,
    interface: printerConfig.interface,
    width: printerConfig.width === 58 ? 32 : 48, // characters: 58mm=32, 80mm=48
    options: {
      timeout: 5000,
    },
  });
}

/**
 * Print HTML receipt to a thermal printer.
 * Parses HTML → ESC/POS text commands (no Puppeteer needed).
 *
 * @param {string} html - HTML receipt content
 * @param {object} printerConfig - { name, type, interface, width }
 * @returns {Promise<{ success: boolean, error?: string }>}
 */
async function printHtml(html, printerConfig) {
  const printer = createPrinter(printerConfig);

  try {
    const isConnected = await printer.isPrinterConnected();
    if (!isConnected) {
      return {
        success: false,
        error: `Stampante "${printerConfig.name}" non raggiungibile (${printerConfig.interface})`,
      };
    }

    // Parse HTML into structured blocks
    const blocks = parseReceiptHtml(html);

    for (const block of blocks) {
      if (block.separator) {
        printer.drawLine();
        continue;
      }

      // Alignment
      if (block.align === "center") {
        printer.alignCenter();
      } else if (block.align === "right") {
        printer.alignRight();
      } else {
        printer.alignLeft();
      }

      // Size
      if (block.size === "large") {
        printer.setTextDoubleHeight();
        printer.setTextDoubleWidth();
      } else {
        printer.setTextNormal();
      }

      // Bold
      if (block.bold) {
        printer.bold(true);
      }

      printer.println(block.text);

      // Reset
      if (block.bold) {
        printer.bold(false);
      }
      if (block.size === "large") {
        printer.setTextNormal();
      }
    }

    printer.alignLeft();
    printer.newLine();
    printer.cut();
    await printer.execute();

    console.log(`[Printer] Printed to "${printerConfig.name}" (${printerConfig.interface})`);
    return { success: true };
  } catch (err) {
    console.error(`[Printer] Error printing to "${printerConfig.name}":`, err.message);
    return { success: false, error: err.message };
  }
}

/**
 * Check if a printer is reachable.
 */
async function checkPrinter(printerConfig) {
  const printer = createPrinter(printerConfig);

  try {
    const connected = await printer.isPrinterConnected();
    return { name: printerConfig.name, status: connected ? "online" : "offline" };
  } catch {
    return { name: printerConfig.name, status: "offline" };
  }
}

module.exports = { printHtml, checkPrinter };

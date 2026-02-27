const {
  ThermalPrinter,
  PrinterTypes,
} = require("node-thermal-printer");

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
 * Print a PNG buffer to a thermal printer via ESC/POS raster image.
 *
 * @param {Buffer} imageBuffer - PNG image buffer
 * @param {object} printerConfig - { name, type, interface, width }
 * @returns {Promise<{ success: boolean, error?: string }>}
 */
async function printImage(imageBuffer, printerConfig) {
  const printerType = PRINTER_TYPE_MAP[printerConfig.type] || PrinterTypes.EPSON;

  const printer = new ThermalPrinter({
    type: printerType,
    interface: printerConfig.interface,
    width: printerConfig.width === 58 ? 32 : 48, // characters: 58mm=32, 80mm=48
    options: {
      timeout: 5000,
    },
  });

  try {
    const isConnected = await printer.isPrinterConnected();
    if (!isConnected) {
      return { success: false, error: `Stampante "${printerConfig.name}" non raggiungibile (${printerConfig.interface})` };
    }

    await printer.printImageBuffer(imageBuffer);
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
  const printerType = PRINTER_TYPE_MAP[printerConfig.type] || PrinterTypes.EPSON;

  const printer = new ThermalPrinter({
    type: printerType,
    interface: printerConfig.interface,
    options: { timeout: 3000 },
  });

  try {
    const connected = await printer.isPrinterConnected();
    return { name: printerConfig.name, status: connected ? "online" : "offline" };
  } catch {
    return { name: printerConfig.name, status: "offline" };
  }
}

module.exports = { printImage, checkPrinter };

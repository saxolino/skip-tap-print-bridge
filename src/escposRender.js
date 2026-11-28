/**
 * escposRender — rende una lista di BLOCCHI (da renderer.js) in comandi
 * ESC/POS su un'istanza ThermalPrinter. Separato da printer.js così la logica
 * di rendering è testabile e non monolitica.
 *
 * Supporta: testo (align/bold/size), separatori a tutta larghezza (anche con
 * un carattere scelto), righe a 2 colonne (voce a sinistra + prezzo allineato
 * a destra via leftRight), QR code reali (printQR della libreria), righe
 * vuote (`feed`) e tagli a metà documento (`cut`).
 */

/**
 * @param {import('node-thermal-printer').ThermalPrinter} printer
 * @param {Array<object>} blocks
 */
function renderBlocks(printer, blocks) {
  for (const block of blocks) {
    if (block.separator) {
      printer.alignLeft();
      // riga a tutta larghezza; `char` («=», «-») dalle comande del server
      if (typeof block.char === "string" && block.char.length === 1) printer.drawLine(block.char);
      else printer.drawLine();
      continue;
    }

    if (block.feed) {
      for (let i = 0; i < Number(block.feed); i++) printer.newLine();
      continue;
    }

    if (block.cut) {
      // Taglio a metà documento (più copie nella stessa comanda).
      if (block.partial && typeof printer.partialCut === "function") printer.partialCut();
      else printer.cut();
      continue;
    }

    if (block.qr) {
      printer.alignCenter();
      printer.printQR(String(block.qr), { cellSize: 6, correction: "M", model: 2 });
      printer.alignLeft();
      printer.newLine();
      continue;
    }

    if (Array.isArray(block.columns)) {
      // 2 colonne: etichetta a sinistra, valore (prezzo) a destra, sfruttando
      // tutta la larghezza carta. leftRight gestisce il padding in base alle
      // colonne configurate (32 o 48) → prezzi sempre allineati a destra.
      if (block.bold) printer.bold(true);
      printer.leftRight(String(block.columns[0]), String(block.columns[1]));
      if (block.bold) printer.bold(false);
      continue;
    }

    // Blocco testo.
    if (block.align === "center") printer.alignCenter();
    else if (block.align === "right") printer.alignRight();
    else printer.alignLeft();

    if (block.size === "large") {
      printer.setTextDoubleHeight();
      printer.setTextDoubleWidth();
    }
    if (block.bold) printer.bold(true);

    printer.println(String(block.text));

    if (block.bold) printer.bold(false);
    if (block.size === "large") printer.setTextNormal();
  }

  printer.alignLeft();
}

module.exports = { renderBlocks };

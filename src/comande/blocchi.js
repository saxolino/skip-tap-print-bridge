/**
 * blocchi — dalla comanda del server ai blocchi che il ponte sa stampare.
 *
 * Il server (print-cloud, protocollo «bridge») manda `job.doc` con i blocchi
 * di skip-tap-flow `_shared/print/blocks.ts` già ridotti ai campi di sempre
 * (`toBasicBlocks`):
 *   { type:"text", text, align, bold, size: 1|2|3 }
 *   { type:"row", left, right, bold }
 *   { type:"separator", char }
 *   { type:"qr", data } · { type:"barcode", data } · { type:"feed", lines } · { type:"cut", partial }
 * Il ponte stampa con escposRender.js, che legge un'altra forma:
 *   { text, align, bold, size:"normal"|"large" } · { columns:[sx,dx], bold }
 *   { separator:true, char } · { qr } · { feed } · { cut, partial }
 *
 * Il taglio in fondo lo fa già printer.js: l'ultimo «cut» del documento si
 * toglie, così la carta non si taglia due volte.
 */

function testo(v) {
  return v === undefined || v === null ? "" : String(v);
}

/** Un blocco del server → un blocco del ponte (null = da saltare). */
function bloccoDelPonte(b) {
  if (!b || typeof b !== "object") return null;
  switch (b.type) {
    case "text":
      return {
        text: testo(b.text),
        align: b.align === "center" || b.align === "right" ? b.align : "left",
        bold: b.bold === true,
        size: Number(b.size) >= 2 ? "large" : "normal",
      };
    case "row":
      return { columns: [testo(b.left), testo(b.right)], bold: b.bold === true };
    case "separator": {
      const c = testo(b.char);
      return { separator: true, char: c.length === 1 ? c : "-" };
    }
    case "qr":
      return b.data ? { qr: testo(b.data) } : null;
    case "barcode":
      // Il codice a barre come testo: meglio leggibile che sbagliato.
      return b.data ? { text: testo(b.data), align: "center", bold: false, size: "normal" } : null;
    case "feed":
      return { feed: Math.min(10, Math.max(1, Number(b.lines) || 1)) };
    case "cut":
      return { cut: true, partial: b.partial === true };
    default:
      return null; // tipo sconosciuto: si salta, il resto esce lo stesso
  }
}

/**
 * Documento del server → lista di blocchi del ponte.
 * @param {{ columns?: number, blocks?: any[] }} doc
 */
function blocchiDaDoc(doc) {
  const sorgente = doc && Array.isArray(doc.blocks) ? doc.blocks : [];
  const blocchi = sorgente.map(bloccoDelPonte).filter(Boolean);
  // Via i tagli e le righe vuote in fondo: il taglio finale lo fa printer.js.
  while (blocchi.length && (blocchi[blocchi.length - 1].cut || blocchi[blocchi.length - 1].feed)) {
    const ultimo = blocchi.pop();
    if (ultimo.cut) break;
  }
  return blocchi;
}

/** Colonne della comanda (48 = 80 mm, 32 = 58 mm), se il server le dice. */
function colonneDelDoc(doc) {
  const c = Number(doc && doc.columns);
  return c === 32 || c === 48 ? c : null;
}

module.exports = { bloccoDelPonte, blocchiDaDoc, colonneDelDoc };

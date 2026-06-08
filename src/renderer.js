/**
 * renderer — parse dell'HTML scontrino in BLOCCHI strutturati, senza
 * Puppeteer (300MB+). I blocchi vengono poi resi in ESC/POS da escposRender.
 *
 * Migliorie rispetto alla v1:
 *  - decode entità completo, incluse le numeriche `&#233;`/`&#x20AC;` (prima
 *    venivano SCARTATE → accenti persi);
 *  - righe tabella a 2 celle → blocco `columns` (voce a sinistra, prezzo a
 *    destra) reso con leftRight a larghezza piena, invece di "voce  prezzo";
 *  - marker QR: un elemento con `data-qr="..."` (o `[[QR:...]]`) diventa un
 *    blocco `qr` stampato come QR code reale.
 *
 * Tipi di blocco emessi:
 *   { separator: true }
 *   { text, bold, align: 'left'|'center'|'right', size: 'normal'|'large' }
 *   { columns: [string, string], bold }      // 2 colonne (sx larga, dx prezzo)
 *   { qr: string }                            // contenuto QR
 */

const NAMED_ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  euro: "€", copy: "©", reg: "®", deg: "°",
  agrave: "à", egrave: "è", eacute: "é", igrave: "ì",
  ograve: "ò", ugrave: "ù", Agrave: "À", Egrave: "È",
};

/** Decodifica entità HTML (named + numeriche decimali/esadecimali). */
function decodeEntities(str) {
  return str.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body) => {
    if (body[0] === "#") {
      const isHex = body[1] === "x" || body[1] === "X";
      const code = parseInt(body.slice(isHex ? 2 : 1), isHex ? 16 : 10);
      if (Number.isFinite(code) && code > 0) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return "";
        }
      }
      return "";
    }
    const named = NAMED_ENTITIES[body];
    return named !== undefined ? named : whole;
  });
}

/** Pulisce un frammento HTML inline → testo (strip tag + decode entità). */
function cleanText(html) {
  return decodeEntities(html.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
}

/**
 * @param {string} html
 * @returns {Array<object>} blocchi strutturati
 */
function parseReceiptHtml(html) {
  const blocks = [];

  let body = html
    .replace(/<head[\s\S]*?<\/head>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "");

  const bodyMatch = body.match(/<body[^>]*>([\s\S]*)<\/body>/i);
  if (bodyMatch) body = bodyMatch[1];

  // QR: estrai i marker data-qr=... e [[QR:...]] PRIMA del tokenizer, così
  // non vengono persi nello strip dei tag. Inseriamo un placeholder testuale.
  const qrContents = [];
  body = body.replace(/<[^>]*data-qr=["']([^"']+)["'][^>]*>(?:[\s\S]*?<\/[^>]+>)?/gi, (_m, q) => {
    qrContents.push(decodeEntities(q));
    return `\n[[QRSLOT${qrContents.length - 1}]]\n`;
  });
  body = body.replace(/\[\[QR:([^\]]+)\]\]/gi, (_m, q) => {
    qrContents.push(decodeEntities(q));
    return `\n[[QRSLOT${qrContents.length - 1}]]\n`;
  });

  const tokens = body.split(/(<\/?(?:h[1-3]|p|div|table|tr|td|th|hr|br|strong|b)[^>]*>)/gi);

  let currentLine = "";
  let bold = false;
  let align = "left";
  let size = "normal";

  // Stato tabella: raccoglie le celle della riga corrente.
  let inRow = false;
  let cells = [];

  const emitText = () => {
    // Gestisce i placeholder QR dentro il testo accumulato.
    const parts = currentLine.split(/(\[\[QRSLOT\d+\]\])/);
    for (const part of parts) {
      const qrMatch = part.match(/^\[\[QRSLOT(\d+)\]\]$/);
      if (qrMatch) {
        const idx = Number(qrMatch[1]);
        if (qrContents[idx] !== undefined) blocks.push({ qr: qrContents[idx] });
        continue;
      }
      const text = cleanText(part);
      if (text) blocks.push({ text, bold, align, size });
    }
    currentLine = "";
  };

  const emitRow = () => {
    const clean = cells.map((c) => cleanText(c));
    const nonEmpty = clean.filter((c) => c !== "");
    if (nonEmpty.length >= 2) {
      // 2+ celle non vuote: prima(e) = etichetta (sx), ultima = prezzo (dx).
      const left = nonEmpty.slice(0, -1).join(" ");
      const right = nonEmpty[nonEmpty.length - 1];
      blocks.push({ columns: [left, right], bold });
    } else if (nonEmpty.length === 1) {
      blocks.push({ text: nonEmpty[0], bold, align, size });
    }
    cells = [];
  };

  for (const token of tokens) {
    // Normalizza la chiusura void: `<hr />` / `<br />` (con spazio, stile JSX/
    // XHTML) → `<hr>` / `<br>`, altrimenti i confronti esatti li scartavano e
    // si perdeva l'a-capo / il separatore.
    const lower = token.toLowerCase().trim().replace(/\s*\/\s*>$/, ">");

    if (lower === "<hr>") {
      emitText();
      blocks.push({ separator: true });
    } else if (lower === "<br>") {
      emitText();
    } else if (lower.startsWith("<h1")) {
      emitText(); bold = true; size = "large"; align = "center";
    } else if (lower === "</h1>") {
      emitText(); bold = false; size = "normal"; align = "left";
    } else if (lower.startsWith("<h2") || lower.startsWith("<h3")) {
      emitText(); bold = true; size = "normal";
    } else if (lower === "</h2>" || lower === "</h3>") {
      emitText(); bold = false;
    } else if (lower === "<strong>" || lower === "<b>") {
      bold = true;
    } else if (lower === "</strong>" || lower === "</b>") {
      bold = false;
    } else if (lower.startsWith("<tr")) {
      emitText(); inRow = true; cells = []; currentLine = "";
    } else if (lower === "</tr>") {
      if (inRow) { cells.push(currentLine); currentLine = ""; emitRow(); inRow = false; }
    } else if (lower.startsWith("<td") || lower.startsWith("<th")) {
      if (inRow) { cells.push(currentLine); currentLine = ""; }
    } else if (lower === "</td>" || lower === "</th>") {
      // la cella corrente resta in currentLine; verrà spinta al prossimo <td>/</tr>
    } else if (lower.startsWith("<p") || lower.startsWith("<div")) {
      emitText();
    } else if (lower === "</p>" || lower === "</div>") {
      emitText();
    } else if (!lower.startsWith("<")) {
      currentLine += token;
    }
  }
  emitText();

  return blocks;
}

module.exports = { parseReceiptHtml, decodeEntities, cleanText };

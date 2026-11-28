/**
 * Aiuti per i test del ponte: cartelle temporanee, stampante finta che
 * registra cosa le si chiede, orologio finto.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

function cartellaProvvisoria(nome = "ponte") {
  return fs.mkdtempSync(path.join(os.tmpdir(), `skiptap-${nome}-`));
}

/** Stampante ESC/POS finta: scrive le righe come uscirebbero sulla carta (testo). */
function stampanteFinta(colonne = 48) {
  const righe = [];
  let tagli = 0;
  let cassetto = 0;
  let grande = false;
  return {
    righe,
    get tagli() {
      return tagli;
    },
    get cassetto() {
      return cassetto;
    },
    grandi: [],
    alignLeft() {},
    alignCenter() {},
    alignRight() {},
    bold() {},
    setTextDoubleHeight() {
      grande = true;
    },
    setTextDoubleWidth() {
      grande = true;
    },
    setTextNormal() {
      grande = false;
    },
    println(t) {
      righe.push(String(t));
      if (grande) this.grandi.push(String(t));
    },
    newLine() {
      righe.push("");
    },
    drawLine(c = "-") {
      righe.push(String(c).repeat(colonne));
    },
    leftRight(sx, dx) {
      const spazi = Math.max(1, colonne - String(sx).length - String(dx).length);
      righe.push(String(sx) + " ".repeat(spazi) + String(dx));
    },
    printQR(d) {
      righe.push(`[QR ${d}]`);
    },
    cut() {
      tagli++;
    },
    partialCut() {
      tagli++;
    },
    openCashDrawer() {
      cassetto++;
    },
  };
}

/** Orologio finto: `dormi` fa avanzare il tempo senza aspettare davvero. */
function orologioFinto(inizio = 1_000_000) {
  let adesso = inizio;
  return {
    ora: () => adesso,
    avanza(ms) {
      adesso += ms;
    },
    dormi: async (ms) => {
      adesso += ms;
    },
  };
}

module.exports = { cartellaProvvisoria, stampanteFinta, orologioFinto };

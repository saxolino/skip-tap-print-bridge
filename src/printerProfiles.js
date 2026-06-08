/**
 * printerProfiles — fonte unica di verità sulla COMPATIBILITÀ stampanti.
 *
 * Centralizza: marche/dialetti supportati, code page (encoding accenti + €),
 * larghezze carta (mm → colonne), e i default. Tutto ciò che riguarda "quale
 * stampante sappiamo pilotare e come" vive qui, così la UI dell'app e il
 * bridge restano allineati e aggiungere una stampante è una sola riga.
 */

const { PrinterTypes, CharacterSet } = require("node-thermal-printer");

/**
 * Marche/dialetti supportati → enum della libreria (tutti ESC/POS-family).
 * `epson` copre la stragrande maggioranza delle termiche generiche/cinesi
 * (cloni Epson). `star` serve alle Star in modalità nativa line-mode.
 * `generic` = alias di epson per chi non sa la marca.
 */
const BRANDS = {
  epson: PrinterTypes.EPSON,
  generic: PrinterTypes.EPSON,
  star: PrinterTypes.STAR,
  tanca: PrinterTypes.TANCA,
  daruma: PrinterTypes.DARUMA,
  brother: PrinterTypes.BROTHER,
};
const DEFAULT_BRAND = "epson";

/**
 * Code page supportate, esposte alla UI. La chiave è il valore salvato in
 * config/DB; il valore è l'enum della libreria. Default `pc858` = CP858:
 * Latin-1 occidentale CON il simbolo €, gestisce àèéìòù€ in modo
 * deterministico sulla quasi totalità delle termiche. Le altre sono fallback
 * per modelli che non montano CP858.
 */
const CODEPAGES = {
  pc858: CharacterSet.PC858_EURO, // €  + accenti latini — default IT/EU
  wpc1252: CharacterSet.WPC1252, // Windows-1252, molto diffusa
  iso8859_15: CharacterSet.ISO8859_15_LATIN9, // Latin-9 (ha €)
  pc850: CharacterSet.PC850_MULTILINGUAL, // multilingue senza €
  pc437: CharacterSet.PC437_USA, // ASCII esteso USA (fallback minimo)
};
const DEFAULT_CODEPAGE = "pc858";

/**
 * Larghezze carta supportate (mm → colonne caratteri a font A).
 * 58mm = 32 col, 80mm = 48 col. Sono le due larghezze standard del mercato.
 */
const PAPER_WIDTHS = {
  58: 32,
  80: 48,
};
const DEFAULT_WIDTH_MM = 80;

/** Risolve la marca (case-insensitive) → enum libreria, con fallback. */
function resolveBrand(brand) {
  const key = String(brand || "").toLowerCase();
  return BRANDS[key] || BRANDS[DEFAULT_BRAND];
}

/** Risolve la code page → enum libreria, con fallback al default. */
function resolveCodepage(codepage) {
  const key = String(codepage || "").toLowerCase();
  return CODEPAGES[key] || CODEPAGES[DEFAULT_CODEPAGE];
}

/** Risolve la larghezza (mm) → colonne caratteri, con fallback a 80mm. */
function resolveWidthCols(widthMm) {
  const mm = Number(widthMm);
  return PAPER_WIDTHS[mm] || PAPER_WIDTHS[DEFAULT_WIDTH_MM];
}

/** Liste per la UI (valori configurabili lato dashboard). */
const SUPPORTED = {
  brands: Object.keys(BRANDS),
  codepages: Object.keys(CODEPAGES),
  widths: Object.keys(PAPER_WIDTHS).map(Number),
  defaults: {
    brand: DEFAULT_BRAND,
    codepage: DEFAULT_CODEPAGE,
    widthMm: DEFAULT_WIDTH_MM,
  },
};

module.exports = {
  resolveBrand,
  resolveCodepage,
  resolveWidthCols,
  SUPPORTED,
  DEFAULT_BRAND,
  DEFAULT_CODEPAGE,
  DEFAULT_WIDTH_MM,
};

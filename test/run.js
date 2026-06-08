/**
 * Test minimali (no framework) dei moduli puri del bridge: renderer + profili.
 * Coprono i punti di compatibilità a rischio: decode accenti/€, righe a 2
 * colonne, separatori, QR, e la risoluzione di marca/codepage/larghezza.
 * Eseguibile con `npm test`. Esce con codice ≠0 al primo fallimento.
 */
const assert = require("assert");
const { parseReceiptHtml, decodeEntities } = require("../src/renderer");
const { resolveBrand, resolveCodepage, resolveWidthCols, SUPPORTED } = require("../src/printerProfiles");

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}\n    ${err.message}`);
    process.exit(1);
  }
}

// --- decode entità (il bug v1: numeriche scartate) ---
test("decodeEntities: numeriche decimali ed esadecimali + named", () => {
  assert.strictEqual(decodeEntities("Caff&#232;"), "Caffè"); // &#232; = è
  assert.strictEqual(decodeEntities("&#8364;5"), "€5"); // &#8364; = €
  assert.strictEqual(decodeEntities("&#x20AC;"), "€"); // hex euro
  assert.strictEqual(decodeEntities("a &amp; b &euro;"), "a & b €");
});

// --- righe a 2 colonne (voce ... prezzo) ---
test("parseReceiptHtml: riga tabella 2 celle → blocco columns", () => {
  const blocks = parseReceiptHtml("<body><table><tr><td>Carbonara</td><td>8,00</td></tr></table></body>");
  const col = blocks.find((b) => Array.isArray(b.columns));
  assert.ok(col, "atteso un blocco columns");
  assert.deepStrictEqual(col.columns, ["Carbonara", "8,00"]);
});

// --- separatore <hr> ---
test("parseReceiptHtml: <hr> → separator", () => {
  const blocks = parseReceiptHtml("<body><p>a</p><hr><p>b</p></body>");
  assert.ok(blocks.some((b) => b.separator === true));
});

// --- void tag stile JSX/XHTML: <hr /> e <br /> (con spazio) ---
test("parseReceiptHtml: <hr /> e <br /> (con spazio) gestiti", () => {
  const hr = parseReceiptHtml("<body><p>a</p><hr /><p>b</p></body>");
  assert.ok(hr.some((b) => b.separator === true), "<hr /> deve dare separator");
  const br = parseReceiptHtml("<body>riga1<br />riga2</body>");
  assert.ok(br.some((b) => b.text === "riga1"), "<br /> non deve perdere il testo");
  assert.ok(br.some((b) => b.text === "riga2"));
});

// --- QR via data-qr ---
test("parseReceiptHtml: data-qr → blocco qr", () => {
  const blocks = parseReceiptHtml('<body><div data-qr="https://skiptap.com/x">QR</div></body>');
  const qr = blocks.find((b) => b.qr);
  assert.ok(qr, "atteso un blocco qr");
  assert.strictEqual(qr.qr, "https://skiptap.com/x");
});

// --- accenti dentro al testo non vengono persi ---
test("parseReceiptHtml: accenti preservati nel testo", () => {
  const blocks = parseReceiptHtml("<body><h1>Caff&egrave; del Porto</h1></body>");
  assert.ok(blocks.some((b) => b.text === "Caffè del Porto"));
});

// --- profili: default + risoluzione valori ---
test("printerProfiles: default sensati", () => {
  assert.strictEqual(SUPPORTED.defaults.codepage, "pc858");
  assert.strictEqual(SUPPORTED.defaults.widthMm, 80);
  assert.strictEqual(SUPPORTED.defaults.brand, "epson");
});

test("printerProfiles: resolve con fallback su valori ignoti", () => {
  assert.strictEqual(resolveWidthCols(58), 32);
  assert.strictEqual(resolveWidthCols(80), 48);
  assert.strictEqual(resolveWidthCols(999), 48); // fallback 80mm
  assert.ok(resolveBrand("star")); // marca nota
  assert.strictEqual(resolveBrand("sconosciuta"), resolveBrand("epson")); // fallback
  assert.ok(resolveCodepage("pc858"));
  assert.strictEqual(resolveCodepage("xxx"), resolveCodepage("pc858")); // fallback
});

console.log(`\n  ${passed} test passati.\n`);

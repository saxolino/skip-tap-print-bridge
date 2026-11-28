/**
 * Tutte le rotte locali dietro la guardia: un altro sito non stampa, non
 * apre il cassetto e non cambia le stampanti; il sito Skip Tap continua a
 * usare quelle che chiama oggi (printService.ts: /health, /printers, /print,
 * /print-test); /configure e /discover chiedono anche il codice del ponte.
 */
const { test } = require("node:test");
const assert = require("node:assert");
const { creaApp } = require("../src/app");
const { normalizzaLocale } = require("../src/ponte/locale");
const { normalizePrinter } = require("../src/config");

const CODICE = "K7PQ2M9X";
const SKIPTAP = "https://skiptap.com";
const ALTRO = "https://sito-qualsiasi.example";

async function avvia() {
  const config = { printers: [{ name: "Cucina", interface: "tcp://192.168.1.60:9100", width: 80 }] };
  const stampe = [];
  const ponte = {
    leggiLocale: () => normalizzaLocale({ codiceAbbinamento: CODICE }),
    codice: () => CODICE,
    stato: () => [],
    salvaLocale() {},
    async ricarica() {},
  };
  const app = creaApp({
    config,
    saveConfig: () => true,
    normalizePrinter,
    ponte: () => ponte,
    printHtml: async (html, cfg) => (stampe.push({ html, nome: cfg.name }), { success: true }),
    printTest: async (cfg) => (stampe.push({ prova: cfg.name }), { success: true }),
    checkPrinter: async (cfg) => ({ name: cfg.name, status: "online" }),
    discoverAll: async () => ({ networkPrinters: [{ ip: "192.168.1.61", port: 9100 }], usbPrinters: [] }),
    systemTransportAvailable: () => false,
    SUPPORTED: { brands: ["epson"] },
    versione: "2.1.0",
    log: { log() {}, warn() {}, error() {} },
  });
  const server = await new Promise((r) => {
    const s = app.listen(0, "127.0.0.1", () => r(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const chiama = (metodo, percorso, { corpo, codice, origine, intestazioni = {} } = {}) =>
    fetch(base + percorso, {
      method: metodo,
      headers: {
        ...(corpo !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(codice ? { "X-Codice-Ponte": codice } : {}),
        ...(origine ? { Origin: origine } : {}),
        ...intestazioni,
      },
      body: corpo === undefined ? undefined : typeof corpo === "string" ? corpo : JSON.stringify(corpo),
    });
  return { server, chiama, config, stampe };
}

test("un altro sito: 403 su tutte le rotte, anche la domanda preliminare; niente stampa", async () => {
  const t = await avvia();
  try {
    for (const [metodo, percorso] of [["GET", "/health"], ["GET", "/printers"], ["OPTIONS", "/print"], ["OPTIONS", "/configure"], ["GET", "/discover"]]) {
      const r = await t.chiama(metodo, percorso, { origine: ALTRO });
      assert.strictEqual(r.status, 403, `${metodo} ${percorso}`);
      assert.strictEqual(r.headers.get("access-control-allow-origin"), null);
    }
    const p = await t.chiama("POST", "/print", { origine: ALTRO, corpo: { content: "<p>x</p>", type: "html" } });
    assert.strictEqual(p.status, 403);
    const c = await t.chiama("POST", "/print-test/Cucina", { origine: ALTRO });
    assert.strictEqual(c.status, 403);
    assert.strictEqual(t.stampe.length, 0);
  } finally {
    t.server.close();
  }
});

test("la dashboard Skip Tap usa come prima /health, /printers, /print e /print-test (senza codice)", async () => {
  const t = await avvia();
  try {
    const pre = await t.chiama("OPTIONS", "/print", { origine: SKIPTAP, intestazioni: { "Access-Control-Request-Private-Network": "true" } });
    assert.strictEqual(pre.status, 204);
    assert.strictEqual(pre.headers.get("access-control-allow-origin"), SKIPTAP);
    assert.strictEqual(pre.headers.get("access-control-allow-private-network"), "true");
    assert.strictEqual((await t.chiama("GET", "/health", { origine: SKIPTAP })).status, 200);
    assert.deepStrictEqual((await (await t.chiama("GET", "/printers", { origine: SKIPTAP })).json())[0].status, "online");
    assert.strictEqual((await t.chiama("POST", "/print", { origine: SKIPTAP, corpo: { content: "<p>x</p>", type: "html" } })).status, 200);
    assert.strictEqual((await t.chiama("POST", "/print-test/Cucina", { origine: SKIPTAP })).status, 200);
    // e un programma di questo PC (senza Origin)
    assert.strictEqual((await t.chiama("POST", "/print", { corpo: { content: "<p>y</p>", type: "html" } })).status, 200);
    assert.strictEqual(t.stampe.length, 3);
  } finally {
    t.server.close();
  }
});

test("/configure e /discover chiedono il codice del ponte, anche dalla dashboard", async () => {
  const t = await avvia();
  try {
    const nuova = { name: "Bar", interface: "tcp://192.168.1.61:9100" };
    assert.strictEqual((await t.chiama("POST", "/configure", { origine: SKIPTAP, corpo: nuova })).status, 401);
    assert.strictEqual((await t.chiama("DELETE", "/configure/Cucina", { origine: SKIPTAP })).status, 401);
    assert.strictEqual((await t.chiama("GET", "/discover", { origine: SKIPTAP })).status, 401);
    assert.strictEqual(t.config.printers.length, 1);

    assert.strictEqual((await t.chiama("POST", "/configure", { origine: SKIPTAP, codice: CODICE, corpo: nuova })).status, 200);
    assert.strictEqual((await t.chiama("POST", "/configure", { codice: CODICE, corpo: { name: "Cucina", interface: "tcp://192.168.1.62:9100" } })).status, 409, "stesso nome: niente doppioni");
    assert.strictEqual((await t.chiama("GET", "/discover", { codice: CODICE })).status, 200);
    assert.strictEqual((await t.chiama("DELETE", `/configure/${encodeURIComponent("Bar")}`, { codice: CODICE })).status, 200);
    assert.deepStrictEqual(t.config.printers.map((p) => p.name), ["Cucina"]);
  } finally {
    t.server.close();
  }
});

test("richieste rotte: 400, mai un crash", async () => {
  const t = await avvia();
  try {
    assert.strictEqual((await t.chiama("POST", "/print", { corpo: "{rotto" })).status, 400);
    assert.strictEqual((await t.chiama("DELETE", "/configure/%E0%A4%A", { codice: CODICE })).status, 400);
    assert.strictEqual((await t.chiama("GET", "/health")).status, 200);
  } finally {
    t.server.close();
  }
});

/**
 * Collegare col codice breve dell'admin: la pagina /collega risponde solo a sé
 * stessa su questo PC, il codice si spende solo dopo i controlli locali, una
 * chiamata sola, indirizzo controllato, e al primo avvio in una finestra lo
 * chiede il terminale.
 */
const { test } = require("node:test");
const assert = require("node:assert");
const { creaApp } = require("../src/app");
const { normalizzaLocale } = require("../src/ponte/locale");
const { normalizePrinter } = require("../src/config");
const { normalizzaCodice, codiceLeggibile, creaScambio, creaAbbina } = require("../src/ponte/abbina");
const { chiediCodiceAlPrimoAvvio } = require("../src/ponte/primoAvvio");

const PONTE = "K7PQ2M9X";
const TOKEN = "c".repeat(64);
const INDIRIZZO = `https://ridnraqlgqwhyzgyyrmw.supabase.co/functions/v1/print-cloud/${TOKEN}`;
const CODICE = "K7Q2M9XD3P";
const silenzio = { log() {}, warn() {}, error() {} };

function ponteFinto(iniziale = {}) {
  let locale = normalizzaLocale({ codiceAbbinamento: PONTE, ...iniziale });
  return {
    ricariche: 0,
    leggiLocale: () => JSON.parse(JSON.stringify(locale)),
    salvaLocale: (l) => {
      locale = normalizzaLocale(l);
    },
    codice: () => PONTE,
    stato: () => [],
    async ricarica() {
      this.ricariche++;
    },
  };
}

/** Il server Skip Tap finto: le stesse risposte della edge stampanti-abbina. */
function scambioFinto(risposte = {}) {
  const chiamate = [];
  const scambia = async (codice) => {
    chiamate.push(codice);
    if (risposte[codice]) return risposte[codice];
    return codice === CODICE ? { tipo: "ok", indirizzo: INDIRIZZO, stampante: "Pizzeria", locale: "Da Mario" } : { tipo: "sbagliato" };
  };
  return { scambia, chiamate };
}

async function avvia({ ponte = ponteFinto(), scambio = scambioFinto() } = {}) {
  const config = { printers: [{ name: "Cucina", interface: "tcp://192.168.1.60:9100", width: 80 }, { name: "Bar", interface: "tcp://192.168.1.61:9100", width: 58 }] };
  const app = creaApp({
    config,
    saveConfig: () => true,
    normalizePrinter,
    ponte: () => ponte,
    printHtml: async () => ({ success: true }),
    printTest: async () => ({ success: true }),
    checkPrinter: async (cfg) => ({ name: cfg.name, status: "online" }),
    discoverAll: async () => ({ networkPrinters: [], usbPrinters: [] }),
    systemTransportAvailable: () => false,
    SUPPORTED: { brands: ["epson"] },
    versione: "2.1.0",
    scambia: scambio.scambia,
    log: silenzio,
  });
  const server = await new Promise((r) => {
    const s = app.listen(0, "127.0.0.1", () => r(s));
  });
  const porta = server.address().port;
  const base = `http://127.0.0.1:${porta}`;
  const chiama = (metodo, percorso, { corpo, origine } = {}) =>
    fetch(base + percorso, {
      method: metodo,
      headers: {
        ...(corpo !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(origine ? { Origin: origine } : {}),
      },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
    });
  return { server, chiama, ponte, scambio, porta, propria: `http://127.0.0.1:${porta}` };
}

test("codice: si scrive come capita, ma non qualunque cosa", () => {
  assert.strictEqual(normalizzaCodice("k7q2 m9xd 3p"), CODICE);
  assert.strictEqual(normalizzaCodice(" K7Q2-M9XD-3P "), CODICE);
  assert.strictEqual(normalizzaCodice("SKIPTAP:STAMPANTE:K7Q2M9XD3P"), CODICE);
  assert.strictEqual(normalizzaCodice("K7Q2M9XD3O"), null); // la O non c'è
  assert.strictEqual(normalizzaCodice("K7Q2M9XD3"), null);
  assert.strictEqual(normalizzaCodice(12345), null);
  assert.strictEqual(codiceLeggibile(CODICE), "K7Q2 M9XD 3P");
});

test("la pagina si apre sul PC; da un altro sito o con un altro Host no", async () => {
  const { server, chiama, propria } = await avvia();
  try {
    const g = await chiama("GET", "/collega");
    assert.strictEqual(g.status, 200);
    const html = await g.text();
    assert.match(html, /Scrivi il codice che vedi nell'admin/);
    assert.match(html, /value="Cucina"/);
    assert.match(g.headers.get("content-security-policy"), /default-src 'none'/);
    assert.strictEqual(g.headers.get("x-frame-options"), "DENY");

    // DNS rebinding: un nome qualsiasi che punta a 127.0.0.1 (fetch non lascia cambiare Host: http a mano)
    const conHost = (host, metodo = "GET") =>
      new Promise((ok, ko) => {
        const r = require("http").request({ host: "127.0.0.1", port: server.address().port, path: "/collega", method: metodo, headers: { Host: host } }, (res) => {
          res.resume();
          ok(res.statusCode);
        });
        r.on("error", ko);
        r.end();
      });
    assert.strictEqual(await conHost("sito-cattivo.example:9100"), 403);
    assert.strictEqual(await conHost("sito-cattivo.example:9100", "POST"), 403);
    assert.strictEqual(await conHost(`localhost:${server.address().port}`), 200);
    // un altro sito aperto sul PC
    const altro = await chiama("POST", "/collega", { origine: "https://sito-qualsiasi.example", corpo: { stampante: "Cucina", codice: CODICE } });
    assert.strictEqual(altro.status, 403);
    // la dashboard Skip Tap non usa questa pagina (usa /skiptap col codice del ponte)
    const dash = await chiama("POST", "/collega", { origine: "https://skiptap.com", corpo: { stampante: "Cucina", codice: CODICE } });
    assert.strictEqual(dash.status, 403);
    // la stessa origine della pagina sì
    const mia = await chiama("POST", "/collega", { origine: propria, corpo: { stampante: "Cucina", codice: CODICE } });
    assert.strictEqual(mia.status, 200);
    // e l'origine propria NON apre le altre rotte
    assert.strictEqual((await chiama("POST", "/print", { origine: propria, corpo: { content: "<p>x</p>", type: "html" } })).status, 403);
  } finally {
    server.close();
  }
});

test("codice giusto: collegata, salvato l'indirizzo, cicli riaccesi; una chiamata sola", async () => {
  const { server, chiama, ponte, scambio, propria } = await avvia();
  try {
    const r = await chiama("POST", "/collega", { origine: propria, corpo: { stampante: "Cucina", codice: "k7q2 m9xd 3p" } });
    assert.strictEqual(r.status, 200);
    const d = await r.json();
    assert.strictEqual(d.ok, true);
    assert.match(d.messaggio, /«Cucina» stampa le comande di «Pizzeria» di Da Mario/);
    assert.deepStrictEqual(ponte.leggiLocale().comande, [{ stampante: "Cucina", indirizzo: INDIRIZZO }]);
    assert.strictEqual(ponte.ricariche, 1);
    assert.deepStrictEqual(scambio.chiamate, [CODICE]);
    assert.ok(!JSON.stringify(d).includes(TOKEN), "il codice della stampante non torna alla pagina");
  } finally {
    server.close();
  }
});

test("il codice non si spende se da qui si sa già che non va", async () => {
  const ponte = ponteFinto({ comande: [{ stampante: "Cucina", indirizzo: INDIRIZZO.replace(TOKEN, "d".repeat(64)) }] });
  const { server, chiama, scambio, propria } = await avvia({ ponte });
  try {
    const nonC = await chiama("POST", "/collega", { origine: propria, corpo: { stampante: "Forno", codice: CODICE } });
    assert.strictEqual(nonC.status, 404);
    const gia = await chiama("POST", "/collega", { origine: propria, corpo: { stampante: "Cucina", codice: CODICE } });
    assert.strictEqual(gia.status, 409);
    assert.strictEqual((await gia.json()).giaCollegata, true);
    const forma = await chiama("POST", "/collega", { origine: propria, corpo: { stampante: "Bar", codice: "1234" } });
    assert.strictEqual(forma.status, 400);
    assert.deepStrictEqual(scambio.chiamate, []);
    // con «sostituisci» sì
    const ok = await chiama("POST", "/collega", { origine: propria, corpo: { stampante: "Cucina", codice: CODICE, sostituisci: true } });
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(ponte.leggiLocale().comande[0].indirizzo, INDIRIZZO);
  } finally {
    server.close();
  }
});

test("il server dà un indirizzo non di Skip Tap: niente salvato", async () => {
  const scambio = scambioFinto({ [CODICE]: { tipo: "ok", indirizzo: `https://sito-cattivo.example/functions/v1/print-cloud/${TOKEN}` } });
  const { server, chiama, ponte, propria } = await avvia({ scambio });
  try {
    const r = await chiama("POST", "/collega", { origine: propria, corpo: { stampante: "Cucina", codice: CODICE } });
    assert.strictEqual(r.status, 502);
    assert.deepStrictEqual(ponte.leggiLocale().comande, []);
  } finally {
    server.close();
  }
});

test("sbagliato, troppi, rete giù: messaggi chiari; 5 sbagliati = un minuto di attesa anche qui", async () => {
  let ora = 1_000_000;
  const ponte = ponteFinto();
  const s = scambioFinto({ ZZZZ333333: { tipo: "troppi", riprovaTra: 600 }, ZZZZ444444: { tipo: "rete" } });
  const collega = creaAbbina({ ponte: () => ponte, stampanti: () => [{ name: "Cucina" }], scambia: s.scambia, log: silenzio, ora: () => ora });
  const t = await collega({ stampante: "Cucina", codice: "ZZZZ333333" });
  assert.strictEqual(t.stato, 429);
  assert.match(t.messaggio, /riprova tra 10 minuti/);
  const g = await collega({ stampante: "Cucina", codice: "ZZZZ444444" });
  assert.strictEqual(g.stato, 502);
  assert.match(g.messaggio, /Nuovo codice/);
  for (let i = 0; i < 5; i++) {
    const r = await collega({ stampante: "Cucina", codice: `ZZZZ22222${i + 2}` });
    assert.strictEqual(r.stato, 404);
    assert.match(r.messaggio, /Nuovo codice/);
  }
  const fermo = await collega({ stampante: "Cucina", codice: CODICE });
  assert.strictEqual(fermo.stato, 429);
  assert.strictEqual(s.chiamate.includes(CODICE), false);
  ora += 61_000;
  assert.strictEqual((await collega({ stampante: "Cucina", codice: CODICE })).ok, true);
});

test("lo scambio vero: POST con il codice, niente redirect, risposte del server tradotte", async () => {
  const visti = [];
  const risposta = (status, corpo, headers = {}) => new Response(JSON.stringify(corpo), { status, headers: { "Content-Type": "application/json", ...headers } });
  const coda = [
    risposta(200, { ok: true, indirizzo: INDIRIZZO, stampante: "Bar", carta: 80, locale: "Da Mario" }),
    risposta(404, { error: "codice_sbagliato" }),
    risposta(429, { error: "troppi_tentativi", riprova_tra: 412 }, { "Retry-After": "412" }),
    risposta(400, { error: "codice_non_valido" }),
    risposta(503, { error: "riprova" }),
  ];
  const scambia = creaScambio({
    base: "https://ridnraqlgqwhyzgyyrmw.supabase.co/",
    fetch: async (url, opz) => {
      visti.push({ url, opz });
      return coda.shift();
    },
  });
  assert.deepStrictEqual(await scambia(CODICE), { tipo: "ok", indirizzo: INDIRIZZO, stampante: "Bar", locale: "Da Mario" });
  assert.deepStrictEqual(await scambia(CODICE), { tipo: "sbagliato" });
  assert.deepStrictEqual(await scambia(CODICE), { tipo: "troppi", riprovaTra: 412 });
  assert.deepStrictEqual(await scambia(CODICE), { tipo: "non_valido" });
  assert.deepStrictEqual(await scambia(CODICE), { tipo: "rete" });
  assert.strictEqual(visti[0].url, "https://ridnraqlgqwhyzgyyrmw.supabase.co/functions/v1/stampanti-abbina");
  assert.strictEqual(visti[0].opz.method, "POST");
  assert.strictEqual(visti[0].opz.redirect, "error");
  assert.deepStrictEqual(JSON.parse(visti[0].opz.body), { codice: CODICE });
  const giu = creaScambio({ fetch: async () => { throw new Error("ECONNREFUSED"); } });
  assert.deepStrictEqual(await giu(CODICE), { tipo: "rete" });
});

test("primo avvio in una finestra: chiede stampante e codice; Invio salta", async () => {
  const ponte = ponteFinto();
  const s = scambioFinto();
  const collega = creaAbbina({ ponte: () => ponte, stampanti: () => [{ name: "Cucina" }, { name: "Bar" }], scambia: s.scambia, log: silenzio });
  const scritto = [];
  const risposte = ["2", "ZZZZ222222", "k7q2 m9xd 3p"];
  const fatto = await chiediCodiceAlPrimoAvvio({
    domanda: async () => risposte.shift(),
    scrivi: (t) => scritto.push(t),
    stampanti: () => [{ name: "Cucina" }, { name: "Bar" }],
    collegaConCodice: collega,
    indirizzoPagina: "http://localhost:9100/collega",
  });
  assert.strictEqual(fatto, true);
  assert.deepStrictEqual(ponte.leggiLocale().comande, [{ stampante: "Bar", indirizzo: INDIRIZZO }]);
  assert.ok(scritto.some((t) => /Codice sbagliato/.test(t)));
  assert.ok(scritto.some((t) => /localhost:9100\/collega/.test(t)));

  const salto = await chiediCodiceAlPrimoAvvio({
    domanda: async () => "",
    scrivi: () => {},
    stampanti: () => [{ name: "Cucina" }],
    collegaConCodice: collega,
    indirizzoPagina: "x",
  });
  assert.strictEqual(salto, false);
  assert.strictEqual(
    await chiediCodiceAlPrimoAvvio({ domanda: async () => "x", scrivi: () => {}, stampanti: () => [], collegaConCodice: collega, indirizzoPagina: "x" }),
    false,
  );
});

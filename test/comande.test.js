/**
 * Comande dalla coda del server: blocchi, ciclo, giornale.
 * La coda finta segue le regole del DB di skip-tap-flow (claim_printer_job /
 * complete_printer_job, migrazione 20261106233000): ogni richiesta consuma un
 * tentativo, senza conferma la comanda si riconsegna dopo 90 s, al terzo
 * tentativo fallito è «failed».
 */
const { test } = require("node:test");
const assert = require("node:assert");
const http = require("node:http");
const path = require("node:path");

const { blocchiDaDoc, bloccoDelPonte } = require("../src/comande/blocchi");
const { renderBlocks } = require("../src/escposRender");
const { creaCicloComande, macchinaComande } = require("../src/comande/ciclo");
const { creaGiornale } = require("../src/ponte/giornale");
const { creaClienteSkipTap } = require("../src/ponte/skiptap");
const { cartellaProvvisoria, stampanteFinta, orologioFinto } = require("./aiuti");
const fixture = require("./fixtures/comande-dal-server.json");

const CODICE = "c".repeat(64);
const INDIRIZZO = `https://esempio.supabase.co/functions/v1/print-cloud/${CODICE}`;
const CUCINA = { name: "Cucina", interface: "tcp://192.168.1.60:9100", width: 80 };

// ------------------------------------------------------------------ blocchi --

test("ogni comanda del server esce con tutte le sue righe (contro il testo semplice del server)", () => {
  for (const es of fixture.esempi) {
    const colonne = es.doc.columns;
    const carta = stampanteFinta(colonne);
    renderBlocks(carta, blocchiDaDoc(es.doc));
    const attese = es.text.split("\n").map((r) => r.trim()).filter(Boolean);
    const uscite = carta.righe.map((r) => r.trim()).filter(Boolean);
    assert.deepStrictEqual(uscite, attese, `esempio «${es.nome}»`);
    // Il taglio finale lo fa printer.js; restano solo quelli tra una copia e l'altra.
    const tagliDelDoc = es.doc.blocks.filter((b) => b.type === "cut").length;
    assert.strictEqual(carta.tagli, tagliDelDoc - 1, `esempio «${es.nome}»: tagli`);
  }
});

test("i blocchi grandi restano grandi, i separatori col loro carattere", () => {
  assert.deepStrictEqual(bloccoDelPonte({ type: "text", text: "TAV 12 · 4p", size: 2, bold: true, align: "left" }), {
    text: "TAV 12 · 4p",
    align: "left",
    bold: true,
    size: "large",
  });
  assert.deepStrictEqual(bloccoDelPonte({ type: "separator", char: "=" }), { separator: true, char: "=" });
  assert.deepStrictEqual(bloccoDelPonte({ type: "row", left: "2 Spritz", right: "BAR", bold: true }), {
    columns: ["2 Spritz", "BAR"],
    bold: true,
  });
  assert.strictEqual(bloccoDelPonte({ type: "sconosciuto" }), null);
  // un taglio in mezzo (più copie) resta, quello in fondo si toglie
  const b = blocchiDaDoc({ blocks: [{ type: "text", text: "a" }, { type: "cut" }, { type: "text", text: "b" }, { type: "feed", lines: 2 }, { type: "cut" }] });
  assert.deepStrictEqual(b.map((x) => (x.cut ? "TAGLIO" : x.text ?? `feed${x.feed}`)), ["a", "TAGLIO", "b", "feed2"]);
});

// ------------------------------------------------------- coda finta (DB) --

function codaFinta(orologio) {
  const lavori = [];
  return {
    lavori,
    chiamate: [],
    giu: false,
    aggiungi(id) {
      lavori.push({ id, stato: "pending", tentativi: 0, consegnata: 0, errore: null, doc: fixture.esempi[0].doc });
    },
    lavoro(id) {
      return lavori.find((l) => l.id === id);
    },
    async chiediComanda(indirizzo) {
      this.chiamate.push("GET");
      if (this.giu) return { tipo: "riprova", motivo: "503" };
      if (indirizzo !== INDIRIZZO) return { tipo: "non_autorizzato" };
      const adesso = orologio.ora();
      for (const l of lavori) {
        if (l.stato === "printing" && adesso - l.consegnata > 90000 && l.tentativi >= 3) l.stato = "failed";
      }
      const l = lavori.find((x) => x.stato === "pending" || (x.stato === "printing" && adesso - x.consegnata > 90000));
      if (!l) return { tipo: "ok", dati: { job: null } };
      l.stato = "printing";
      l.tentativi++;
      l.consegnata = adesso;
      return { tipo: "ok", dati: { job: { id: l.id, kind: "comanda", attempts: l.tentativi, doc: l.doc, text: "" } } };
    },
    async confermaComanda(_indirizzo, jobId, ok, errore) {
      this.chiamate.push(`POST ${ok ? "ok" : "ko"}`);
      if (this.giu) return { tipo: "riprova", motivo: "503" };
      const l = lavori.find((x) => x.id === jobId && x.stato === "printing");
      if (!l) return { tipo: "non_trovato", dati: { ok: false, result: "not_found" } };
      if (ok) l.stato = "completed";
      else {
        l.stato = l.tentativi < 3 ? "pending" : "failed";
        l.errore = errore;
      }
      return { tipo: "ok", dati: { ok: true, result: l.stato } };
    },
  };
}

function preparaCiclo({ stampa, raggiungibile = async () => true, cartella = cartellaProvvisoria("comande") } = {}) {
  const orologio = orologioFinto();
  const coda = codaFinta(orologio);
  const giornale = creaGiornale(path.join(cartella, "giornale.json"), { ora: orologio.ora });
  const stampate = [];
  const ciclo = creaCicloComande({
    indirizzo: INDIRIZZO,
    stampante: CUCINA,
    server: coda,
    stampa: stampa || (async (blocchi) => (stampate.push(blocchi), { success: true })),
    raggiungibile,
    giornale,
    dormi: orologio.dormi,
    ora: orologio.ora,
    log: { log() {}, warn() {}, error() {} },
  });
  async function gira(n) {
    for (let i = 0; i < n; i++) orologio.avanza(await ciclo.passo());
  }
  return { orologio, coda, giornale, ciclo, stampate, gira, cartella };
}

test("macchina delle comande: un evento fuori posto non cambia stato", () => {
  assert.deepStrictEqual(macchinaComande.passa("controllo", "COMANDA"), { stato: "controllo", cambiato: false });
  assert.strictEqual(macchinaComande.passa("stampo", "FINITA").stato, "confermo");
});

test("chiede, stampa, conferma: due comande escono una volta sola", async () => {
  const t = preparaCiclo();
  t.coda.aggiungi("11111111-0000-0000-0000-000000000001");
  t.coda.aggiungi("11111111-0000-0000-0000-000000000002");
  await t.gira(12);
  assert.strictEqual(t.stampate.length, 2);
  assert.deepStrictEqual(t.coda.lavori.map((l) => l.stato), ["completed", "completed"]);
  assert.strictEqual(t.giornale.tutte().length, 0, "il giornale si svuota dopo la conferma");
});

test("stampante spenta: non chiede comande (non brucia i tentativi)", async () => {
  const t = preparaCiclo({ raggiungibile: async () => false });
  t.coda.aggiungi("22222222-0000-0000-0000-000000000001");
  await t.gira(20);
  assert.strictEqual(t.coda.chiamate.length, 0);
  assert.strictEqual(t.coda.lavori[0].tentativi, 0);
});

test("conferma persa: alla riconsegna NON ristampa, conferma e basta", async () => {
  const t = preparaCiclo();
  t.coda.aggiungi("33333333-0000-0000-0000-000000000001");
  await t.gira(3); // controllo → chiedo → stampo
  assert.strictEqual(t.stampate.length, 1);
  t.coda.giu = true; // la conferma non arriva
  await t.gira(4);
  assert.strictEqual(t.coda.lavori[0].stato, "printing");
  assert.strictEqual(t.giornale.tutte().length, 1, "l'esito resta sul giornale");
  t.coda.giu = false;
  await t.gira(6);
  assert.strictEqual(t.stampate.length, 1, "una sola stampa");
  assert.strictEqual(t.coda.lavori[0].stato, "completed");
});

test("ponte riavviato dopo la stampa: il giornale su disco evita la seconda stampa", async () => {
  const cartella = cartellaProvvisoria("riavvio");
  const prima = preparaCiclo({ cartella });
  prima.coda.aggiungi("44444444-0000-0000-0000-000000000001");
  prima.coda.giu = false;
  await prima.gira(3); // stampata, conferma non ancora mandata
  assert.strictEqual(prima.stampate.length, 1);
  // «riavvio»: ciclo nuovo, stesso giornale su disco, la coda riconsegna dopo 90 s
  const dopo = preparaCiclo({ cartella });
  dopo.coda.lavori.push({ ...prima.coda.lavori[0], consegnata: dopo.orologio.ora() - 95000 });
  await dopo.gira(8);
  assert.strictEqual(dopo.stampate.length, 0, "non ristampata");
  assert.strictEqual(dopo.coda.lavori[0].stato, "completed");
});

test("carta finita: riprova qui dentro i 90 s, poi la rimette in coda con l'errore; mai persa", async () => {
  let tentativi = 0;
  const t = preparaCiclo({
    stampa: async () => {
      tentativi++;
      return tentativi <= 3 ? { success: false, error: "Carta finita" } : { success: true };
    },
  });
  t.coda.aggiungi("55555555-0000-0000-0000-000000000001");
  const inizio = t.orologio.ora();
  await t.gira(3); // controllo, chiedo, stampo (3 prove qui)
  assert.strictEqual(tentativi, 3);
  assert.ok(t.orologio.ora() - inizio < 90000, "i tentativi qui stanno nei 90 s del server");
  await t.gira(1); // conferma ko
  assert.strictEqual(t.coda.lavori[0].stato, "pending");
  assert.strictEqual(t.coda.lavori[0].errore, "Carta finita");
  await t.gira(8);
  assert.strictEqual(t.coda.lavori[0].stato, "completed");
  assert.strictEqual(t.coda.lavori[0].tentativi, 2);
});

test("indirizzo non più valido (401): si ferma e riprova ogni minuto", async () => {
  const t = preparaCiclo();
  const cicloSbagliato = creaCicloComande({
    indirizzo: INDIRIZZO.replace("c".repeat(64), "d".repeat(64)),
    stampante: CUCINA,
    server: t.coda,
    stampa: async () => ({ success: true }),
    raggiungibile: async () => true,
    giornale: t.giornale,
    dormi: t.orologio.dormi,
    log: { log() {}, warn() {}, error() {} },
  });
  await cicloSbagliato.passo();
  const attesa = await cicloSbagliato.passo();
  assert.strictEqual(cicloSbagliato.stato().stato, "fermo");
  assert.strictEqual(attesa, 60000);
});

// ---------------------------------------------- cliente HTTP vero, server finto --

test("cliente Skip Tap: GET/POST come print-cloud, risposte classificate", async () => {
  let ultimoCorpo = null;
  const server = http.createServer((req, res) => {
    let corpo = "";
    req.on("data", (c) => (corpo += c));
    req.on("end", () => {
      if (req.url.endsWith("/giu")) return res.writeHead(503).end("Riprova tra poco");
      if (!req.url.includes(CODICE)) return res.writeHead(401).end("Stampante non riconosciuta");
      res.setHeader("Content-Type", "application/json");
      if (req.method === "GET") return res.end(JSON.stringify({ job: null, printer: { name: "Cucina", paper_width: 80 } }));
      ultimoCorpo = JSON.parse(corpo);
      return res.writeHead(404).end(JSON.stringify({ ok: false, result: "not_found" }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}/functions/v1/print-cloud/`;
  const cliente = creaClienteSkipTap({ attesaMs: 2000 });
  try {
    assert.deepStrictEqual(await cliente.chiediComanda(base + CODICE), { tipo: "ok", dati: { job: null, printer: { name: "Cucina", paper_width: 80 } } });
    assert.deepStrictEqual(await cliente.chiediComanda(base + "e".repeat(64)), { tipo: "non_autorizzato" });
    assert.strictEqual((await cliente.chiediComanda(`${base}${CODICE}/giu`)).tipo, "riprova");
    const r = await cliente.confermaComanda(base + CODICE, "abc", false, "Carta finita");
    assert.strictEqual(r.tipo, "non_trovato");
    assert.deepStrictEqual(ultimoCorpo, { job_id: "abc", ok: false, error: "Carta finita" });
    assert.strictEqual((await cliente.chiediComanda("http://127.0.0.1:1/x")).tipo, "riprova");
  } finally {
    server.close();
  }
});

test("la stampante che ha risposto non si ridomanda per 30 s (la usa anche il vecchio programma)", async () => {
  let prove = 0;
  const t = preparaCiclo({ raggiungibile: async () => (prove++, true) });
  for (let i = 0; i < 5; i++) t.coda.aggiungi(`66666666-0000-0000-0000-00000000000${i}`);
  await t.gira(20);
  assert.strictEqual(t.stampate.length, 5);
  assert.ok(prove <= 2, `domande alla stampante: ${prove}`);
});

test("giornale: la pulizia all'avvio toglie solo le comande vecchie, mai gli esiti fiscali", () => {
  const cartella = cartellaProvvisoria("pulizia");
  const orologio = orologioFinto();
  const g = creaGiornale(path.join(cartella, "giornale.json"), { ora: orologio.ora });
  g.metti("comanda:vecchia", { ok: true });
  g.metti("fiscale:scontrino:abc", { tipo: "scontrino", id: "abc", esito: { esito: "stampato" } });
  g.metti("fiscale:fermo", { dettaglio: "totale diverso" });
  orologio.avanza(5 * 60 * 60 * 1000); // PC spento tutta la notte
  const dopo = creaGiornale(path.join(cartella, "giornale.json"), { ora: orologio.ora });
  assert.strictEqual(dopo.pulisci(4 * 60 * 60 * 1000, "comanda:"), 1);
  assert.deepStrictEqual(dopo.tutte().map((v) => v.chiave).sort(), ["fiscale:fermo", "fiscale:scontrino:abc"]);
  assert.throws(() => dopo.pulisci(1000), /prefisso/);
});

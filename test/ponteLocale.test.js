/**
 * Un codice per il locale (docs/modules/stampanti-ponte-del-locale.md di
 * skip-tap-flow): collegamento col codice del locale, cassa-ponte sempre con
 * quel codice, elenco delle stampanti chiamate per nome nell'admin, «Scollegato
 * dall'admin», numero e MAC nel rapporto, foglietto «STAMPANTE N».
 * Server finti: il server vero non è ancora pubblicato.
 */
const { test } = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { normalizzaLocale, indirizzoCassaPonte } = require("../src/ponte/locale");
const { creaScambio, creaAbbina } = require("../src/ponte/abbina");
const { creaSincro, SCOLLEGATO } = require("../src/ponte/sincro");
const { avviaPonte } = require("../src/ponte/avvio");
const { creaScoperta, blocchiFoglietto } = require("../src/scoperta/avvio");
const { creaApp } = require("../src/app");
const { normalizePrinter } = require("../src/config");
const { cartellaProvvisoria } = require("./aiuti");

const silenzio = { log() {}, warn() {}, error() {} };
const BASE = "https://ridnraqlgqwhyzgyyrmw.supabase.co/functions/v1/";
const PONTE = "e".repeat(64);
const IND_PONTE = `${BASE}cassa-ponte/${PONTE}`;
const CODICE = "K7Q2M9XD3P";
const coda = (c) => `${BASE}print-cloud/${c.repeat(64)}`;
const CUCINA = { id: "11111111-2222-3333-4444-555555555551", nome: "Cucina", indirizzo: coda("1"), ip: "192.168.1.50", porta: 9100, carta: 80, marca: "epson" };
const BAR = { id: "11111111-2222-3333-4444-555555555552", nome: "Bar", indirizzo: coda("2"), ip: "192.168.1.51", porta: 9100, carta: 58, marca: "star" };

function ponteFinto(iniziale = {}) {
  let locale = normalizzaLocale({ codiceAbbinamento: "K7PQ2M9X", ...iniziale });
  return {
    ricariche: 0,
    leggiLocale: () => JSON.parse(JSON.stringify(locale)),
    salvaLocale: (l) => {
      locale = normalizzaLocale(l);
    },
    codice: () => "K7PQ2M9X",
    stato: () => [],
    async ricarica() {
      this.ricariche++;
    },
  };
}

const collegato = (extra = {}) => ({ ponte: { codice: PONTE, indirizzo: IND_PONTE, locale: "Ristorante Demo" }, ...extra });

// ------------------------------------------------------------ collegamento --

test("scambio: la risposta del codice del locale si riconosce da tipo «ponte»", async () => {
  const scambia = creaScambio({
    fetch: async () =>
      new Response(JSON.stringify({ ok: true, tipo: "ponte", ponte: PONTE, indirizzo_ponte: IND_PONTE, locale: "Ristorante Demo" }), { status: 200 }),
  });
  assert.deepStrictEqual(await scambia(CODICE), { tipo: "ponte", ponte: PONTE, indirizzo: IND_PONTE, locale: "Ristorante Demo" });
});

test("codice del locale: salvato, nessuna stampante da scegliere, «Collegato a <locale>», poi elenco e ricerca", async () => {
  const p = ponteFinto({ scollegato: true });
  let dopo = 0;
  const collega = creaAbbina({
    ponte: () => p,
    stampanti: () => [],
    scambia: async () => ({ tipo: "ponte", ponte: PONTE, indirizzo: IND_PONTE, locale: "Ristorante Demo" }),
    dopoPonte: async () => {
      dopo++;
    },
    log: silenzio,
  });
  const r = await collega({ codice: "k7q2 m9xd 3p" });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.ponte, true);
  assert.strictEqual(r.messaggio, "Collegato a Ristorante Demo");
  assert.ok(!JSON.stringify(r).includes(PONTE), "il codice del locale non torna alla pagina");
  const l = p.leggiLocale();
  assert.deepStrictEqual(l.ponte, { codice: PONTE, indirizzo: IND_PONTE, locale: "Ristorante Demo" });
  assert.strictEqual(l.scollegato, false);
  assert.strictEqual(p.ricariche, 1);
  await new Promise((ok) => setImmediate(ok));
  assert.strictEqual(dopo, 1);
});

test("codice del locale dal server non valido (altro server, codice che non torna): niente salvato", async () => {
  for (const cattivo of [
    { tipo: "ponte", ponte: PONTE, indirizzo: `https://sito-cattivo.example/functions/v1/cassa-ponte/${PONTE}`, locale: "X" },
    { tipo: "ponte", ponte: PONTE, indirizzo: `${BASE}cassa-ponte/${"f".repeat(64)}`, locale: "X" },
    { tipo: "ponte", ponte: "corto", indirizzo: IND_PONTE, locale: "X" },
  ]) {
    const p = ponteFinto();
    const r = await creaAbbina({ ponte: () => p, stampanti: () => [], scambia: async () => cattivo, log: silenzio })({ codice: CODICE });
    assert.strictEqual(r.stato, 502);
    assert.strictEqual(p.leggiLocale().ponte, null);
  }
});

test("codice di UNA stampante senza sceglierla: va bene con una stampante sola sul PC, se no lo dice", async () => {
  const una = ponteFinto();
  const scambia = async () => ({ tipo: "ok", indirizzo: coda("c"), stampante: "Cucina", locale: "Da Mario" });
  const r1 = await creaAbbina({ ponte: () => una, stampanti: () => [{ name: "Termica" }], scambia, log: silenzio })({ codice: CODICE });
  assert.strictEqual(r1.ok, true);
  assert.deepStrictEqual(una.leggiLocale().comande, [{ stampante: "Termica", indirizzo: coda("c") }]);
  const due = ponteFinto();
  const r2 = await creaAbbina({ ponte: () => due, stampanti: () => [{ name: "A" }, { name: "B" }], scambia, log: silenzio })({ codice: CODICE });
  assert.strictEqual(r2.stato, 409);
  assert.match(r2.messaggio, /scegli quale stampante/);
});

test("collegato col codice del locale: cassa-ponte SEMPRE col codice del locale; scollegato: nessuno", () => {
  const manuale = { comande: [{ stampante: "Cucina", indirizzo: coda("9") }] };
  assert.strictEqual(indirizzoCassaPonte(normalizzaLocale({ ...manuale, ...collegato() })), IND_PONTE);
  assert.strictEqual(indirizzoCassaPonte(normalizzaLocale({ ...manuale, scollegato: true })), null);
  assert.match(indirizzoCassaPonte(normalizzaLocale(manuale)), /cassa-ponte\/9{64}$/, "senza codice del locale, come prima");
});

// ------------------------------------------------------------ elenco ---------

function serverFinto(risposte) {
  const chiamate = [];
  return {
    chiamate,
    async cassaPonte(indirizzo, azione, corpo) {
      chiamate.push({ indirizzo, azione, corpo });
      const r = risposte.shift();
      return typeof r === "function" ? r(azione) : r;
    },
  };
}

test("elenco delle stampanti: aggiunte, aggiornate, tolte solo quelle venute dal locale; voci rotte saltate", async () => {
  const p = ponteFinto(collegato({ comande: [{ stampante: "A mano", indirizzo: coda("9") }] }));
  const srv = serverFinto([
    { tipo: "ok", dati: { stampanti: [CUCINA, BAR, { id: "rotta", nome: "X" }, { ...BAR, id: "11111111-2222-3333-4444-555555555553", ip: "8.8.8.8" }] } },
    { tipo: "ok", dati: { stampanti: [{ ...CUCINA, nome: "Cucina 1", porta: 9101 }] } },
    { tipo: "ok", dati: { stampanti: [{ ...CUCINA, nome: "Cucina 1", porta: 9101 }] } },
  ]);
  const s = creaSincro({ ponte: () => p, server: srv, log: silenzio });
  assert.deepStrictEqual(await s.giro(), { fatto: true, cambiato: true, stampanti: 2 });
  assert.strictEqual(srv.chiamate[0].indirizzo, IND_PONTE);
  assert.strictEqual(srv.chiamate[0].azione, "stampanti");
  assert.deepStrictEqual(p.leggiLocale().stampantiDalPonte.map((x) => x.nome), ["Cucina", "Bar"]);
  await s.giro();
  const l = p.leggiLocale();
  assert.deepStrictEqual(l.stampantiDalPonte.map((x) => [x.nome, x.porta]), [["Cucina 1", 9101]], "Bar tolta, Cucina aggiornata");
  assert.deepStrictEqual(l.comande, [{ stampante: "A mano", indirizzo: coda("9") }], "quella a mano resta");
  assert.strictEqual(p.ricariche, 2);
  assert.deepStrictEqual(await s.giro(), { fatto: true, cambiato: false, stampanti: 1 });
  assert.strictEqual(p.ricariche, 2, "niente di nuovo: niente riaccensione");
});

test("scollegato dall'admin (401): si ferma, dimentica codice e stampanti del locale", async () => {
  const p = ponteFinto(collegato({ stampantiDalPonte: [CUCINA], comande: [{ stampante: "A mano", indirizzo: coda("9") }] }));
  const s = creaSincro({ ponte: () => p, server: serverFinto([{ tipo: "non_autorizzato" }]), log: silenzio });
  assert.deepStrictEqual(await s.giro(), { fatto: true, revocato: true });
  const l = p.leggiLocale();
  assert.strictEqual(l.ponte, null);
  assert.deepStrictEqual(l.stampantiDalPonte, []);
  assert.strictEqual(l.scollegato, true);
  assert.strictEqual(indirizzoCassaPonte(l), null, "niente scontrini");
  assert.strictEqual(SCOLLEGATO, "Scollegato dall'admin: scrivi un codice nuovo");
  assert.deepStrictEqual(await creaSincro({ ponte: () => p, server: serverFinto([]), log: silenzio }).giro(), { fatto: false }, "senza codice non chiede");
});

test("le stampanti venute dal locale ricevono le comande (un ciclo ciascuna, con ip, porta, carta e marca del server)", async () => {
  const cartella = cartellaProvvisoria("dal-locale");
  require("fs").writeFileSync(path.join(cartella, "locale.json"), JSON.stringify(collegato({ stampantiDalPonte: [CUCINA, BAR] })));
  const viste = [];
  const p = avviaPonte({
    config: { printers: [] },
    cartella,
    stampa: async () => ({ success: true }),
    raggiungibile: async (cfg) => (viste.push(cfg), false),
    server: { cassaPonte: async () => ({ tipo: "riprova", motivo: "prova" }), chiediComanda: async () => ({ tipo: "riprova" }), confermaComanda: async () => ({ tipo: "riprova" }) },
    log: silenzio,
  });
  try {
    await new Promise((ok) => setTimeout(ok, 50));
    const comande = p.stato().filter((c) => c.tipo === "comande");
    assert.deepStrictEqual(comande.map((c) => [c.stampante, c.da]), [["Cucina", "dal_locale"], ["Bar", "dal_locale"]]);
    const bar = viste.find((c) => c.name === "Bar");
    assert.deepStrictEqual([bar.interface, bar.width, bar.brand], ["tcp://192.168.1.51:9100", 58, "star"]);
    assert.ok(p.stato().some((c) => c.tipo === "fiscale"), "e il ciclo fiscale col codice del locale");
  } finally {
    await p.ferma();
  }
});

// ------------------------------------------------- rapporto e foglietto --------

function scenario({ locale = collegato(), certe = ["192.168.1.60", "192.168.1.61"], arp = [] } = {}) {
  const p = ponteFinto(locale);
  const inviati = [];
  const stampati = [];
  const rete = { 9100: ["192.168.1.50", "192.168.1.60", "192.168.1.61", "192.168.1.70", "192.168.1.81"], 80: ["192.168.1.70", "192.168.1.81"], arp };
  let dopoRapporto = 0;
  const crea = () =>
    creaScoperta({
      ponte: p,
      config: { printers: [{ name: "Manuale", interface: "tcp://192.168.1.61:9100" }] },
      salvaConfig: () => true,
      cerca: async () => ({ 9100: [...rete[9100]], 80: [...rete[80]] }),
      riconosci: async (ip) =>
        ip === "192.168.1.81"
          ? { tipo: "fiscale", driver: "custom-xml", certo: true, indirizzo: ip, porta: 80, modello: "Custom / ITAL Retail", matricola: "99MEX012345" }
          : ip === "192.168.1.70"
            ? { tipo: "fiscale", driver: "custom-xml", certo: false, indirizzo: ip, porta: 80, modello: "forse Custom (chiede la matricola)" }
            : null,
      arp: () => rete.arp,
      raggiungibile: async () => true,
      server: { cassaPonte: async (_i, azione, corpo) => (inviati.push({ azione, corpo }), { tipo: "ok", dati: {} }) },
      stampanteCerta: async (ip) => certe.includes(ip),
      stampa: async (blocchi, cfg) => (stampati.push({ blocchi, cfg }), { success: true }),
      dopoRapporto: async () => {
        dopoRapporto++;
      },
      log: silenzio,
    });
  return { p, inviati, stampati, rete, crea, dopoRapporto: () => dopoRapporto };
}

test("rapporto: numero e MAC per ogni stampante delle comande, configurata se chiamata per nome o a mano, mai le fiscali", async () => {
  const t = scenario({
    locale: collegato({ stampantiDalPonte: [CUCINA] }),
    arp: [{ indirizzo: "192.168.1.60", mac: "00:11:62:0a:0b:0c" }],
  });
  const r = await t.crea().giro();
  const comande = r.trovate.filter((x) => x.tipo === "comande");
  assert.deepStrictEqual(
    comande.map((x) => [x.indirizzo, x.numero, x.configurata, x.mac || null]),
    [
      ["192.168.1.50", 1, true, null],
      ["192.168.1.60", 2, false, "00:11:62:0a:0b:0c"],
      ["192.168.1.61", 3, true, null],
    ],
  );
  assert.ok(!comande.some((x) => x.indirizzo === "192.168.1.70" || x.indirizzo === "192.168.1.81"), "né la fiscale né la «forse fiscale»");
  assert.strictEqual(t.inviati[0].azione, "rilevate");
  assert.strictEqual(t.dopoRapporto(), 1, "dopo il rapporto si chiede l'elenco");
  assert.deepStrictEqual(t.p.leggiLocale().numeri, { "ip:192.168.1.50:9100": 1, "mac:00:11:62:0a:0b:0c": 2, "ip:192.168.1.61:9100": 3 });
});

test("numero stabile: stessa stampante (stesso MAC) a un altro indirizzo tiene il suo numero, anche dopo un riavvio", async () => {
  const t = scenario({ arp: [{ indirizzo: "192.168.1.60", mac: "00:11:62:0a:0b:0c" }] });
  await t.crea().giro();
  t.rete[9100] = ["192.168.1.66", "192.168.1.50"];
  t.rete.arp = [{ indirizzo: "192.168.1.66", mac: "00:11:62:0a:0b:0c" }];
  const r = await t.crea().giro(); // programma riavviato: numeri da locale.json
  const n = Object.fromEntries(r.trovate.filter((x) => x.tipo === "comande").map((x) => [x.indirizzo, x.numero]));
  assert.deepStrictEqual(n, { "192.168.1.66": 2, "192.168.1.50": 1 });
});

test("foglietto «STAMPANTE N»: una volta, solo su stampanti certe non configurate, solo col codice del locale", async () => {
  assert.deepStrictEqual(blocchiFoglietto(2).map((b) => b.text || "").filter(Boolean), ["STAMPANTE 2", "Dalle un nome nell'admin di Skip Tap › Stampanti"]);
  assert.strictEqual(blocchiFoglietto(2)[0].size, "large");

  const t = scenario({ certe: ["192.168.1.50", "192.168.1.60", "192.168.1.61", "192.168.1.70", "192.168.1.81"] });
  await t.crea().giro();
  // .61 è a mano (configurata), .70 è «forse fiscale», .81 è la fiscale: solo .50 e .60
  assert.deepStrictEqual(t.stampati.map((x) => [x.cfg.interface, x.blocchi[0].text]), [
    ["tcp://192.168.1.50:9100", "STAMPANTE 1"],
    ["tcp://192.168.1.60:9100", "STAMPANTE 2"],
  ]);
  await t.crea().giro(); // e dopo un riavvio non ristampa
  assert.strictEqual(t.stampati.length, 2);

  const incerta = scenario({ certe: [] });
  await incerta.crea().giro();
  assert.strictEqual(incerta.stampati.length, 0, "porta aperta ma non una stampante certa: niente foglietto");
  const senzaPonte = scenario({ locale: {}, certe: ["192.168.1.50"] });
  await senzaPonte.crea().giro();
  assert.strictEqual(senzaPonte.stampati.length, 0, "senza il codice del locale: niente foglietto");
});

// ------------------------------------------------------------ pagina ----------

async function pagina(statoLocale, trovate) {
  const p = ponteFinto(statoLocale);
  const app = creaApp({
    config: { printers: [] },
    saveConfig: () => true,
    normalizePrinter,
    ponte: () => p,
    printHtml: async () => ({ success: true }),
    printTest: async () => ({ success: true }),
    checkPrinter: async () => ({}),
    discoverAll: async () => ({ networkPrinters: [], usbPrinters: [] }),
    systemTransportAvailable: () => false,
    SUPPORTED: {},
    versione: "2.1.0",
    ultimaRicerca: () => (trovate === undefined ? null : { trovate }),
    log: silenzio,
  });
  const server = await new Promise((r) => {
    const s = app.listen(0, "127.0.0.1", () => r(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const html = await (await fetch(`${base}/collega`)).text();
    const stato = await (await fetch(`${base}/collega/stato`)).json();
    return { html, stato };
  } finally {
    server.close();
  }
}

test("pagina «Stampanti Skip Tap»: le stesse parole dell'app (Collegato a…, Trovate N…, Scollegato dall'admin…)", async () => {
  const nuovo = await pagina({});
  assert.match(nuovo.html, /<title>Stampanti Skip Tap<\/title>/);
  assert.match(nuovo.html, /«Collega il tablet o il PC»/);
  assert.ok(!/mini-PC|Print Bridge/i.test(nuovo.html));
  assert.deepStrictEqual(nuovo.stato.righe, []);

  const ok = await pagina(collegato(), 3);
  assert.deepStrictEqual(ok.stato.righe.map((r) => r.testo), ["Collegato a Ristorante Demo", "Trovate 3 stampanti: dagli un nome nell'admin"]);
  assert.match(ok.html, /Collegato a Ristorante Demo/);
  assert.ok(!ok.html.includes(PONTE) && !JSON.stringify(ok.stato).includes(PONTE), "il codice del locale non si mostra");

  const via = await pagina({ scollegato: true });
  assert.deepStrictEqual(via.stato.righe.map((r) => r.testo), ["Scollegato dall'admin: scrivi un codice nuovo"]);
});

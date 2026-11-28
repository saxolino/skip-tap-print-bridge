/**
 * Driver Custom contro la stampante finta (stesso profilo). Provano che il
 * driver segue il profilo e tratta bene ogni risposta; NON che il profilo
 * sia quello giusto della PR2 vera (si vede solo sul posto).
 */
const { test } = require("node:test");
const assert = require("node:assert");
const net = require("node:net");
const { creaDriverCustom } = require("../src/fiscale/custom/driver");
const { PROFILO_CUSTOM, unisciProfilo } = require("../src/fiscale/custom/profilo");
const { testoStampabile, xmlAnnullo } = require("../src/fiscale/custom/comandi");
const { leggiImporto, leggiData, leggiRisposta, valore } = require("../src/fiscale/custom/risposta");
const { creaFintaPr2 } = require("./finta-pr2");

const silenzio = { log() {}, warn() {}, error() {} };
const VELOCE = unisciProfilo(PROFILO_CUSTOM, { attese: { comando: 1500, documento: 1500, chiusura: 1500 }, pausaVerificaMs: 10 });

/** Banco: 2 caffè a 1,20 (reparto 2, 10%) + acqua 1,10 (reparto 1, 22%) = 3,50; 2,00 contanti e 1,50 carta. */
const BANCO = Object.freeze({
  righe: [
    { descrizione: "Caffè", quantita: 2, unitario: 120, reparto: 2, aliquota: "10" },
    { descrizione: "Acqua frizzante 50 cl della casa", quantita: 1, unitario: 110, reparto: 1, aliquota: "22" },
  ],
  sconto: 0,
  pagamenti: [
    { tipo: "contanti", importo: 200 },
    { tipo: "elettronico", importo: 150 },
  ],
  totale: 350,
});

async function conFinta(opz, prova) {
  const finta = creaFintaPr2({ ...opz, profilo: opz.profiloFinta || opz.profilo || VELOCE });
  const porta = await finta.avvia();
  const driver = creaDriverCustom({ indirizzo: "127.0.0.1", porta, matricola: opz.matricolaDriver ?? null, profilo: opz.profilo || VELOCE, log: silenzio });
  try {
    await prova({ finta, driver });
  } finally {
    await finta.ferma();
  }
}

async function portaChiusa() {
  const s = net.createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  return p;
}

test("scontrino: righe col reparto, pagamenti separati, numeri della stampante", async () => {
  await conFinta({}, async ({ finta, driver }) => {
    const e = await driver.stampaScontrino(BANCO);
    assert.deepStrictEqual(e, { esito: "fatto", chiusura: "0012", documento: "0034", data: "2026-11-28" });
    assert.deepStrictEqual(finta.stato.documenti.map((d) => d.totale), [350]);
    const xml = finta.stato.richieste.at(-1);
    assert.match(xml, /<printRecMessage messageType="1" font="1" message="2 x 1,20"\/>/);
    assert.match(xml, /<printRecItem description="Caffe" unitPrice="240" department="2"\/>/);
    assert.match(xml, /<printRecItem description="Acqua frizzante 50 cl " unitPrice="110" department="1"\/>|description="Acqua frizzante 50 cl"/);
    // carta prima, contanti per ultimi; codici di pagamento del profilo
    const pag = [...xml.matchAll(/<printRecTotal [^>]*paymentType="(\d)"/g)].map((m) => m[1]);
    assert.deepStrictEqual(pag, ["2", "0"]);
    assert.match(xml, /<endFiscalReceipt\/>/);
  });
});

test("sconto sul totale: il conto della stampante torna col registro", async () => {
  await conFinta({}, async ({ finta, driver }) => {
    const e = await driver.stampaScontrino({ ...BANCO, sconto: 50, pagamenti: [{ tipo: "contanti", importo: 300 }], totale: 300 });
    assert.strictEqual(e.esito, "fatto");
    assert.strictEqual(finta.stato.documenti[0].totale, 300);
    assert.match(finta.stato.richieste.at(-1), /<printRecSubtotalAdjustment description="SCONTO" amount="50" adjustmentType="3"\/>\n<printRecSubtotal\/>/);
  });
});

test("altre scelte del profilo (importi con la virgola, quantità in millesimi): stessa stampa", async () => {
  const profilo = unisciProfilo(VELOCE, { importi: "virgola", quantita: "millesimi", fineScontrino: "endFiscalReceiptCut", contentType: "text/plain" });
  await conFinta({ profilo }, async ({ finta, driver }) => {
    const e = await driver.stampaScontrino(BANCO);
    assert.strictEqual(e.esito, "fatto");
    assert.strictEqual(finta.stato.documenti[0].totale, 350);
    assert.match(finta.stato.richieste.at(-1), /quantity="2000" unitPrice="1,20"/);
    assert.match(finta.stato.richieste.at(-1), /<endFiscalReceiptCut\/>/);
  });
});

test("testo stampabile: senza accenti e tagliato alla misura del profilo", () => {
  assert.strictEqual(testoStampabile("Caffè macchiato con più latte €", 22, true), "Caffe macchiato con pi");
  assert.strictEqual(testoStampabile("  ", 22, true), "-");
  assert.strictEqual(testoStampabile("Torta € 2", 40, true), "Torta EUR 2");
  assert.strictEqual(testoStampabile("Caffè", 22, false), "Caffè");
});

test("carta finita: rifiuto da riprovare, documento rimasto aperto chiuso col ripristino", async () => {
  await conFinta({}, async ({ finta, driver }) => {
    finta.stato.carta = false;
    assert.deepStrictEqual(await driver.stato(), { stato: "carta_finita", dettaglio: "Carta finita" });
    const e = await driver.stampaScontrino(BANCO);
    assert.strictEqual(e.esito, "rifiutato");
    assert.strictEqual(e.riprovabile, true);
    assert.strictEqual(e.motivo, "carta_finita");
    assert.match(finta.stato.richieste.at(-1), /resetPrinter/);
    assert.strictEqual(finta.stato.documenti.length, 0);
  });
});

test("stampante occupata: da riprovare, senza ripristino", async () => {
  await conFinta({}, async ({ finta, driver }) => {
    finta.stato.guasti.push("rifiuta:21");
    const e = await driver.stampaScontrino(BANCO);
    assert.strictEqual(e.motivo, "occupata");
    assert.strictEqual(e.riprovabile, true);
    assert.ok(!finta.stato.richieste.some((r) => r.includes("resetPrinter")));
  });
});

test("pagamento che non copre: rifiutato e non da riprovare", async () => {
  await conFinta({}, async ({ finta, driver }) => {
    const e = await driver.stampaScontrino({ ...BANCO, pagamenti: [{ tipo: "contanti", importo: 100 }] });
    assert.strictEqual(e.esito, "rifiutato");
    assert.strictEqual(e.riprovabile, false);
    assert.match(e.dettaglio, /Pagamento non completo/);
  });
});

test("collegamento rifiutato: CERTO che non è partito; risposta persa: incerto", async () => {
  const d = creaDriverCustom({ indirizzo: "127.0.0.1", porta: await portaChiusa(), profilo: VELOCE, log: silenzio });
  const e = await d.stampaScontrino(BANCO);
  assert.strictEqual(e.esito, "non_inviato");
  assert.deepStrictEqual(await d.stato(), { stato: "non_risponde", dettaglio: e.dettaglio });

  await conFinta({}, async ({ finta, driver }) => {
    finta.stato.guasti.push("stampa_e_tace");
    const x = await driver.stampaScontrino(BANCO);
    assert.strictEqual(x.esito, "incerto");
    assert.strictEqual(finta.stato.documenti.length, 1, "la stampante l'ha fatto davvero");
    finta.stato.guasti.push("illeggibile");
    assert.strictEqual((await driver.stampaScontrino(BANCO)).esito, "incerto");
  });
});

test("contatori: chiusura in corso, ultimo numero e totale", async () => {
  await conFinta({}, async ({ driver }) => {
    assert.deepStrictEqual(await driver.contatori(), { ok: true, z: 12, numero: 33, totale: 0 });
    await driver.stampaScontrino(BANCO);
    assert.deepStrictEqual(await driver.contatori(), { ok: true, z: 12, numero: 34, totale: 350 });
  });
});

test("accesso con la matricola: dopo un 401 si riprova con matricola:matricola", async () => {
  await conFinta({ accesso: "matricola", matricolaDriver: "99MEX012345" }, async ({ driver }) => {
    assert.strictEqual((await driver.stampaScontrino(BANCO)).esito, "fatto");
  });
  await conFinta({ accesso: "matricola" }, async ({ driver }) => {
    const e = await driver.stampaScontrino(BANCO);
    assert.strictEqual(e.esito, "rifiutato");
    assert.match(e.dettaglio, /matricola/);
  });
});

test("annullo: verifica prima, poi l'annullo; non trovato e già annullato si dicono", async () => {
  await conFinta({}, async ({ finta, driver }) => {
    await driver.stampaScontrino(BANCO);
    const rif = { chiusura: "0012", documento: "0034", data: "2026-11-28" };
    assert.match(xmlAnnullo(rif, VELOCE, true), /docRefZ="0012" docRefNumber="0034" docDate="281126" checkOnly="1"/);
    const e = await driver.annulla(rif);
    assert.deepStrictEqual(e, { esito: "fatto", chiusura: "0012", documento: "0035", data: "2026-11-28" });
    assert.match((await driver.annulla(rif)).dettaglio, /già annullato/);
    assert.match((await driver.annulla({ ...rif, documento: "0099" })).dettaglio, /non trovato/);
    assert.strictEqual(finta.stato.documenti.filter((d) => d.tipo === "annullo").length, 1);
  });
});

test("chiusura giornaliera, cassetto, preconto", async () => {
  await conFinta({}, async ({ finta, driver }) => {
    assert.deepStrictEqual(await driver.chiusura(), { esito: "fatto", chiusura: "0012" });
    assert.deepStrictEqual(await driver.contatori(), { ok: true, z: 13, numero: 0, totale: 0 });
    assert.deepStrictEqual(await driver.apriCassetto(), { esito: "fatto" });
    assert.strictEqual(finta.stato.cassetti, 1);
    const p = await driver.preconto("Tavolo 4", [{ descrizione: "Pizza", quantita: 2, unitario: 800 }], 1600);
    assert.strictEqual(p.esito, "fatto");
    assert.match(finta.stato.richieste.at(-1), /<printerNotFiscal>[\s\S]*TOTALE {31}16,00[\s\S]*<\/printerNotFiscal>/);
    assert.strictEqual(finta.stato.documenti.length, 0, "il preconto non è un documento fiscale");
  });
});

test("servizio web spento o indirizzo sbagliato (404): rifiutato con la spiegazione", async () => {
  await conFinta({ profilo: unisciProfilo(VELOCE, { percorso: "/sbagliato" }), profiloFinta: VELOCE }, async ({ driver }) => {
    const e = await driver.stampaScontrino(BANCO);
    assert.strictEqual(e.esito, "rifiutato");
    assert.match(e.dettaglio, /HTTP 404/);
  });
});

test("letture: importi in centesimi o con la virgola, date nei due modi, risposte strane", () => {
  assert.strictEqual(leggiImporto("000000900"), 900);
  assert.strictEqual(leggiImporto("9.00"), 900);
  assert.strictEqual(leggiImporto("176,40"), 17640);
  assert.strictEqual(leggiImporto("-1,5"), -150);
  assert.strictEqual(leggiImporto("abc"), null);
  assert.strictEqual(leggiData("2022-04-20T18:06:21"), "2022-04-20");
  assert.strictEqual(leggiData("1/7/19"), "2019-07-01");
  const r = leggiRisposta('<?xml version="1.0"?><response success="true" status="0"><addInfo><nClose>0972</nClose></addInfo></response>');
  assert.strictEqual(r.successo, true);
  assert.strictEqual(valore(r, "nClose"), "0972");
  assert.strictEqual(leggiRisposta("<html>ciao</html>").valida, false);
  assert.strictEqual(leggiRisposta("<response success=\"true\"><a>").valida, false);
});

test("profilo: le correzioni di locale.json valgono solo per chiavi e tipi noti", () => {
  const p = unisciProfilo(PROFILO_CUSTOM, { importi: "virgola", pagamenti: { elettronico: 1 }, attese: { documento: "tanto" }, inventata: 1 });
  assert.strictEqual(p.importi, "virgola");
  assert.strictEqual(p.pagamenti.elettronico, 1);
  assert.strictEqual(p.pagamenti.contanti, 0);
  assert.strictEqual(p.attese.documento, PROFILO_CUSTOM.attese.documento);
  assert.strictEqual("inventata" in p, false);
  assert.strictEqual(p.verificato, false);
});

test("date della stampante: anno a 4 cifre, GGMMAA, giorni bisestili, date impossibili rifiutate", () => {
  assert.strictEqual(leggiData("20/04/2022"), "2022-04-20", "non 2020");
  assert.strictEqual(leggiData("20/04/22"), "2022-04-20");
  assert.strictEqual(leggiData("1.7.2019"), "2019-07-01");
  assert.strictEqual(leggiData("28-11-2026 18:00"), "2026-11-28");
  assert.strictEqual(leggiData("200422"), "2022-04-20");
  assert.strictEqual(leggiData("20042022"), "2022-04-20");
  assert.strictEqual(leggiData("29/02/2028"), "2028-02-29", "bisestile");
  assert.strictEqual(leggiData("290224"), "2024-02-29");
  assert.strictEqual(leggiData("2028-02-29T09:00:00"), "2028-02-29");
  for (const no of ["29/02/2026", "31/04/2026", "00/01/2026", "32/01/2026", "15/13/2026", "2026-02-30", "290226", "20/04/20222", "1999-12-31", "boh", ""]) {
    assert.strictEqual(leggiData(no), null, no);
  }
});

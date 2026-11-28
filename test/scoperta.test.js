/**
 * Scoperta: riconoscere la fiscale Custom con domande che non stampano,
 * ritrovare chi ha cambiato indirizzo SOLO per identità (matricola, MAC),
 * non mescolare la fiscale con le stampanti delle comande, rapporto pulito.
 */
const { test } = require("node:test");
const assert = require("node:assert");
const http = require("node:http");
const { riconosciFiscale } = require("../src/scoperta/fiscale");
const { ritrovaFiscale, ritrovaComande } = require("../src/scoperta/ritrova");
const { leggiTabellaArp } = require("../src/scoperta/arp");
const { creaScoperta } = require("../src/scoperta/avvio");
const { normalizzaLocale } = require("../src/ponte/locale");
const { creaFintaPr2 } = require("./finta-pr2");

const silenzio = { log() {}, warn() {}, error() {} };

test("riconosce la Custom con queryPrinterStatus e getInfo, senza stampare niente", async () => {
  const finta = creaFintaPr2({ matricola: "99MEX012345" });
  const porta = await finta.avvia();
  try {
    const t = await riconosciFiscale("127.0.0.1", { porta, attesaMs: 1000 });
    assert.deepStrictEqual(t, { tipo: "fiscale", driver: "custom-xml", disponibile: true, indirizzo: "127.0.0.1", porta, modello: "Custom / ITAL Retail", matricola: "99MEX012345" });
    assert.ok(finta.stato.richieste.every((r) => /queryPrinterStatus|getInfo/.test(r)), "solo domande");
    assert.strictEqual(finta.stato.documenti.length, 0);
  } finally {
    await finta.ferma();
  }
  const conAccesso = creaFintaPr2({ accesso: "matricola" });
  const p2 = await conAccesso.avvia();
  try {
    const t = await riconosciFiscale("127.0.0.1", { porta: p2, attesaMs: 1000 });
    assert.strictEqual(t.driver, "custom-xml");
    assert.strictEqual(t.accesso, "matricola");
  } finally {
    await conAccesso.ferma();
  }
});

test("un altro servizio web (pagina di una termica qualsiasi) non è una fiscale", async () => {
  const s = http.createServer((_req, res) => res.writeHead(404).end("no"));
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  try {
    assert.strictEqual(await riconosciFiscale("127.0.0.1", { porta: s.address().port, attesaMs: 1000 }), null);
  } finally {
    s.close();
  }
});

const fiscaleBase = normalizzaLocale({}).fiscale;
const custom = (indirizzo, matricola) => ({ tipo: "fiscale", driver: "custom-xml", indirizzo, porta: 80, modello: "Custom / ITAL Retail", matricola });

test("fiscale con indirizzo cambiato: ritrovata dalla stessa matricola, mai un'altra", async () => {
  const rete = { "192.168.1.50": null, "192.168.1.80": custom("192.168.1.80", "ALTRA000001"), "192.168.1.81": custom("192.168.1.81", "99MEX012345") };
  const riconosci = async (ip) => rete[ip] || null;
  const f = { ...fiscaleBase, indirizzo: "192.168.1.50", matricola: "99MEX012345" };
  const r = await ritrovaFiscale({ fiscale: f, candidate: Object.keys(rete), riconosci });
  assert.strictEqual(r.cambiato, true);
  assert.strictEqual(r.fiscale.indirizzo, "192.168.1.81");
  assert.strictEqual(r.cambiato_da, "192.168.1.50");

  const senza = await ritrovaFiscale({ fiscale: { ...f, matricola: null }, candidate: Object.keys(rete), riconosci });
  assert.strictEqual(senza.cambiato, false, "senza matricola non si indovina");
  assert.match(senza.nota, /matricola non è nota/);

  const nessuna = await ritrovaFiscale({ fiscale: { ...f, matricola: "NONCE000000" }, candidate: Object.keys(rete), riconosci });
  assert.strictEqual(nessuna.cambiato, false);
});

test("prima volta: si sceglie la fiscale solo se ce n'è una sola", async () => {
  const una = await ritrovaFiscale({ fiscale: fiscaleBase, candidate: ["192.168.1.81"], riconosci: async () => custom("192.168.1.81", "99MEX012345") });
  assert.strictEqual(una.fiscale.indirizzo, "192.168.1.81");
  assert.strictEqual(una.fiscale.matricola, "99MEX012345");
  const due = await ritrovaFiscale({ fiscale: fiscaleBase, candidate: ["a", "b"], riconosci: async (ip) => custom(ip, `M${ip}0000000`) });
  assert.strictEqual(due.fiscale.indirizzo, null);
  assert.match(due.nota, /Più stampanti fiscali/);
});

test("comande: ritrovata dal MAC; senza MAC noto nessun tentativo; il MAC si impara", async () => {
  const arp = leggiTabellaArp("? (192.168.1.77) at 0:11:62:a:b:c on en0\n? (192.168.1.61) at 0:11:62:a:b:d on en0\n");
  const stampanti = [
    { name: "Cucina", interface: "tcp://192.168.1.60:9100" },
    { name: "Bar", interface: "tcp://192.168.1.61:9100" },
    { name: "Pizzeria", interface: "tcp://192.168.1.62:9100" },
  ];
  const r = await ritrovaComande({
    stampanti,
    mac: { Cucina: "00:11:62:0a:0b:0c" },
    arp,
    aperte: ["192.168.1.77", "192.168.1.61", "192.168.1.90"],
    raggiungibile: async (s) => s.name === "Bar",
  });
  assert.deepStrictEqual(r.cambiate, [{ nome: "Cucina", da: "192.168.1.60", a: "192.168.1.77" }]);
  assert.strictEqual(r.stampanti[0].interface, "tcp://192.168.1.77:9100");
  assert.strictEqual(r.stampanti[2].interface, "tcp://192.168.1.62:9100", "Pizzeria: MAC sconosciuto, non si indovina con 192.168.1.90");
  assert.strictEqual(r.mac.Bar, "00:11:62:0a:0b:0d", "imparato il MAC di chi risponde");
});

test("giro completo: fiscale ritrovata e salvata, la fiscale non finisce tra le comande, rapporto senza matricole", async () => {
  let locale = normalizzaLocale({
    comande: [{ stampante: "Cucina", indirizzo: `https://ridnraqlgqwhyzgyyrmw.supabase.co/functions/v1/print-cloud/${"a".repeat(64)}` }],
    fiscale: { attivo: true, indirizzo: "192.168.1.50", matricola: "99MEX012345" },
  });
  let ricariche = 0;
  const ponte = {
    leggiLocale: () => JSON.parse(JSON.stringify(locale)),
    salvaLocale: (l) => {
      locale = normalizzaLocale(l);
    },
    ricarica: async () => {
      ricariche++;
    },
    stato: () => [],
  };
  const inviati = [];
  const config = { printers: [{ name: "Cucina", interface: "tcp://192.168.1.60:9100" }] };
  const s = creaScoperta({
    ponte,
    config,
    salvaConfig: () => true,
    cerca: async () => ({ 9100: ["192.168.1.60", "192.168.1.81"], 80: ["192.168.1.81"] }),
    riconosci: async (ip) => (ip === "192.168.1.81" ? custom(ip, "99MEX012345") : null),
    arp: () => [],
    raggiungibile: async () => true,
    server: { cassaPonte: async (indirizzo, azione, corpo) => (inviati.push({ indirizzo, azione, corpo }), { tipo: "ok", dati: { risultato: "registrato" } }) },
    log: silenzio,
  });
  const r = await s.giro();
  assert.strictEqual(locale.fiscale.indirizzo, "192.168.1.81");
  assert.strictEqual(ricariche, 1);
  assert.strictEqual(inviati.length, 1);
  assert.match(inviati[0].indirizzo, /\/cassa-ponte\/a{64}$/);
  assert.strictEqual(inviati[0].azione, "rilevate");
  assert.deepStrictEqual(r.trovate, [
    { tipo: "fiscale", indirizzo: "192.168.1.81", porta: 80, configurata: true, modello: "Custom / ITAL Retail", cambiato_da: "192.168.1.50" },
    { tipo: "comande", indirizzo: "192.168.1.60", porta: 9100, configurata: true, nome: "Cucina" },
  ]);
  assert.ok(!JSON.stringify(inviati[0].corpo).includes("99MEX012345"), "la matricola non va al server");
});

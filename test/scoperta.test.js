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
    assert.deepStrictEqual(t, { tipo: "fiscale", driver: "custom-xml", disponibile: true, certo: true, indirizzo: "127.0.0.1", porta, modello: "Custom / ITAL Retail", matricola: "99MEX012345" });
    assert.ok(finta.stato.richieste.every((r) => /queryPrinterStatus|getInfo/.test(r)), "solo domande");
    assert.strictEqual(finta.stato.documenti.length, 0);
  } finally {
    await finta.ferma();
  }
  const conAccesso = creaFintaPr2({ accesso: "matricola" });
  const p2 = await conAccesso.avvia();
  try {
    // senza matricola: solo un'ipotesi
    const ipotesi = await riconosciFiscale("127.0.0.1", { porta: p2, attesaMs: 1000 });
    assert.strictEqual(ipotesi.certo, false);
    // con la matricola nota: si riprova con l'accesso, ed è certa
    const t = await riconosciFiscale("127.0.0.1", { porta: p2, attesaMs: 1000, matricola: "99MEX012345" });
    assert.strictEqual(t.certo, true);
    assert.strictEqual(t.accesso, "matricola");
    assert.strictEqual(t.matricola, "99MEX012345");
  } finally {
    await conAccesso.ferma();
  }
});

test("altri servizi web (404, 200 a tutto, rinvio, password a tutto): mai una fiscale certa", async () => {
  const casi = [
    [(_q, r) => r.writeHead(404).end("no"), null],
    [(_q, r) => r.writeHead(200, { "Content-Type": "text/html" }).end("<html><body>Termica</body></html>"), "rch"],
    [(_q, r) => r.writeHead(302, { Location: "/login" }).end(), null],
    [(_q, r) => r.writeHead(401, { "WWW-Authenticate": "Basic" }).end(), "custom-xml"],
  ];
  for (const [risponde, ipotesi] of casi) {
    const s = http.createServer(risponde);
    await new Promise((r) => s.listen(0, "127.0.0.1", r));
    try {
      const t = await riconosciFiscale("127.0.0.1", { porta: s.address().port, attesaMs: 1000, matricola: "99MEX012345" });
      if (ipotesi === null) assert.strictEqual(t, null);
      else {
        assert.strictEqual(t.certo, false, `ipotesi ${ipotesi}`);
        assert.strictEqual(t.driver, ipotesi);
      }
    } finally {
      s.close();
    }
  }
});

test("un'ipotesi di fiscale non va al server come «comande», non si sceglie e non si propone", async () => {
  const { rapporto } = require("../src/scoperta/avvio");
  const forse = { tipo: "fiscale", driver: "custom-xml", certo: false, indirizzo: "192.168.1.70", porta: 80, modello: "forse Custom (chiede la matricola)" };
  const r = rapporto({ aperte9100: ["192.168.1.70"], trovateFiscali: [forse], stampanti: [], fiscale: fiscaleBase, spostate: [] });
  assert.ok(!r.some((x) => x.tipo === "comande" && x.indirizzo === "192.168.1.70"), "una «forse fiscale» non è mai «comande» nel rapporto");
  assert.ok(r.some((x) => x.tipo === "fiscale" && x.indirizzo === "192.168.1.70" && /forse/.test(x.modello)));
  const prima = await ritrovaFiscale({ fiscale: fiscaleBase, candidate: ["192.168.1.70"], riconosci: async () => forse });
  assert.strictEqual(prima.fiscale.indirizzo, null);
  const dopo = await ritrovaFiscale({
    fiscale: { ...fiscaleBase, indirizzo: "192.168.1.50", matricola: "99MEX012345" },
    candidate: ["192.168.1.70"],
    riconosci: async (ip) => (ip === "192.168.1.70" ? { ...forse, matricola: "99MEX012345" } : null),
  });
  assert.strictEqual(dopo.candidato, undefined);
});

const fiscaleBase = normalizzaLocale({}).fiscale;
const custom = (indirizzo, matricola) => ({ tipo: "fiscale", driver: "custom-xml", certo: true, indirizzo, porta: 80, modello: "Custom / ITAL Retail", matricola });

test("fiscale con indirizzo cambiato: solo una PROPOSTA (stessa matricola), mai uno spostamento da sola", async () => {
  const rete = { "192.168.1.50": null, "192.168.1.80": custom("192.168.1.80", "ALTRA000001"), "192.168.1.81": custom("192.168.1.81", "99MEX012345") };
  const riconosci = async (ip) => rete[ip] || null;
  const f = { ...fiscaleBase, indirizzo: "192.168.1.50", matricola: "99MEX012345" };
  const r = await ritrovaFiscale({ fiscale: f, candidate: Object.keys(rete), riconosci });
  assert.strictEqual(r.cambiato, false);
  assert.strictEqual(r.fiscale.indirizzo, "192.168.1.50", "resta dov'era");
  assert.deepStrictEqual(r.candidato, { da: "192.168.1.50", a: "192.168.1.81", matricola: "99MEX012345" });

  const senza = await ritrovaFiscale({ fiscale: { ...f, matricola: null }, candidate: Object.keys(rete), riconosci });
  assert.strictEqual(senza.candidato, undefined, "senza matricola non si propone niente");
  const due = await ritrovaFiscale({ fiscale: f, candidate: ["a", "b"], riconosci: async (ip) => (ip === "192.168.1.50" ? null : custom(ip, "99MEX012345")) });
  assert.strictEqual(due.candidato, undefined, "due che dicono la stessa matricola: niente");
  assert.match(due.nota, /stessa matricola/);
});

test("prima volta: si sceglie la fiscale solo se ce n'è una sola", async () => {
  const una = await ritrovaFiscale({ fiscale: fiscaleBase, candidate: ["192.168.1.81"], riconosci: async () => custom("192.168.1.81", "99MEX012345") });
  assert.strictEqual(una.fiscale.indirizzo, "192.168.1.81");
  assert.strictEqual(una.fiscale.matricola, "99MEX012345");
  const due = await ritrovaFiscale({ fiscale: fiscaleBase, candidate: ["a", "b"], riconosci: async (ip) => custom(ip, `M${ip}0000000`) });
  assert.strictEqual(due.fiscale.indirizzo, null);
  assert.match(due.nota, /Più stampanti fiscali/);
});

test("comande: candidata dal MAC (niente spostato qui); senza MAC noto nessun tentativo; il MAC si impara", async () => {
  const arp = leggiTabellaArp("? (192.168.1.77) at 0:11:62:a:b:c on en0\n? (192.168.1.61) at 0:11:62:a:b:d on en0\n");
  const r = await ritrovaComande({
    stampanti: [
      { name: "Cucina", interface: "tcp://192.168.1.60:9100" },
      { name: "Bar", interface: "tcp://192.168.1.61:9100" },
      { name: "Pizzeria", interface: "tcp://192.168.1.62:9100" },
    ],
    mac: { Cucina: "00:11:62:0a:0b:0c" },
    arp,
    aperte: ["192.168.1.77", "192.168.1.61", "192.168.1.90"],
    raggiungibile: async (s) => s.name === "Bar",
  });
  assert.deepStrictEqual(r.candidate, [{ nome: "Cucina", da: "192.168.1.60", a: "192.168.1.77", porta: 9100, mac: "00:11:62:0a:0b:0c" }]);
  assert.strictEqual(r.mac.Bar, "00:11:62:0a:0b:0d", "imparato il MAC di chi risponde");
});

const LINK = `https://ridnraqlgqwhyzgyyrmw.supabase.co/functions/v1/print-cloud/${"a".repeat(64)}`;

/** Un ponte finto e una rete finta che il test cambia tra un giro e l'altro. */
function scenario({ fiscale = { attivo: true, indirizzo: "192.168.1.50", matricola: "99MEX012345" }, mac = {} } = {}) {
  const orologio = { t: 1_000_000 };
  let locale = normalizzaLocale({ comande: [{ stampante: "Cucina", indirizzo: LINK }], fiscale, mac });
  const fatti = [];
  const rete = {
    9100: ["192.168.1.77"],
    80: ["192.168.1.81"],
    arp: [{ indirizzo: "192.168.1.77", mac: "00:11:62:0a:0b:0c" }, { indirizzo: "192.168.1.81", mac: "00:11:62:aa:bb:cc" }],
    raggiungibili: new Set(),
    fiscali: { "192.168.1.81": custom("192.168.1.81", "99MEX012345") },
    serverGiu: false,
    statoPonte: [],
  };
  const config = { printers: [{ name: "Cucina", interface: "tcp://192.168.1.60:9100" }] };
  const ponte = {
    leggiLocale: () => JSON.parse(JSON.stringify(locale)),
    salvaLocale: (l) => {
      fatti.push("salva locale");
      locale = normalizzaLocale(l);
    },
    ricarica: async () => fatti.push("ricarica"),
    stato: () => rete.statoPonte,
  };
  const inviati = [];
  const s = creaScoperta({
    ponte,
    config,
    salvaConfig: () => (fatti.push("salva config"), true),
    cerca: async () => ({ 9100: [...rete[9100]], 80: [...rete[80]] }),
    riconosci: async (ip) => rete.fiscali[ip] || null,
    arp: () => rete.arp,
    raggiungibile: async (st) => rete.raggiungibili.has(st.interface),
    server: {
      cassaPonte: async (_i, azione, corpo) => {
        fatti.push(`rapporto${rete.serverGiu ? " perso" : ""}`);
        inviati.push({ azione, corpo });
        return rete.serverGiu ? { tipo: "riprova", motivo: "503" } : { tipo: "ok", dati: { risultato: "registrato" } };
      },
    },
    log: silenzio,
    ora: () => orologio.t,
  });
  return { s, rete, config, fatti, inviati, orologio, locale: () => locale };
}

test("fiscale spostata: proposta al server con MAC e solo le ultime 4 cifre, resta sull'indirizzo di prima", async () => {
  const t = scenario();
  await t.s.giro();
  await t.s.giro();
  assert.strictEqual(t.locale().fiscale.indirizzo, "192.168.1.50", "nessuno spostamento senza conferma");
  const c = t.inviati.at(-1).corpo.cambio_fiscale;
  assert.deepStrictEqual(c, { da: "192.168.1.50", a: "192.168.1.81", mac: "00:11:62:aa:bb:cc", matricola_fine: "2345" });
  assert.ok(!JSON.stringify(t.inviati).includes("99MEX012345"), "la matricola intera non va al server");
});

test("fiscale: confermata dalla cassa, ci si sposta solo se lì c'è davvero la stessa matricola", async () => {
  const t = scenario();
  await t.s.giro();
  // il ciclo fiscale ha ricevuto la conferma dal server (lavoro → cambio_confermato)
  t.rete.statoPonte = [{ tipo: "fiscale", attivo: true, stampante: "non_risponde", cambioConfermato: { da: "192.168.1.50", a: "192.168.1.81" } }];
  await t.s.controlla();
  assert.strictEqual(t.locale().fiscale.indirizzo, "192.168.1.81");
  assert.ok(t.fatti.includes("ricarica"));
  assert.strictEqual(t.inviati.at(-1).corpo.cambio_fiscale, null, "dopo lo spostamento il cambio sparisce");

  // impostore: la conferma arriva ma al nuovo indirizzo risponde un'altra matricola
  const u = scenario();
  await u.s.giro();
  u.rete.fiscali["192.168.1.81"] = custom("192.168.1.81", "FALSA000000");
  await u.s.applicaCambioFiscale({ da: "192.168.1.50", a: "192.168.1.81" });
  assert.strictEqual(u.locale().fiscale.indirizzo, "192.168.1.50");
});

test("comande: spostata solo dopo 3 ricerche uguali in almeno 2 minuti, rapporto PRIMA del salvataggio", async () => {
  const t = scenario({ mac: { Cucina: "00:11:62:0a:0b:0c" } });
  await t.s.giro();
  t.orologio.t += 30_000;
  await t.s.giro();
  t.orologio.t += 30_000;
  await t.s.giro(); // 3 ricerche ma solo 1 minuto
  assert.strictEqual(t.config.printers[0].interface, "tcp://192.168.1.60:9100");
  t.orologio.t += 61_000;
  const r = await t.s.giro();
  assert.strictEqual(t.config.printers[0].interface, "tcp://192.168.1.77:9100");
  assert.deepStrictEqual(r.spostate.map((x) => [x.nome, x.da, x.a]), [["Cucina", "192.168.1.60", "192.168.1.77"]]);
  const ordine = t.fatti.filter((f) => f !== "salva locale");
  assert.deepStrictEqual(ordine.slice(-3), ["rapporto", "salva config", "ricarica"]);
  assert.deepStrictEqual(t.inviati.at(-1).corpo.trovate.find((x) => x.tipo === "comande"), {
    tipo: "comande", indirizzo: "192.168.1.77", porta: 9100, configurata: true, nome: "Cucina", numero: 1, mac: "00:11:62:0a:0b:0c", cambiato_da: "192.168.1.60",
  });
});

test("comande: se l'indirizzo di prima torna a rispondere si riparte da zero; server giù = niente spostamento", async () => {
  const t = scenario({ mac: { Cucina: "00:11:62:0a:0b:0c" } });
  await t.s.giro();
  t.orologio.t += 60_000;
  await t.s.giro();
  t.rete.raggiungibili.add("tcp://192.168.1.60:9100"); // era solo spenta un attimo
  t.orologio.t += 60_000;
  const r = await t.s.giro();
  assert.strictEqual(r.inAttesa.length, 0);
  t.rete.raggiungibili.clear();
  for (let i = 0; i < 3; i++) {
    t.orologio.t += 60_000;
    await t.s.giro();
  }
  assert.strictEqual(t.config.printers[0].interface, "tcp://192.168.1.77:9100", "dopo 3 nuove ricerche sì");

  const u = scenario({ mac: { Cucina: "00:11:62:0a:0b:0c" } });
  u.rete.serverGiu = true;
  for (let i = 0; i < 4; i++) {
    u.orologio.t += 60_000;
    await u.s.giro();
  }
  assert.strictEqual(u.config.printers[0].interface, "tcp://192.168.1.60:9100", "il cambio non arrivato al server non si salva");
  u.rete.serverGiu = false;
  u.orologio.t += 60_000;
  await u.s.giro();
  assert.strictEqual(u.config.printers[0].interface, "tcp://192.168.1.77:9100");
});

test("controlla(): con una stampante forse spostata si ricerca ogni minuto, altrimenti solo quando serve", async () => {
  const t = scenario({ mac: { Cucina: "00:11:62:0a:0b:0c" } });
  await t.s.giro();
  const prima = t.inviati.length;
  t.orologio.t += 56_000;
  await t.s.controlla();
  assert.strictEqual(t.inviati.length, prima + 1);

  const quieto = scenario({ fiscale: { attivo: true, indirizzo: "192.168.1.81", matricola: "99MEX012345" } });
  quieto.rete[9100] = [];
  await quieto.s.giro();
  const n = quieto.inviati.length;
  quieto.orologio.t += 60_000;
  await quieto.s.controlla();
  assert.strictEqual(quieto.inviati.length, n, "niente da ritrovare: nessuna ricerca in più");
});

test("indirizzi delle stampanti: solo IPv4 in cifre della rete di un locale", () => {
  const { ipPrivato } = require("../src/scoperta/rete");
  for (const ok of ["10.0.0.1", "172.16.5.4", "172.31.255.254", "192.168.1.81"]) assert.strictEqual(ipPrivato(ok), true, ok);
  for (const no of ["8.8.8.8", "172.32.0.1", "192.169.1.1", "127.0.0.1", "192.168.1.81:80", "stampante.local", "192.168.01.8", "192.168.1.256", "", null, "http://192.168.1.5"]) {
    assert.strictEqual(ipPrivato(no), false, String(no));
  }
});

test("conferma del cambio: solo quello proposto dal ponte, a un indirizzo privato visto nell'ultima ricerca", async () => {
  // indirizzo pubblico o nome: ignorato
  const t = scenario();
  await t.s.giro(); // propone 192.168.1.50 → 192.168.1.81
  await t.s.applicaCambioFiscale({ a: "203.0.113.9" });
  await t.s.applicaCambioFiscale({ a: "evil.example" });
  assert.strictEqual(t.locale().fiscale.indirizzo, "192.168.1.50");
  // un altro indirizzo privato che il ponte non ha proposto
  t.rete.fiscali["192.168.1.99"] = custom("192.168.1.99", "99MEX012345");
  await t.s.applicaCambioFiscale({ a: "192.168.1.99" });
  assert.strictEqual(t.locale().fiscale.indirizzo, "192.168.1.50");
  // quello proposto, ma sparito dall'ultima ricerca
  t.rete[80] = [];
  await t.s.giro();
  await t.s.applicaCambioFiscale({ a: "192.168.1.81" });
  assert.strictEqual(t.locale().fiscale.indirizzo, "192.168.1.50");
});

test("ciclo fiscale: un cambio confermato con un indirizzo non privato si ignora", async () => {
  const { creaCicloFiscale } = require("../src/fiscale/ciclo");
  const { PROFILO_CUSTOM } = require("../src/fiscale/custom/profilo");
  const risposte = [{ a: "203.0.113.9" }, { a: "192.168.1.81:8080" }, { da: "192.168.1.50", a: "192.168.1.81" }];
  let i = 0;
  const ciclo = creaCicloFiscale({
    indirizzo: `https://ridnraqlgqwhyzgyyrmw.supabase.co/functions/v1/cassa-ponte/${"a".repeat(64)}`,
    driver: { stato: async () => ({ stato: "pronta" }) },
    attivo: true,
    profilo: PROFILO_CUSTOM,
    server: { cassaPonte: async () => ({ tipo: "ok", dati: { cassa: true, lavoro: null, cambio_confermato: risposte[i++] } }) },
    giornale: { tutte: () => [], prendi: () => null, metti() {}, togli() {} },
    dormi: async () => {},
    log: silenzio,
  });
  await ciclo.passo();
  assert.strictEqual(ciclo.stato().cambioConfermato, null);
  await ciclo.passo(); // riposo → chiedo
  await ciclo.passo();
  assert.strictEqual(ciclo.stato().cambioConfermato, null);
  await ciclo.passo();
  await ciclo.passo();
  assert.deepStrictEqual(ciclo.stato().cambioConfermato, { da: "192.168.1.50", a: "192.168.1.81" });
});

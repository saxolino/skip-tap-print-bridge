/**
 * Ciclo fiscale: driver vero contro la stampante finta (HTTP), server
 * cassa-ponte finto in memoria con le stesse regole delle funzioni SQL
 * (skip-tap-flow migrazione 20261129110000; quelle vere sono provate in
 * tests/db/cassa_ponte.sql). La domanda di ogni test: uno scontrino esce
 * UNA volta sola, qualunque cosa vada storta?
 */
const { test } = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { creaCicloFiscale, macchinaFiscale, CHIAVE_FERMO } = require("../src/fiscale/ciclo");
const { creaDriverCustom } = require("../src/fiscale/custom/driver");
const { PROFILO_CUSTOM, unisciProfilo } = require("../src/fiscale/custom/profilo");
const { creaGiornale } = require("../src/ponte/giornale");
const { creaFintaPr2 } = require("./finta-pr2");
const { cartellaProvvisoria, orologioFinto } = require("./aiuti");

const silenzio = { log() {}, warn() {}, error() {} };
const PROFILO = unisciProfilo(PROFILO_CUSTOM, { attese: { comando: 1500, documento: 1500, chiusura: 1500 }, pausaVerificaMs: 10 });
const INDIRIZZO = `https://ridnraqlgqwhyzgyyrmw.supabase.co/functions/v1/cassa-ponte/${"a".repeat(64)}`;

const RIGHE = [
  { descrizione: "Caffè", quantita: 2, unitario: 120, reparto: 2, aliquota: "10" },
  { descrizione: "Acqua", quantita: 1, unitario: 110, reparto: 1, aliquota: "22" },
];

/** Il server cassa-ponte, ridotto alle regole che contano per il ponte. */
function serverFinto(orologio) {
  const righe = [];
  const comandi = [];
  const s = {
    righe,
    comandi,
    giu: false,
    chiamate: [],
    aggiungi(extra = {}) {
      const r = {
        id: randomUUID(), stato: "pagato", scontrino: "da_stampare", numero: null, presa: null, presaScade: 0,
        incerto: false, prima: null, riprovaDopo: 0, dettaglio: null,
        righe: RIGHE, sconto_cent: 0, totale_cent: 350, pagamenti: { contanti: 200, elettronico: 150, buoni_pasto: 0, non_riscosso: 0 },
        ...extra,
      };
      righe.push(r);
      return r;
    },
    comando(tipo, dati = {}) {
      const c = { id: randomUUID(), tipo, dati, stato: "in_coda", presa: null, risultato: null };
      comandi.push(c);
      return c;
    },
    async cassaPonte(indirizzo, azione, corpo) {
      s.chiamate.push({ azione, corpo });
      if (s.giu) return { tipo: "riprova", motivo: "503" };
      if (indirizzo !== INDIRIZZO) return { tipo: "non_autorizzato" };
      const ora = orologio.ora();
      if (azione === "lavoro") {
        if (!corpo.fiscale_attivo) {
          // Come cassa_ponte_lavoro: a fiscale spenta solo la prova senza stampare.
          const p = comandi.find((x) => x.stato === "in_coda" && x.tipo === "stato");
          if (!p) return { tipo: "ok", dati: { cassa: true, lavoro: null } };
          p.stato = "in_corso";
          p.presa = randomUUID();
          return { tipo: "ok", dati: { cassa: true, lavoro: { tipo: "comando", id: p.id, presa: p.presa, comando: "stato", dati: {} } } };
        }
        const inCoda = righe.filter((r) => r.stato === "pagato" && ["da_stampare", "in_coda"].includes(r.scontrino));
        const incerta = inCoda.find((r) => r.incerto);
        // Una presa viva non si ridà mai (come cassa_ponte_lavoro): uno scontrino in volo per volta.
        if (righe.some((x) => x.presa && x.presaScade >= ora)) return { tipo: "ok", dati: { cassa: true, lavoro: null } };
        const r = incerta
          ? (incerta.riprovaDopo > ora ? null : incerta)
          : inCoda.find((x) => !(x.riprovaDopo > ora));
        if (r) {
          r.presa = randomUUID();
          r.presaScade = ora + 180000;
          const { id, presa, sconto_cent, totale_cent, pagamenti, incerto, prima } = r;
          return { tipo: "ok", dati: { cassa: true, lavoro: { tipo: "scontrino", id, presa, righe: r.righe, sconto_cent, totale_cent, pagamenti, incerto, prima } } };
        }
        const daStampare = righe.some((x) => x.stato === "pagato" && (["da_stampare", "in_coda"].includes(x.scontrino) || x.incerto));
        const c = comandi.find((x) => x.stato === "in_coda" && !(x.tipo === "chiusura" && daStampare));
        if (c) {
          c.stato = "in_corso";
          c.presa = randomUUID();
          return { tipo: "ok", dati: { cassa: true, lavoro: { tipo: "comando", id: c.id, presa: c.presa, comando: c.tipo, dati: c.dati } } };
        }
        return { tipo: "ok", dati: { cassa: true, lavoro: null } };
      }
      if (azione === "invio") {
        const r = righe.find((x) => x.id === corpo.id);
        if (r.scontrino === "stampato") return { tipo: "ok", dati: { risultato: "gia_stampato" } };
        if (r.presa !== corpo.presa || r.presaScade < ora) return { tipo: "ok", dati: { risultato: "presa_scaduta" } };
        // Come cassa_ponte_invio: la prova di un invio già incerto non si riscrive.
        if (r.incerto && r.prima && (r.prima.z !== corpo.prima.z || r.prima.numero !== corpo.prima.numero)) {
          return { tipo: "ok", dati: { risultato: "da_verificare", prima: r.prima } };
        }
        r.incerto = true;
        if (!r.prima) r.prima = corpo.prima;
        return { tipo: "ok", dati: { risultato: "ok" } };
      }
      if (azione === "esito") {
        const r = righe.find((x) => x.id === corpo.id);
        const e = corpo.esito;
        if (e.esito === "stampato") {
          const numero = `${e.chiusura}-${e.documento}`;
          if (r.scontrino === "stampato") return { tipo: "ok", dati: { risultato: r.numero === numero ? "gia_registrato" : "conflitto" } };
          Object.assign(r, { scontrino: "stampato", numero, presa: null, incerto: false, dettaglio: e.dettaglio || null });
          return { tipo: "ok", dati: { risultato: "registrato", numero } };
        }
        if (r.presa !== corpo.presa || r.presaScade < ora) return { tipo: "ok", dati: { risultato: "presa_scaduta" } };
        const certo = !r.incerto || (e.dopo && r.prima && e.dopo.z === r.prima.z && e.dopo.numero === r.prima.numero);
        r.presa = null;
        r.dettaglio = e.dettaglio || null;
        if (e.esito === "non_stampato") {
          r.scontrino = "in_coda";
          r.riprovaDopo = ora + 10000;
          if (certo) Object.assign(r, { incerto: false, prima: null });
        } else if (e.esito === "rifiutato" && certo) {
          Object.assign(r, { scontrino: "errore", incerto: false, prima: null });
        } else {
          r.scontrino = "errore";
        }
        return { tipo: "ok", dati: { risultato: "registrato" } };
      }
      if (azione === "comando-esito") {
        const c = comandi.find((x) => x.id === corpo.id);
        const e = corpo.esito;
        c.stato = e.esito === "fatto" ? "fatto" : e.esito === "non_fatto" ? "in_coda" : "errore";
        c.risultato = e.risultato || null;
        c.dettaglio = e.dettaglio || null;
        c.presa = null;
        return { tipo: "ok", dati: { risultato: "registrato" } };
      }
      return { tipo: "rifiutato", dati: null };
    },
  };
  return s;
}

async function prepara({ finta: opzFinta = {}, attivo = true, cartella = cartellaProvvisoria("fiscale"), orologio = orologioFinto(), server } = {}) {
  const finta = creaFintaPr2({ profilo: PROFILO, ...opzFinta });
  const porta = await finta.avvia();
  const srv = server || serverFinto(orologio);
  const driver = creaDriverCustom({ indirizzo: "127.0.0.1", porta, profilo: PROFILO, log: silenzio });
  const giornale = creaGiornale(path.join(cartella, "giornale.json"), { ora: orologio.ora });
  const nuovoCiclo = () =>
    creaCicloFiscale({ indirizzo: INDIRIZZO, driver, attivo, profilo: PROFILO, server: srv, giornale, dormi: orologio.dormi, ora: orologio.ora, log: silenzio });
  let ciclo = nuovoCiclo();
  const t = {
    finta, server: srv, driver, giornale, orologio, cartella,
    get ciclo() {
      return ciclo;
    },
    riavvia() {
      ciclo = nuovoCiclo();
    },
    async gira(n) {
      for (let i = 0; i < n; i++) orologio.avanza(await ciclo.passo());
    },
    /** Gira finché il controllo è vero (al massimo n passi). */
    async finche(cond, n = 60) {
      for (let i = 0; i < n && !cond(); i++) orologio.avanza(await ciclo.passo());
    },
    vendite: () => finta.stato.documenti.filter((d) => d.tipo === "vendita" && !d.altro),
    ferma: () => finta.ferma(),
  };
  return t;
}

test("macchina fiscale: si stampa solo dopo il segno sul server", () => {
  assert.strictEqual(macchinaFiscale.passa("leggo", "LETTO").stato, "segno");
  assert.strictEqual(macchinaFiscale.passa("leggo", "SEGNATO").cambiato, false, "da «leggo» non si va a stampare");
  assert.strictEqual(macchinaFiscale.passa("segno", "SEGNATO").stato, "stampo");
  assert.strictEqual(macchinaFiscale.passa("stampo", "DUBBIO").stato, "verifico");
  assert.strictEqual(macchinaFiscale.passa("sicurezza", "SVEGLIA").stato, "sicurezza");
});

test("scontrino normale: una stampa, il numero della stampante sul registro", async () => {
  const t = await prepara();
  try {
    const r = t.server.aggiungi();
    await t.finche(() => r.scontrino === "stampato");
    assert.strictEqual(r.numero, "0012-0034");
    assert.strictEqual(t.vendite().length, 1);
    assert.strictEqual(t.giornale.tutte().length, 0);
    const azioni = t.server.chiamate.map((c) => c.azione);
    assert.ok(azioni.indexOf("invio") < azioni.indexOf("esito"), "il segno va sul server prima della stampa");
  } finally {
    await t.ferma();
  }
});

test("risposta persa DOPO la stampa: ritrovato sulla stampante, nessuna seconda stampa", async () => {
  const t = await prepara();
  try {
    t.finta.stato.guasti.push("stampa_e_tace");
    const r = t.server.aggiungi();
    await t.finche(() => r.scontrino === "stampato");
    assert.strictEqual(r.numero, "0012-0034");
    assert.strictEqual(t.vendite().length, 1);
  } finally {
    await t.ferma();
  }
});

test("collegamento caduto PRIMA della stampa: la stampante dice niente di nuovo, si rimanda una volta", async () => {
  const t = await prepara();
  try {
    t.finta.stato.guasti.push("tace");
    const r = t.server.aggiungi();
    await t.finche(() => r.scontrino === "in_coda" && !r.incerto);
    assert.strictEqual(t.vendite().length, 0);
    t.orologio.avanza(11000);
    await t.finche(() => r.scontrino === "stampato");
    assert.strictEqual(t.vendite().length, 1);
    assert.strictEqual(r.numero, "0012-0034");
  } finally {
    await t.ferma();
  }
});

test("ponte spento dopo l'invio: chi lo riprende verifica PRIMA, e non ristampa", async () => {
  const t = await prepara();
  try {
    const r = t.server.aggiungi();
    // Un ponte di prima: ha preso lo scontrino, segnato l'invio, stampato… e si è spento.
    const l = (await t.server.cassaPonte(INDIRIZZO, "lavoro", { fiscale_attivo: true })).dati.lavoro;
    await t.server.cassaPonte(INDIRIZZO, "invio", { id: l.id, presa: l.presa, prima: { z: 12, numero: 33, totale: 0 } });
    await t.driver.stampaScontrino({ righe: RIGHE, sconto: 0, pagamenti: [{ tipo: "contanti", importo: 200 }, { tipo: "elettronico", importo: 150 }], totale: 350 });
    assert.strictEqual(t.vendite().length, 1);
    t.orologio.avanza(200000); // presa scaduta
    await t.finche(() => r.scontrino === "stampato");
    assert.strictEqual(t.vendite().length, 1, "nessuna seconda stampa");
    assert.strictEqual(r.numero, "0012-0034");
    assert.match(r.dettaglio, /Ritrovato/);
  } finally {
    await t.ferma();
  }
});

test("server giù quando lo scontrino è uscito: l'esito resta sul giornale, niente altro lavoro finché non arriva", async () => {
  const t = await prepara();
  try {
    const r1 = t.server.aggiungi();
    await t.finche(() => t.vendite().length === 1);
    t.server.giu = true;
    await t.gira(5);
    assert.strictEqual(r1.scontrino, "da_stampare");
    assert.strictEqual(t.giornale.tutte().length, 1);
    const r2 = t.server.aggiungi();
    t.riavvia(); // anche dopo un riavvio
    t.server.giu = false;
    await t.finche(() => r1.scontrino === "stampato" && r2.scontrino === "stampato");
    assert.strictEqual(r1.numero, "0012-0034");
    assert.strictEqual(r2.numero, "0012-0035");
    assert.strictEqual(t.vendite().length, 2);
  } finally {
    await t.ferma();
  }
});

test("un altro programma stampa nel frattempo e la risposta si perde: incerto, decide una persona", async () => {
  const t = await prepara();
  try {
    t.finta.stato.guasti.push("stampa_altro_e_tace");
    const r = t.server.aggiungi();
    await t.finche(() => r.scontrino === "errore");
    assert.strictEqual(r.incerto, true);
    assert.match(r.dettaglio, /cambiato troppo/);
    assert.strictEqual(t.vendite().length, 1, "il nostro è uscito una volta, mai ristampato");
    await t.gira(10);
    assert.strictEqual(t.vendite().length, 1);
  } finally {
    await t.ferma();
  }
});

test("la stampante registra un altro totale (importi letti ×100): registrato, poi FERMO di sicurezza", async () => {
  const t = await prepara({ finta: { fattoreImporti: 100 } });
  try {
    const r1 = t.server.aggiungi();
    const r2 = t.server.aggiungi();
    await t.finche(() => r1.scontrino === "stampato");
    assert.match(r1.dettaglio, /ATTENZIONE.*35000.*350/);
    await t.gira(20);
    assert.strictEqual(t.ciclo.stato().stato, "sicurezza");
    assert.strictEqual(r2.scontrino, "da_stampare", "il secondo non parte");
    assert.ok(t.giornale.prendi(CHIAVE_FERMO));
    t.riavvia();
    await t.gira(5);
    assert.strictEqual(r2.scontrino, "da_stampare", "neanche dopo un riavvio");
    const ultimo = t.server.chiamate.filter((c) => c.azione === "lavoro").at(-1).corpo;
    assert.strictEqual(ultimo.fiscale_attivo, false);
    assert.match(ultimo.dettaglio, /Fermo di sicurezza/);
  } finally {
    await t.ferma();
  }
});

test("senza poter leggere l'ultimo documento il ponte non stampa: lo scontrino aspetta col motivo", async () => {
  const t = await prepara({ finta: { senzaUltimoDocumento: true } });
  try {
    const r = t.server.aggiungi();
    await t.gira(15);
    assert.strictEqual(t.vendite().length, 0);
    assert.strictEqual(r.scontrino, "in_coda");
    assert.match(r.dettaglio, /ultimo documento/);
  } finally {
    await t.ferma();
  }
});

test("scontrino che non torna: rifiutato senza mandarlo alla stampante", async () => {
  const t = await prepara();
  try {
    const r = t.server.aggiungi({ pagamenti: { contanti: 100, elettronico: 0, buoni_pasto: 0, non_riscosso: 0 } });
    await t.finche(() => r.scontrino === "errore");
    assert.match(r.dettaglio, /pagamenti non coincidono/);
    assert.ok(!t.finta.stato.richieste.some((x) => x.includes("beginFiscalReceipt")));
  } finally {
    await t.ferma();
  }
});

test("carta finita: lo scontrino aspetta in coda con il motivo e poi esce", async () => {
  const t = await prepara();
  try {
    t.finta.stato.carta = false;
    const r = t.server.aggiungi();
    await t.finche(() => r.scontrino === "in_coda");
    assert.strictEqual(r.incerto, false, "rifiuto provato dall'ultimo documento");
    assert.match(r.dettaglio, /Carta finita/);
    t.finta.stato.carta = true;
    t.orologio.avanza(11000);
    await t.finche(() => r.scontrino === "stampato");
    assert.strictEqual(t.vendite().length, 1);
  } finally {
    await t.ferma();
  }
});

test("comandi: cassetto, preconto, annullo con i numeri della stampante, chiusura dopo gli scontrini", async () => {
  const t = await prepara();
  try {
    const r = t.server.aggiungi();
    const z = t.server.comando("chiusura");
    await t.finche(() => r.scontrino === "stampato");
    const cassetto = t.server.comando("cassetto");
    const preconto = t.server.comando("preconto", { titolo: "Tavolo 4", righe: [{ descrizione: "Pizza", quantita: 2, unitario: 800 }], totale_cent: 1600 });
    const annullo = t.server.comando("annullo", { chiusura: "0012", documento: "0034", data: "2026-11-28", totale_cent: 350 });
    await t.finche(() => [z, cassetto, preconto, annullo].every((c) => c.stato === "fatto"));
    // la chiusura chiesta prima aspetta lo scontrino, poi va per prima: l'annullo è il primo documento della chiusura 13
    const ordine = t.finta.stato.richieste.map((x) => (x.includes("beginFiscalReceipt") ? "scontrino" : x.includes("printZReport") ? "Z" : null)).filter(Boolean);
    assert.deepStrictEqual(ordine, ["scontrino", "Z"]);
    assert.deepStrictEqual(annullo.risultato, { chiusura: "0013", documento: "0001", data: "2026-11-28" });
    assert.strictEqual(t.finta.stato.cassetti, 1);
    assert.strictEqual(t.finta.stato.preconti, 1);
    assert.strictEqual(z.risultato.chiusura, "0012");
  } finally {
    await t.ferma();
  }
});

test("fiscale spenta in locale.json: nessuna richiesta alla stampante, il ponte dice solo che è vivo", async () => {
  const t = await prepara({ attivo: false });
  try {
    t.server.aggiungi();
    await t.gira(6);
    assert.strictEqual(t.finta.stato.richieste.length, 0);
    assert.ok(t.server.chiamate.every((c) => c.azione === "lavoro" && c.corpo.fiscale_attivo === false));
  } finally {
    await t.ferma();
  }
});

test("il server risponde «da_verificare» al segno: niente stampa, esito incerto, decide una persona", async () => {
  const orologio = orologioFinto();
  const srv = serverFinto(orologio);
  const t = await prepara({ orologio, server: srv });
  try {
    const r = srv.aggiungi();
    // Un ponte sbagliato prima di questo: segnato con un altro ultimo documento e lasciato incerto,
    // ma il server lo ridà come se non lo fosse (o lo legge un secondo ponte con un'altra idea).
    Object.assign(r, { incerto: true, prima: { z: 12, numero: 30 } });
    const orig = srv.cassaPonte;
    srv.cassaPonte = async (i, azione, corpo) => {
      const risposta = await orig(i, azione, corpo);
      if (azione === "lavoro" && risposta.dati && risposta.dati.lavoro) risposta.dati.lavoro.incerto = false;
      return risposta;
    };
    await t.finche(() => r.scontrino === "errore");
    assert.strictEqual(t.vendite().length, 0, "mai stampato");
    assert.ok(!t.finta.stato.richieste.some((x) => x.includes("beginFiscalReceipt")));
    assert.strictEqual(r.incerto, true);
    assert.deepStrictEqual(r.prima, { z: 12, numero: 30 }, "la prova resta quella di prima");
    assert.match(r.dettaglio, /cambiato dall'invio di prima/);
  } finally {
    await t.ferma();
  }
});

test("prova senza stampare («stato»): anche a fiscale spenta, solo domande, il riassunto alla cassa", async () => {
  const t = await prepara({ attivo: false });
  try {
    const p = t.server.comando("stato");
    await t.finche(() => p.stato === "fatto");
    assert.match(p.dettaglio, /pronta · matricola …2345 · ultimo documento 12\/33 · fiscale ancora spenta/);
    assert.deepStrictEqual(p.risultato, { data: "2026-11-28" });
    assert.ok(t.finta.stato.richieste.every((x) => /queryPrinterStatus|getInfo|getVatTotalsOnDemand/.test(x)), "niente che stampa");
    assert.strictEqual(t.finta.stato.documenti.length, 0);
    assert.strictEqual(t.finta.stato.preconti + t.finta.stato.cassetti, 0);
  } finally {
    await t.ferma();
  }
});

test("prova senza stampare: carta finita o ultimo documento illeggibile si dicono; senza stampante, errore chiaro", async () => {
  const t = await prepara({ finta: { senzaUltimoDocumento: true } });
  try {
    const a = t.server.comando("stato");
    await t.finche(() => a.stato === "fatto");
    assert.match(a.dettaglio, /ultimo documento NON leggibile/);
    t.finta.stato.carta = false;
    const b = t.server.comando("stato");
    await t.finche(() => b.stato === "errore");
    assert.match(b.dettaglio, /Carta finita/);
  } finally {
    await t.ferma();
  }
  const orologio = orologioFinto();
  const srv = serverFinto(orologio);
  const ciclo = creaCicloFiscale({
    indirizzo: INDIRIZZO, driver: null, attivo: false, profilo: PROFILO, server: srv,
    giornale: creaGiornale(path.join(cartellaProvvisoria("prova"), "g.json"), { ora: orologio.ora }),
    dormi: orologio.dormi, ora: orologio.ora, log: silenzio,
  });
  const c = srv.comando("stato");
  for (let i = 0; i < 6 && c.stato !== "errore"; i++) orologio.avanza(await ciclo.passo());
  assert.strictEqual(c.stato, "errore");
  assert.match(c.dettaglio, /non trovata in rete/);
});

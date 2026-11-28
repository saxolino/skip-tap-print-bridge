/**
 * Carta e coperchio sulla 9100 (DLE EOT): una stampante finta che risponde
 * (o non risponde) alla domanda di stato, e il ciclo delle comande che non
 * segna «stampata» una comanda uscita senza carta.
 */
const { test } = require("node:test");
const assert = require("node:assert");
const net = require("node:net");
const path = require("node:path");
const { leggiStato, problemaDi, chiediStatoCarta, statoCartaPerCfg, DOMANDA } = require("../src/comande/statoCarta");
const { creaCicloComande } = require("../src/comande/ciclo");
const { creaGiornale } = require("../src/ponte/giornale");
const { cartellaProvvisoria, orologioFinto } = require("./aiuti");
const fixture = require("./fixtures/comande-dal-server.json");

// Byte di stato: 0x12 = tutto a posto (bit 1 e 4 sempre a 1).
const OK = [0x12, 0x12, 0x12];
const CARTA_FINITA = [0x1a, 0x32, 0x72]; // fuori linea; ferma per carta; sensore: finita
const COPERCHIO = [0x1a, 0x16, 0x12];
const QUASI_FINITA = [0x12, 0x12, 0x1e];

/** Stampante ESC/POS finta sulla 9100: risponde a DLE EOT con i byte dati, o tace. */
async function stampanteFinta(risposta) {
  const domande = [];
  const server = net.createServer((s) => {
    s.on("data", (d) => {
      domande.push(Buffer.from(d));
      if (risposta.byte) s.write(Buffer.from(risposta.byte));
    });
    s.on("error", () => {});
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { porta: server.address().port, domande, risposta, ferma: () => new Promise((r) => server.close(r)) };
}

test("byte di stato: carta finita, coperchio aperto, quasi finita; byte qualunque = nessuna risposta", () => {
  assert.strictEqual(problemaDi(leggiStato(OK)), null);
  assert.strictEqual(problemaDi(leggiStato(CARTA_FINITA)), "Carta finita");
  assert.strictEqual(problemaDi(leggiStato(COPERCHIO)), "Coperchio della stampante aperto");
  assert.strictEqual(leggiStato(QUASI_FINITA).quasiFinita, true);
  assert.strictEqual(problemaDi(leggiStato(QUASI_FINITA)), null, "quasi finita: si stampa ancora");
  assert.strictEqual(leggiStato([0x41, 0x42, 0x43]), null, "non sono byte di stato");
  assert.strictEqual(leggiStato([0x12]), null);
});

test("domanda vera sulla 9100: risposta letta; stampante che tace; nessuno in ascolto; non in rete", async () => {
  const parla = await stampanteFinta({ byte: CARTA_FINITA });
  const tace = await stampanteFinta({ byte: null });
  try {
    const r = await chiediStatoCarta("127.0.0.1", parla.porta, { attesaMs: 500 });
    assert.strictEqual(r.risposta, true);
    assert.strictEqual(r.stato.fineCarta, true);
    assert.deepStrictEqual(parla.domande[0], DOMANDA, "DLE EOT 1, 2, 4");
    assert.deepStrictEqual(await chiediStatoCarta("127.0.0.1", tace.porta, { attesaMs: 300 }), { risposta: false, collegato: true });
  } finally {
    await parla.ferma();
    await tace.ferma();
  }
  const chiusa = await new Promise((r) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => r(p));
    });
  });
  assert.deepStrictEqual(await chiediStatoCarta("127.0.0.1", chiusa, { attesaMs: 300 }), { risposta: false, collegato: false });
  assert.strictEqual((await statoCartaPerCfg({ interface: "printer:EPSON" })).nonInRete, true);
});

// ------------------------------------------------------------- nel ciclo --

function coda() {
  const lavori = [];
  return {
    lavori,
    chieste: 0,
    aggiungi(id) {
      lavori.push({ id, stato: "pending", tentativi: 0, errore: null, doc: fixture.esempi[0].doc });
    },
    async chiediComanda() {
      this.chieste++;
      const l = lavori.find((x) => x.stato === "pending");
      if (!l) return { tipo: "ok", dati: { job: null } };
      l.stato = "printing";
      l.tentativi++;
      return { tipo: "ok", dati: { job: { id: l.id, attempts: l.tentativi, doc: l.doc } } };
    },
    async confermaComanda(_i, id, ok, errore) {
      const l = lavori.find((x) => x.id === id);
      l.stato = ok ? "completed" : "pending";
      l.errore = ok ? null : errore;
      return { tipo: "ok", dati: { ok: true } };
    },
  };
}

async function cicloConCarta(risposta) {
  const finta = await stampanteFinta(risposta);
  const orologio = orologioFinto();
  const c = coda();
  let stampe = 0;
  const ciclo = creaCicloComande({
    indirizzo: `https://ridnraqlgqwhyzgyyrmw.supabase.co/functions/v1/print-cloud/${"c".repeat(64)}`,
    stampante: { name: "Cucina", interface: `tcp://127.0.0.1:${finta.porta}`, width: 80 },
    server: c,
    stampa: async () => {
      stampe++;
      if (risposta.dopoStampa) risposta.byte = risposta.dopoStampa;
      return { success: true };
    },
    raggiungibile: async () => true,
    statoCarta: (cfg) => statoCartaPerCfg(cfg, { attesaMs: 300 }),
    giornale: creaGiornale(path.join(cartellaProvvisoria("carta"), "giornale.json"), { ora: orologio.ora }),
    dormi: orologio.dormi,
    ora: orologio.ora,
    log: { log() {}, warn() {}, error() {} },
  });
  const gira = async (n) => {
    for (let i = 0; i < n; i++) orologio.avanza(await ciclo.passo());
  };
  return { finta, c, ciclo, gira, stampe: () => stampe };
}

test("carta finita: la comanda NON risulta stampata, torna in coda col motivo; poi niente richieste finché manca", async () => {
  const t = await cicloConCarta({ byte: CARTA_FINITA });
  try {
    t.c.aggiungi("77777777-0000-0000-0000-000000000001");
    await t.gira(4); // controllo, chiedo, stampo, confermo
    assert.strictEqual(t.stampe(), 0);
    assert.strictEqual(t.c.lavori[0].stato, "pending");
    assert.strictEqual(t.c.lavori[0].errore, "Carta finita");
    const chiestePrima = t.c.chieste;
    await t.gira(10);
    assert.strictEqual(t.c.chieste, chiestePrima, "con la carta finita non si chiede (un tentativo solo bruciato)");
    assert.strictEqual(t.ciclo.stato().carta, "Carta finita");
    t.finta.risposta.byte = OK; // rotolo nuovo
    await t.gira(6);
    assert.strictEqual(t.stampe(), 1);
    assert.strictEqual(t.c.lavori[0].stato, "completed");
    assert.strictEqual(t.c.lavori[0].tentativi, 2);
  } finally {
    await t.finta.ferma();
  }
});

test("carta finita DURANTE la stampa: comanda rimessa in coda (può essere a metà)", async () => {
  const t = await cicloConCarta({ byte: OK, dopoStampa: CARTA_FINITA });
  try {
    t.c.aggiungi("77777777-0000-0000-0000-000000000002");
    await t.gira(4);
    assert.strictEqual(t.stampe(), 1);
    assert.strictEqual(t.c.lavori[0].stato, "pending");
    assert.match(t.c.lavori[0].errore, /Carta finita durante la stampa/);
  } finally {
    await t.finta.ferma();
  }
});

test("stampante che non risponde alla domanda di stato: si stampa come sempre e non si chiede più", async () => {
  const t = await cicloConCarta({ byte: null });
  try {
    t.c.aggiungi("77777777-0000-0000-0000-000000000003");
    t.c.aggiungi("77777777-0000-0000-0000-000000000004");
    await t.gira(10);
    assert.strictEqual(t.stampe(), 2);
    assert.deepStrictEqual(t.c.lavori.map((l) => l.stato), ["completed", "completed"]);
    assert.strictEqual(t.finta.domande.length, 1, "una domanda sola, poi basta");
    assert.strictEqual(t.ciclo.stato().carta, "non si sa");
  } finally {
    await t.finta.ferma();
  }
});

test("coperchio aperto: il motivo arriva alla coda", async () => {
  const t = await cicloConCarta({ byte: COPERCHIO });
  try {
    t.c.aggiungi("77777777-0000-0000-0000-000000000005");
    await t.gira(4);
    assert.strictEqual(t.c.lavori[0].errore, "Coperchio della stampante aperto");
    assert.strictEqual(t.stampe(), 0);
  } finally {
    await t.finta.ferma();
  }
});

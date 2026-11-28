/**
 * Rotte /skiptap: solo la dashboard Skip Tap, codice del ponte per i cambi,
 * solo server Skip Tap, niente sostituzioni silenziose, e nessuna richiesta
 * strana che faccia cadere il programma.
 */
const { test } = require("node:test");
const assert = require("node:assert");
const express = require("express");
const { rotteSkipTap, asincrono } = require("../src/ponte/rotte");
const { normalizzaLocale } = require("../src/ponte/locale");

const BUONO = `https://ridnraqlgqwhyzgyyrmw.supabase.co/functions/v1/print-cloud/${"a".repeat(64)}`;
const ALTRO_BUONO = `https://ridnraqlgqwhyzgyyrmw.supabase.co/functions/v1/print-cloud/${"b".repeat(64)}`;
const CODICE = "K7PQ2M9X";

function ponteFinto() {
  let locale = normalizzaLocale({ codiceAbbinamento: CODICE });
  return {
    ricariche: 0,
    leggiLocale: () => JSON.parse(JSON.stringify(locale)),
    salvaLocale: (l) => {
      locale = normalizzaLocale(l);
    },
    codice: () => CODICE,
    stato: () => [],
    async ricarica() {
      this.ricariche++;
    },
  };
}

async function avvia(ponte) {
  const app = express();
  const silenzio = { log() {}, warn() {}, error() {} };
  app.use(rotteSkipTap({ ponte: () => ponte, stampanti: () => [{ name: "Cucina" }, { name: "100%" }], log: silenzio }));
  app.get("/boom", asincrono(async () => {
    throw new Error("rotto");
  }, silenzio));
  const server = await new Promise((r) => {
    const s = app.listen(0, "127.0.0.1", () => r(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const chiama = (metodo, percorso, { corpo, codice, origine } = {}) =>
    fetch(base + percorso, {
      method: metodo,
      headers: {
        ...(corpo ? { "Content-Type": "application/json" } : {}),
        ...(codice ? { "X-Codice-Ponte": codice } : {}),
        ...(origine ? { Origin: origine } : {}),
      },
      body: corpo ? (typeof corpo === "string" ? corpo : JSON.stringify(corpo)) : undefined,
    });
  return { server, chiama };
}

test("un altro sito non comanda il ponte, la dashboard Skip Tap sì", async () => {
  const p = ponteFinto();
  const { server, chiama } = await avvia(p);
  try {
    const pre = await chiama("OPTIONS", "/skiptap", { origine: "https://sito-qualsiasi.example" });
    assert.strictEqual(pre.status, 403);
    assert.strictEqual(pre.headers.get("access-control-allow-origin"), null);
    const post = await chiama("POST", "/skiptap", { origine: "https://sito-qualsiasi.example", codice: CODICE, corpo: { stampante: "Cucina", indirizzo: BUONO } });
    assert.strictEqual(post.status, 403);
    assert.strictEqual(p.leggiLocale().comande.length, 0);

    const ok = await chiama("OPTIONS", "/skiptap", { origine: "https://skiptap.com" });
    assert.strictEqual(ok.status, 204);
    assert.strictEqual(ok.headers.get("access-control-allow-origin"), "https://skiptap.com");
  } finally {
    server.close();
  }
});

test("collegare chiede il codice del ponte; 5 sbagliati = un minuto di attesa", async () => {
  const p = ponteFinto();
  const { server, chiama } = await avvia(p);
  try {
    assert.strictEqual((await chiama("POST", "/skiptap", { corpo: { stampante: "Cucina", indirizzo: BUONO } })).status, 401);
    // il primo senza codice conta già come sbagliato: altri 3, poi il quinto
    for (let i = 0; i < 3; i++) {
      assert.strictEqual((await chiama("POST", "/skiptap", { codice: "SBAGLIAT", corpo: { stampante: "Cucina", indirizzo: BUONO } })).status, 401);
    }
    assert.strictEqual((await chiama("POST", "/skiptap", { codice: "SBAGLIAT", corpo: { stampante: "Cucina", indirizzo: BUONO } })).status, 401);
    // bloccato anche col codice giusto
    assert.strictEqual((await chiama("POST", "/skiptap", { codice: CODICE, corpo: { stampante: "Cucina", indirizzo: BUONO } })).status, 429);
    assert.strictEqual(p.leggiLocale().comande.length, 0);
  } finally {
    server.close();
  }
});

test("solo indirizzi di Skip Tap, e un collegamento non si sostituisce senza dirlo", async () => {
  const p = ponteFinto();
  const { server, chiama } = await avvia(p);
  try {
    const fuori = `https://server-di-altri.example/functions/v1/print-cloud/${"a".repeat(64)}`;
    assert.strictEqual((await chiama("POST", "/skiptap", { codice: CODICE, corpo: { stampante: "Cucina", indirizzo: fuori } })).status, 400);
    const altroProgetto = `https://altro.supabase.co/functions/v1/print-cloud/${"a".repeat(64)}`;
    assert.strictEqual((await chiama("POST", "/skiptap", { codice: CODICE, corpo: { stampante: "Cucina", indirizzo: altroProgetto } })).status, 400);

    assert.strictEqual((await chiama("POST", "/skiptap", { codice: CODICE, corpo: { stampante: "Cucina", indirizzo: BUONO } })).status, 200);
    assert.strictEqual(p.ricariche, 1);
    const doppio = await chiama("POST", "/skiptap", { codice: CODICE, corpo: { stampante: "Cucina", indirizzo: ALTRO_BUONO } });
    assert.strictEqual(doppio.status, 409);
    assert.strictEqual(p.leggiLocale().comande[0].indirizzo, BUONO, "il collegamento di prima resta");
    const sost = await chiama("POST", "/skiptap", { codice: CODICE, corpo: { stampante: "Cucina", indirizzo: ALTRO_BUONO, sostituisci: true } });
    assert.strictEqual(sost.status, 200);
    assert.strictEqual(p.leggiLocale().comande[0].indirizzo, ALTRO_BUONO);
    // lo stato non mostra mai il codice intero
    const stato = await (await chiama("GET", "/skiptap")).json();
    assert.ok(!JSON.stringify(stato).includes("b".repeat(64)));
  } finally {
    server.close();
  }
});

test("nomi con «%», codifiche rotte, json rotto ed errori nei gestori: risposte, mai un crash", async () => {
  const p = ponteFinto();
  const { server, chiama } = await avvia(p);
  try {
    // «100%» arriva come %25: Express lo decodifica una volta sola
    assert.strictEqual((await chiama("POST", "/skiptap", { codice: CODICE, corpo: { stampante: "100%", indirizzo: BUONO } })).status, 200);
    const via = await chiama("DELETE", `/skiptap/${encodeURIComponent("100%")}`, { codice: CODICE });
    assert.strictEqual(via.status, 200);
    assert.strictEqual(p.leggiLocale().comande.length, 0);
    // codifica rotta (prima faceva saltare decodeURIComponent dentro un gestore asincrono)
    const rotta = await chiama("DELETE", "/skiptap/%E0%A4%A", { codice: CODICE });
    assert.ok(rotta.status === 400 || rotta.status === 404, `stato ${rotta.status}`);
    const jsonRotto = await chiama("POST", "/skiptap", { codice: CODICE, corpo: "{non json" });
    assert.strictEqual(jsonRotto.status, 400);
    assert.strictEqual((await chiama("GET", "/boom")).status, 500);
    // il server è ancora vivo
    assert.strictEqual((await chiama("GET", "/skiptap")).status, 200);
  } finally {
    server.close();
  }
});

test("errori mai gestiti: scritti senza chiudere; eccezione grave: uscita pulita per il riavvio del servizio", () => {
  const { EventEmitter } = require("node:events");
  const { proteggiProcesso } = require("../src/ponte/processo");
  const finto = new EventEmitter();
  const uscite = [];
  finto.exit = (c) => uscite.push(c);
  const scritti = [];
  proteggiProcesso(finto, { error: (...a) => scritti.push(a.join(" ")) });
  finto.emit("unhandledRejection", new Error("promessa persa"));
  assert.deepStrictEqual(uscite, []);
  assert.ok(scritti[0].includes("promessa persa"));
  finto.emit("uncaughtException", new Error("grave"));
  assert.deepStrictEqual(uscite, [1]);
});

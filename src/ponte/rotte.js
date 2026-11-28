/**
 * rotte — gli indirizzi locali del ponte per collegare le stampanti alla coda
 * Skip Tap (http://localhost:9100/skiptap). Tre protezioni:
 *
 * 1. Origine: dal browser rispondono solo ai siti della dashboard Skip Tap
 *    (skiptap.com, più quelli aggiunti in locale.json). Un altro sito aperto
 *    sullo stesso PC riceve 403, anche alla domanda preliminare (OPTIONS).
 *    Queste rotte si montano PRIMA di `cors()` aperto del resto del server.
 * 2. Codice del ponte: collegare o scollegare chiede l'intestazione
 *    `X-Codice-Ponte` con il codice di 8 caratteri che il ponte scrive al suo
 *    avvio (e in locale.json). Dopo 5 codici sbagliati si aspetta un minuto.
 * 3. Server ammessi: l'indirizzo deve essere di un server Skip Tap
 *    (locale.indirizzoValido) e un collegamento esistente non si sostituisce
 *    senza dirlo (`sostituisci: true`).
 *
 * Ogni errore diventa una risposta (400/500): niente eccezioni perse che
 * fermerebbero il programma.
 */

const express = require("express");
const crypto = require("crypto");
const { indirizzoValido, indirizzoNascosto, originiAmmesse, serverAmmessiDi } = require("./locale");

/** Un gestore asincrono che non può far cadere il programma: un errore diventa 500. */
function asincrono(fn, log = console) {
  return (req, res, next) => {
    Promise.resolve()
      .then(() => fn(req, res, next))
      .catch((err) => {
        log.error(`[Ponte] ${req.method} ${req.path}: ${err && err.message ? err.message : String(err)}`);
        if (!res.headersSent) res.status(500).json({ error: "Errore interno del ponte" });
      });
  };
}

const HOST_LOCALE_RE = /^(localhost|127\.0\.0\.1):\d{1,5}$/;

/**
 * La richiesta viene dalla pagina del ponte (/collega), aperta su questo PC?
 * Host localhost o 127.0.0.1 (niente DNS rebinding) e, dal browser, Origin
 * esattamente http://<stesso Host>. Senza Origin: un programma di questo PC.
 */
function daQuestaPagina(req) {
  const host = String(req.get("Host") || "").toLowerCase();
  if (!HOST_LOCALE_RE.test(host)) return false;
  const origine = req.get("Origin");
  return !origine || origine === `http://${host}`;
}

function stessoCodice(dato, atteso) {
  const a = Buffer.from(String(dato || ""));
  const b = Buffer.from(String(atteso || ""));
  return a.length === b.length && b.length > 0 && crypto.timingSafeEqual(a, b);
}

/**
 * La guardia del ponte, UNA per programma (il conto dei codici sbagliati è
 * comune a tutte le rotte):
 *   origine  — per OGNI rotta: dal browser rispondono solo i siti della
 *              dashboard Skip Tap; un altro sito riceve 403, anche alla
 *              domanda preliminare (OPTIONS). Senza Origin (programmi di
 *              questo PC) si passa.
 *   codice   — per le rotte che cambiano le impostazioni: intestazione
 *              X-Codice-Ponte col codice di 8 caratteri; 5 sbagliati = un
 *              minuto di attesa.
 * @param {{ ponte: () => any, log?: Console, ora?: () => number }} o
 */
function creaGuardia({ ponte, log = console, ora = Date.now }) {
  let sbagliati = 0;
  let bloccatoFino = 0;
  return {
    origine(req, res, next) {
      const origine = req.get("Origin");
      // La pagina del ponte (/collega) parla solo con sé stessa: la sua origine
      // è ammessa SOLO lì, e lì non si mandano intestazioni CORS (non servono).
      if ((req.path === "/collega" || req.path === "/collega/stato") && origine && daQuestaPagina(req)) return next();
      if (origine) {
        const p = ponte();
        const ammesse = originiAmmesse(p ? p.leggiLocale() : null);
        if (!ammesse.includes(origine)) {
          log.warn(`[Ponte] richiesta da un sito non ammesso (${String(origine).slice(0, 80)}) rifiutata`);
          return res.status(403).json({ error: "Questo sito non può comandare il ponte" });
        }
        res.set("Access-Control-Allow-Origin", origine);
        res.set("Vary", "Origin");
        res.set("Access-Control-Allow-Headers", "Content-Type, X-Codice-Ponte");
        res.set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
        // Chrome chiede il permesso per parlare da un sito a questo PC (rete privata).
        if (req.get("Access-Control-Request-Private-Network") === "true") res.set("Access-Control-Allow-Private-Network", "true");
      }
      if (req.method === "OPTIONS") return res.status(204).end();
      return next();
    },
    codice(req, res, next) {
      const p = ponte();
      if (!p) return res.status(503).json({ error: "Ponte non ancora acceso" });
      if (ora() < bloccatoFino) return res.status(429).json({ error: "Troppi codici sbagliati: riprova tra un minuto" });
      if (!stessoCodice(req.get("X-Codice-Ponte"), p.codice())) {
        sbagliati++;
        if (sbagliati >= 5) {
          sbagliati = 0;
          bloccatoFino = ora() + 60000;
        }
        return res.status(401).json({ error: "Codice del ponte sbagliato: lo trovi sul PC dove gira il ponte" });
      }
      sbagliati = 0;
      return next();
    },
  };
}

/**
 * @param {{ ponte: () => any, stampanti: () => Array<{name: string}>, guardia?: ReturnType<typeof creaGuardia>,
 *           log?: Console, ora?: () => number }} o
 */
function rotteSkipTap({ ponte, stampanti, guardia, log = console, ora = Date.now }) {
  const router = express.Router();
  const g = guardia || creaGuardia({ ponte, log, ora });
  router.use("/skiptap", g.origine);
  router.use("/skiptap", express.json({ limit: "64kb" }));
  const serveIlCodice = g.codice;

  router.get("/skiptap", (_req, res) => {
    const p = ponte();
    if (!p) return res.json({ acceso: false, cicli: [] });
    const locale = p.leggiLocale();
    return res.json({
      acceso: true,
      collegate: locale.comande.map((c) => ({ stampante: c.stampante, indirizzo: indirizzoNascosto(c.indirizzo) })),
      fiscale: { attivo: locale.fiscale.attivo, driver: locale.fiscale.driver, indirizzo: locale.fiscale.indirizzo },
      cicli: p.stato(),
    });
  });

  router.post(
    "/skiptap",
    serveIlCodice,
    asincrono(async (req, res) => {
      const { stampante, indirizzo, sostituisci } = req.body || {};
      const p = ponte();
      if (typeof stampante !== "string" || !stampanti().some((s) => s.name === stampante)) {
        return res.status(404).json({ error: `Stampante "${String(stampante)}" non trovata su questo PC` });
      }
      const locale = p.leggiLocale();
      if (!indirizzoValido(indirizzo, "print-cloud", serverAmmessiDi(locale))) {
        return res.status(400).json({ error: "Indirizzo non valido o non di Skip Tap: copialo intero dall'admin (Stampanti → Collega)" });
      }
      const gia = locale.comande.find((c) => c.stampante === stampante);
      if (gia && gia.indirizzo !== indirizzo && sostituisci !== true) {
        return res.status(409).json({ error: `«${stampante}» è già collegata (${indirizzoNascosto(gia.indirizzo)}): per cambiarla manda "sostituisci": true` });
      }
      locale.comande = locale.comande.filter((c) => c.stampante !== stampante).concat([{ stampante, indirizzo }]);
      p.salvaLocale(locale);
      await p.ricarica();
      log.log(`[Ponte] «${stampante}» collegata a ${indirizzoNascosto(indirizzo)}${gia ? " (sostituito il collegamento di prima)" : ""}`);
      return res.json({ success: true });
    }, log),
  );

  router.delete(
    "/skiptap/:stampante",
    serveIlCodice,
    asincrono(async (req, res) => {
      // Express ha già decodificato il nome: niente seconda decodifica (un «%» la farebbe saltare).
      const nome = req.params.stampante;
      const p = ponte();
      const locale = p.leggiLocale();
      if (!locale.comande.some((c) => c.stampante === nome)) {
        return res.status(404).json({ error: `«${nome}» non è collegata` });
      }
      locale.comande = locale.comande.filter((c) => c.stampante !== nome);
      p.salvaLocale(locale);
      await p.ricarica();
      log.log(`[Ponte] «${nome}» scollegata dalla coda Skip Tap`);
      return res.json({ success: true });
    }, log),
  );

  // Corpo non leggibile (json rotto): 400, mai un errore che risale.
  router.use("/skiptap", (err, _req, res, _next) => {
    if (res.headersSent) return;
    res.status(err && err.status === 413 ? 413 : 400).json({ error: "Richiesta non valida" });
  });

  return router;
}

module.exports = { rotteSkipTap, creaGuardia, asincrono, daQuestaPagina };

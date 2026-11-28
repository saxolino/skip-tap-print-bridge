/**
 * abbina — collegare questo PC a Skip Tap con il codice breve dell'admin:
 * - codice del LOCALE (Stampanti → «Collega il tablet o il PC»): la risposta
 *   ha tipo "ponte"; il codice del locale vale per tutto cassa-ponte e per
 *   l'elenco delle stampanti che l'admin chiama per nome (ponte/sincro.js);
 * - codice di UNA stampante (come prima): l'indirizzo della sua coda.
 *
 * Il codice: 10 caratteri, cifre 2-9 e lettere senza I, L, O, mostrati
 * «K7Q2 M9XD 3P»; si accetta minuscolo, con spazi o trattini, o il testo del
 * QR («SKIPTAP:STAMPANTE:K7Q2M9XD3P»). Vale 10 minuti e UNA volta sola: il
 * server (edge stampanti-abbina di skip-tap-flow) lo scambia con l'indirizzo
 * di sempre (print-cloud/<codice della stampante>).
 *
 * Regole qui:
 * - prima di spendere il codice si controlla tutto quello che si può dire
 *   da qui: la stampante esiste su questo PC, non è già collegata ad altro
 *   (serve «sostituisci»), il codice ha la forma giusta;
 * - UNA chiamata per codice, mai ripetuta da sola: se la risposta si perde il
 *   codice può essere già speso, e si chiede di premere «Nuovo codice»;
 * - l'indirizzo che torna deve passare indirizzoValido (server ammessi);
 * - dopo 5 codici sbagliati di fila si aspetta un minuto anche qui (il server
 *   conta già per indirizzo IP e per codice).
 */

const { indirizzoValido, indirizzoNascosto, serverAmmessiDi, normalizzaLocale, SERVER_SKIPTAP } = require("./locale");

const CODICE_RE = /^[2-9A-HJKMNP-Z]{10}$/;
const PREFISSO_QR = "SKIPTAP:STAMPANTE:";

/** Quello che si scrive o si inquadra → «K7Q2M9XD3P», o null se non può essere un codice. */
function normalizzaCodice(testo) {
  if (typeof testo !== "string") return null;
  let s = testo.trim().toUpperCase();
  if (s.startsWith(PREFISSO_QR)) s = s.slice(PREFISSO_QR.length);
  s = s.replace(/[\s.-]/g, "");
  return CODICE_RE.test(s) ? s : null;
}

/** «K7Q2M9XD3P» → «K7Q2 M9XD 3P». */
function codiceLeggibile(codice) {
  return CODICE_RE.test(codice) ? `${codice.slice(0, 4)} ${codice.slice(4, 8)} ${codice.slice(8)}` : codice;
}

/**
 * Lo scambio col server.
 * @param {{ fetch?: typeof fetch, base?: string, attesaMs?: number }} [o]
 */
function creaScambio({ fetch: fetchFn = globalThis.fetch, base = `https://${SERVER_SKIPTAP[0]}`, attesaMs = 15000 } = {}) {
  const url = `${base.replace(/\/+$/, "")}/functions/v1/stampanti-abbina`;
  return async function scambia(codice) {
    let r;
    try {
      r = await fetchFn(url, {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ codice }),
        redirect: "error",
        signal: AbortSignal.timeout(attesaMs),
      });
    } catch {
      return { tipo: "rete" };
    }
    let dati = null;
    try {
      dati = await r.json();
    } catch {
      dati = null;
    }
    // Codice del locale («Collega il tablet o il PC»): vale per tutto il locale.
    if (r.status === 200 && dati && dati.ok === true && dati.tipo === "ponte" && typeof dati.ponte === "string" && typeof dati.indirizzo_ponte === "string") {
      return { tipo: "ponte", ponte: dati.ponte, indirizzo: dati.indirizzo_ponte, locale: typeof dati.locale === "string" ? dati.locale : null };
    }
    if (r.status === 200 && dati && dati.ok === true && typeof dati.indirizzo === "string") {
      return {
        tipo: "ok",
        indirizzo: dati.indirizzo,
        stampante: typeof dati.stampante === "string" ? dati.stampante : null,
        locale: typeof dati.locale === "string" ? dati.locale : null,
      };
    }
    if (r.status === 404) return { tipo: "sbagliato" };
    if (r.status === 400) return { tipo: "non_valido" };
    if (r.status === 429) {
      const s = Number((dati && dati.riprova_tra) || r.headers.get("Retry-After") || 60);
      return { tipo: "troppi", riprovaTra: Number.isFinite(s) && s > 0 ? Math.ceil(s) : 60 };
    }
    return { tipo: "rete" };
  };
}

const MESSAGGI = {
  non_valido: "Il codice ha 10 tra lettere e cifre, come «K7Q2 M9XD 3P»: controllalo nell'admin.",
  sbagliato: "Codice sbagliato o scaduto: nell'admin premi «Nuovo codice» e scrivi quello.",
  rete: "Non riesco a parlare con Skip Tap: controlla internet. Se il codice risulta già usato, nell'admin premi «Nuovo codice».",
};

/**
 * Collega una stampante di questo PC con il codice. Ritorna sempre
 * { ok, stato (http), messaggio, ... }: mai un'eccezione per un codice sbagliato.
 * @param {{ ponte: any, stampanti: () => Array<{name: string}>, scambia: (c: string) => Promise<any>,
 *           log?: Console, ora?: () => number }} o
 */
function creaAbbina({ ponte, stampanti, scambia, dopoPonte = null, log = console, ora = Date.now }) {
  let sbagliati = 0;
  let fermoFino = 0;

  return async function collegaConCodice({ codice: scritto, stampante: scelta, sostituisci } = {}) {
    const p = ponte();
    if (!p) return { ok: false, stato: 503, messaggio: "Il programma non è ancora acceso: riprova tra qualche secondo." };
    // La stampante si sceglie solo per il codice di UNA stampante; il codice del locale non la chiede.
    let stampante = typeof scelta === "string" && scelta !== "" ? scelta : null;
    if (stampante !== null && !stampanti().some((s) => s.name === stampante)) {
      return { ok: false, stato: 404, messaggio: "Scegli una stampante di questo PC." };
    }
    const locale = p.leggiLocale();
    const gia = stampante !== null ? locale.comande.find((c) => c.stampante === stampante) : null;
    if (gia && sostituisci !== true) {
      return {
        ok: false,
        stato: 409,
        giaCollegata: true,
        messaggio: `«${stampante}» è già collegata: spunta «Sostituisci il collegamento di prima» per cambiarla.`,
      };
    }
    const codice = normalizzaCodice(scritto);
    if (!codice) return { ok: false, stato: 400, messaggio: MESSAGGI.non_valido };
    if (ora() < fermoFino) {
      return { ok: false, stato: 429, messaggio: "Troppi codici sbagliati: aspetta un minuto e riprova." };
    }

    const r = await scambia(codice);
    if (r.tipo === "troppi") {
      const minuti = Math.max(1, Math.ceil(r.riprovaTra / 60));
      return { ok: false, stato: 429, messaggio: `Troppi codici sbagliati da questa rete: riprova tra ${minuti} ${minuti === 1 ? "minuto" : "minuti"}.` };
    }
    if (r.tipo !== "ok" && r.tipo !== "ponte") {
      if (r.tipo === "sbagliato") {
        sbagliati++;
        if (sbagliati >= 5) {
          sbagliati = 0;
          fermoFino = ora() + 60000;
        }
      }
      log.warn(`[Ponte] codice per «${stampante}» non accettato (${r.tipo})`);
      return { ok: false, stato: r.tipo === "rete" ? 502 : r.tipo === "non_valido" ? 400 : 404, messaggio: MESSAGGI[r.tipo] || MESSAGGI.rete };
    }
    sbagliati = 0;

    if (r.tipo === "ponte") {
      // Codice del locale: un codice per TUTTO cassa-ponte e per l'elenco delle stampanti.
      const adesso = p.leggiLocale();
      const nuovo = { codice: r.ponte, indirizzo: r.indirizzo, locale: r.locale };
      const prova = normalizzaLocale({ ...adesso, ponte: nuovo }).ponte;
      if (!prova) {
        log.error("[Ponte] il server ha risposto con un codice del locale non valido: collegamento NON salvato");
        return { ok: false, stato: 502, messaggio: "Risposta strana dal server: collegamento non fatto. Nell'admin premi «Nuovo codice» e riprova." };
      }
      adesso.ponte = prova;
      adesso.scollegato = false;
      adesso.stampantiDalPonte = [];
      p.salvaLocale(adesso);
      await p.ricarica();
      log.log(`[Ponte] collegato col codice del locale${prova.locale ? ` a ${prova.locale}` : ""} (${indirizzoNascosto(prova.indirizzo)})`);
      if (dopoPonte) Promise.resolve().then(dopoPonte).catch(() => {});
      return { ok: true, stato: 200, ponte: true, locale: prova.locale, messaggio: `Collegato a ${prova.locale || "Skip Tap"}` };
    }

    // Codice di UNA stampante senza averla scelta: va bene solo se sul PC ce n'è una sola.
    if (stampante === null) {
      const tutte = stampanti();
      if (tutte.length !== 1) {
        return {
          ok: false,
          stato: 409,
          messaggio: "È il codice di una stampante: scegli quale stampante di questo PC e nell'admin premi «Nuovo codice». Per collegare tutto il locale usa «Collega il tablet o il PC».",
        };
      }
      stampante = tutte[0].name;
      if (p.leggiLocale().comande.some((c) => c.stampante === stampante) && sostituisci !== true) {
        return {
          ok: false,
          stato: 409,
          giaCollegata: true,
          messaggio: `È il codice di una stampante e «${stampante}» è già collegata: spunta «Sostituisci il collegamento di prima» e nell'admin premi «Nuovo codice».`,
        };
      }
    }

    // Il server ha risposto con un indirizzo: deve essere uno di Skip Tap.
    const adesso = p.leggiLocale();
    if (!indirizzoValido(r.indirizzo, "print-cloud", serverAmmessiDi(adesso))) {
      log.error("[Ponte] il server ha risposto con un indirizzo non ammesso: collegamento NON salvato");
      return { ok: false, stato: 502, messaggio: "Risposta strana dal server: collegamento non fatto. Usa l'indirizzo lungo dell'admin." };
    }
    adesso.comande = adesso.comande.filter((c) => c.stampante !== stampante).concat([{ stampante, indirizzo: r.indirizzo }]);
    p.salvaLocale(adesso);
    await p.ricarica();
    log.log(`[Ponte] «${stampante}» collegata col codice a ${indirizzoNascosto(r.indirizzo)}${gia ? " (sostituito il collegamento di prima)" : ""}`);
    const chi = [r.stampante && `«${r.stampante}»`, r.locale].filter(Boolean).join(" di ");
    return {
      ok: true,
      stato: 200,
      stampante,
      nomeAdmin: r.stampante,
      locale: r.locale,
      messaggio: `Fatto: «${stampante}» stampa le comande${chi ? ` di ${chi}` : ""}. Fra pochi secondi nell'admin risulta «Collegata».`,
    };
  };
}

module.exports = { normalizzaCodice, codiceLeggibile, creaScambio, creaAbbina, PREFISSO_QR, MESSAGGI };

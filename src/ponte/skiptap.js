/**
 * skiptap — come il ponte parla con il server Skip Tap.
 *
 * Due edge, stesso codice della stampante nell'indirizzo:
 *   - print-cloud/<codice>   GET = prossima comanda, POST = conferma
 *     (protocollo «bridge», skip-tap-flow supabase/functions/print-cloud/handler.ts);
 *   - cassa-ponte/<codice>/<azione>   POST json (scontrini fiscali e comandi
 *     della cassa, skip-tap-flow supabase/functions/cassa-ponte/).
 *
 * Ogni risposta diventa una di queste, così i cicli decidono senza guardare
 * i codici HTTP:
 *   { tipo: "ok", dati }            200
 *   { tipo: "non_autorizzato" }     401: codice sbagliato o stampante tolta
 *   { tipo: "non_trovato", dati }   404: la comanda non è più consegnata a noi
 *   { tipo: "rifiutato", dati }     400/409/422: richiesta sbagliata, inutile ripeterla uguale
 *   { tipo: "riprova", motivo }     rete giù, tempo scaduto, 5xx, risposta illeggibile
 */

async function leggiJson(risposta) {
  const testo = await risposta.text();
  if (!testo) return null;
  try {
    return JSON.parse(testo);
  } catch {
    return undefined; // illeggibile
  }
}

/**
 * @param {{ fetch?: typeof fetch, attesaMs?: number }} [opz]
 */
function creaClienteSkipTap({ fetch: fetchFn = globalThis.fetch, attesaMs = 15000 } = {}) {
  async function chiama(metodo, url, corpo) {
    let risposta;
    try {
      risposta = await fetchFn(url, {
        method: metodo,
        headers: corpo === undefined ? { Accept: "application/json" } : { Accept: "application/json", "Content-Type": "application/json" },
        body: corpo === undefined ? undefined : JSON.stringify(corpo),
        signal: AbortSignal.timeout(attesaMs),
      });
    } catch (err) {
      return { tipo: "riprova", motivo: `server non raggiungibile (${err && err.name === "TimeoutError" ? "tempo scaduto" : err && err.message ? err.message : "rete"})` };
    }
    const s = risposta.status;
    if (s === 401 || s === 403) return { tipo: "non_autorizzato" };
    if (s >= 500 || s === 429) return { tipo: "riprova", motivo: `server occupato (${s})` };
    const dati = await leggiJson(risposta).catch(() => undefined);
    if (s === 404) return { tipo: "non_trovato", dati: dati || null };
    if (s >= 400) return { tipo: "rifiutato", stato: s, dati: dati || null };
    if (dati === undefined) return { tipo: "riprova", motivo: "risposta del server illeggibile" };
    return { tipo: "ok", dati };
  }

  return {
    /** Prossima comanda per la stampante di questo indirizzo (la segna «in stampa» sul server). */
    chiediComanda(indirizzo) {
      return chiama("GET", indirizzo);
    },
    /** Conferma della comanda: ok=false la rimette in coda sul server (fino a 3 tentativi). */
    confermaComanda(indirizzo, jobId, ok, errore) {
      const corpo = ok ? { job_id: jobId, ok: true } : { job_id: jobId, ok: false, error: String(errore || "Errore della stampante").slice(0, 300) };
      return chiama("POST", indirizzo, corpo);
    },
    /** Una delle azioni della edge cassa-ponte (lavoro, invio, esito, comando-esito, rilevate). */
    cassaPonte(indirizzo, azione, corpo) {
      return chiama("POST", `${indirizzo}/${azione}`, corpo || {});
    },
  };
}

module.exports = { creaClienteSkipTap };

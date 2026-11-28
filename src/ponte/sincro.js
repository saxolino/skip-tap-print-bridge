/**
 * sincro — le stampanti delle comande che l'admin ha chiamato per nome
 * (Cucina, Pizzeria, Bar…), chieste al server col codice del locale:
 * POST cassa-ponte/<codice del locale>/stampanti.
 *
 * Quando: all'avvio, ogni 60 secondi e subito dopo ogni rapporto «rilevate».
 * Si allinea la lista: aggiunte le nuove, aggiornati nome/indirizzo/ip/porta/
 * carta/marca, TOLTE quelle che non ci sono più — solo quelle venute da qui:
 * quelle collegate a mano col codice di una stampante restano.
 *
 * Codice del locale tolto dall'admin (o un altro tablet o PC collegato al suo
 * posto): il server risponde come a un codice sconosciuto (401). Allora il
 * programma si FERMA: dimentica il codice e le stampanti venute dal locale,
 * niente scontrini, e la pagina dice «Scollegato dall'admin: scrivi un codice
 * nuovo».
 */

const { normalizzaLocale, indirizzoNascosto } = require("./locale");

const SCOLLEGATO = "Scollegato dall'admin: scrivi un codice nuovo";

/**
 * @param {{ ponte: () => any, server: { cassaPonte: Function }, log?: Console }} o
 */
function creaSincro({ ponte, server, log = console }) {
  let inCorso = false;

  async function revoca() {
    const p = ponte();
    const l = p.leggiLocale();
    l.ponte = null;
    l.stampantiDalPonte = [];
    l.scollegato = true;
    p.salvaLocale(l);
    log.error(`[Ponte] ${SCOLLEGATO}`);
    await p.ricarica();
  }

  /** Un giro: torna { fatto, cambiato?, revocato?, stampanti? }. */
  async function giro() {
    const p = ponte();
    if (!p || inCorso) return { fatto: false };
    const locale = p.leggiLocale();
    if (!locale.ponte) return { fatto: false };
    inCorso = true;
    try {
      const r = await server.cassaPonte(locale.ponte.indirizzo, "stampanti", {});
      if (r.tipo === "non_autorizzato") {
        await revoca();
        return { fatto: true, revocato: true };
      }
      if (r.tipo === "rifiutato") {
        log.warn(`[Ponte] il server non riconosce ${indirizzoNascosto(locale.ponte.indirizzo)} come codice del locale`);
        return { fatto: false };
      }
      if (r.tipo !== "ok" || !r.dati || !Array.isArray(r.dati.stampanti)) return { fatto: false };

      // Solo voci valide (indirizzo Skip Tap, ip della rete del locale…): le altre si saltano.
      const adesso = p.leggiLocale();
      const nuove = normalizzaLocale({ ...adesso, stampantiDalPonte: r.dati.stampanti }).stampantiDalPonte;
      if (nuove.length < r.dati.stampanti.length) log.warn(`[Ponte] ${r.dati.stampanti.length - nuove.length} stampanti dal server non valide: saltate`);
      if (JSON.stringify(nuove) === JSON.stringify(adesso.stampantiDalPonte)) return { fatto: true, cambiato: false, stampanti: nuove.length };

      const prima = new Map(adesso.stampantiDalPonte.map((s) => [s.id, s]));
      const dopo = new Map(nuove.map((s) => [s.id, s]));
      for (const s of nuove) if (!prima.has(s.id)) log.log(`[Ponte] «${s.nome}» (${s.ip}:${s.porta}) riceve le comande`);
      for (const s of adesso.stampantiDalPonte) if (!dopo.has(s.id)) log.log(`[Ponte] «${s.nome}» tolta dall'admin: niente più comande`);
      adesso.stampantiDalPonte = nuove;
      p.salvaLocale(adesso);
      await p.ricarica();
      return { fatto: true, cambiato: true, stampanti: nuove.length };
    } finally {
      inCorso = false;
    }
  }

  return { giro, revoca };
}

module.exports = { creaSincro, SCOLLEGATO };

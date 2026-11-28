/**
 * driver — il contratto delle stampanti fiscali del ponte e l'elenco delle
 * marche che sa usare. Aggiungere una marca (RCH, Epson) = un driver nuovo
 * con gli stessi metodi e una riga in DRIVER; il ciclo non cambia.
 *
 * Ogni metodo torna un esito, non lancia mai:
 *   stato()                          → { stato: "pronta"|"occupata"|"carta_finita"|"non_risponde"|"errore", dettaglio?, data? }
 *   contatori()                      → { ok: true, z, numero, totale|null } | { ok: false, motivo, dettaglio }
 *   informazioni()                   → { ok: true, matricola, chiusureFatte } | { ok: false, … }
 *   stampaScontrino(doc)             → esito, se fatto { chiusura, documento, data }
 *   annulla({chiusura, documento, data}) → esito, se fatto i numeri del documento di annullo
 *   chiusura()                       → esito, se fatto { chiusura }
 *   apriCassetto(), preconto(titolo, righe, totale) → esito
 * esito = { esito: "fatto" | "non_inviato" | "rifiutato" | "incerto", motivo?, dettaglio?, riprovabile? }
 *   non_inviato = CERTO che non è arrivata; incerto = partita, risposta persa.
 *
 * doc = { righe: [{descrizione, quantita, unitario, reparto, aliquota}], sconto, pagamenti: [{tipo, importo}], totale }
 * (importi in centesimi; reparto = reparto della stampante con l'aliquota giusta).
 */

const { creaDriverCustom } = require("./custom/driver");
const { PROFILO_CUSTOM, unisciProfilo } = require("./custom/profilo");

const DRIVER = {
  "custom-xml": {
    nome: "Custom / ITAL Retail (PR2, K3…) — Web Service XML",
    verificato: false,
    crea: ({ indirizzo, porta, matricola, profilo, log }) =>
      creaDriverCustom({ indirizzo, porta, matricola, profilo: unisciProfilo(PROFILO_CUSTOM, profilo), log }),
  },
  // "rch-printf": da scrivere col manuale RCH (skip-tap-flow src/modules/cassa/driver/stampante-fiscale/rch/LEGGIMI.md)
};

/** Profilo in uso per le impostazioni di locale.json (con le correzioni). */
function profiloFiscale(fiscale) {
  return fiscale.driver === "custom-xml" ? unisciProfilo(PROFILO_CUSTOM, fiscale.profilo) : PROFILO_CUSTOM;
}

/** Driver per le impostazioni fiscali di locale.json, o null se la marca non c'è. */
function creaDriverFiscale(fiscale, log = console) {
  const voce = DRIVER[fiscale.driver];
  if (!voce) return null;
  return voce.crea({ indirizzo: fiscale.indirizzo, porta: fiscale.porta, matricola: fiscale.matricola, profilo: fiscale.profilo, log });
}

module.exports = { DRIVER, creaDriverFiscale, profiloFiscale };

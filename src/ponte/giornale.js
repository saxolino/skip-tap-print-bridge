/**
 * giornale — il quaderno del ponte, scritto su disco PRIMA di dire al server
 * com'è andata.
 *
 * Serve a non perdere niente e a non stampare due volte:
 *   - comanda stampata ma conferma non arrivata al server → alla riconsegna
 *     la si conferma senza ristamparla;
 *   - scontrino fiscale stampato ma esito non arrivato → si rimanda l'esito
 *     (con il numero) finché il server non lo prende.
 *
 * Scrittura sicura: file temporaneo e poi rinomina, così un PC spento a metà
 * non lascia un file rotto. Un file illeggibile si mette da parte (.rotto) e
 * si riparte vuoti, scrivendolo nel registro.
 */

const fsReale = require("fs");
const path = require("path");

/**
 * @param {string} percorso
 * @param {{ fs?: typeof import('fs'), ora?: () => number, log?: Console }} [opz]
 */
function creaGiornale(percorso, { fs = fsReale, ora = Date.now, log = console } = {}) {
  /** @type {Record<string, any>} */
  let voci = {};

  try {
    if (fs.existsSync(percorso)) {
      const letto = JSON.parse(fs.readFileSync(percorso, "utf-8"));
      voci = letto && typeof letto === "object" && !Array.isArray(letto) ? letto : {};
    }
  } catch (err) {
    log.error(`[Giornale] ${percorso} illeggibile (${err.message}): lo metto da parte e riparto vuoto`);
    try {
      fs.renameSync(percorso, `${percorso}.rotto`);
    } catch {
      /* niente da fare */
    }
    voci = {};
  }

  function scrivi() {
    fs.mkdirSync(path.dirname(percorso), { recursive: true });
    const tmp = `${percorso}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(voci, null, 2), "utf-8");
    fs.renameSync(tmp, percorso);
  }

  return {
    prendi(chiave) {
      return voci[chiave] ? { ...voci[chiave] } : null;
    },
    /** Scrive SUBITO su disco. Se il disco non scrive, lancia: chi chiama decide. */
    metti(chiave, voce) {
      voci[chiave] = { ...voce, quando: ora() };
      scrivi();
    },
    togli(chiave) {
      if (!(chiave in voci)) return;
      delete voci[chiave];
      scrivi();
    },
    tutte() {
      return Object.entries(voci).map(([chiave, voce]) => ({ chiave, ...voce }));
    },
    /**
     * Toglie le voci più vecchie di `etaMassimaMs` che iniziano con `prefisso`
     * (le comande: il server le scarta dopo 3 ore). Gli esiti fiscali e il
     * fermo di sicurezza non scadono MAI: restano finché il server non li prende.
     */
    pulisci(etaMassimaMs, prefisso) {
      if (typeof prefisso !== "string" || !prefisso) throw new Error("pulisci: serve il prefisso delle voci da togliere");
      const limite = ora() - etaMassimaMs;
      let tolte = 0;
      for (const [chiave, voce] of Object.entries(voci)) {
        if (!chiave.startsWith(prefisso)) continue;
        if (!voce || typeof voce.quando !== "number" || voce.quando < limite) {
          delete voci[chiave];
          tolte++;
        }
      }
      if (tolte > 0) scrivi();
      return tolte;
    },
  };
}

module.exports = { creaGiornale };

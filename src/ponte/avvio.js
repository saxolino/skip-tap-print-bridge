/**
 * avvio — accende i cicli del ponte quando parte il programma:
 *   - un ciclo delle comande per ogni stampante con l'indirizzo Skip Tap;
 *   - il ciclo degli scontrini fiscali, se acceso (vedi fiscale/ciclo.js).
 *
 * Le impostazioni con i codici stanno in `locale.json` (fuori da git), il
 * giornale in `dati/giornale.json`. Un errore qui non ferma la stampa dal
 * browser (POST /print), che resta com'era.
 */

const path = require("path");
const { creaGiornale } = require("./giornale");
const { creaClienteSkipTap } = require("./skiptap");
const { giraCiclo, dormi } = require("./tempo");
const { leggiLocale, salvaLocale, percorsoLocale, indirizzoNascosto, nuovoCodiceAbbinamento } = require("./locale");
const { creaCicloComande } = require("../comande/ciclo");

const VITA_GIORNALE_MS = 4 * 60 * 60 * 1000; // il server scarta le comande ferme da 3 ore

/**
 * @param {{ config: { printers: object[] }, cartella: string, stampa: Function, raggiungibile: Function,
 *           log?: Console, estensioni?: Array<(ponte: object) => ({ ferma: () => Promise<void>, stato: () => object } | null)> }} o
 */
function avviaPonte({ config, cartella, stampa, raggiungibile, log = console, estensioni = [] }) {
  const percorso = percorsoLocale(cartella);
  const giornale = creaGiornale(path.join(cartella, "dati", "giornale.json"), { log });
  giornale.pulisci(VITA_GIORNALE_MS);
  const server = creaClienteSkipTap();
  let accesi = [];
  let locale = leggiLocale(percorso, { log });

  // Codice del ponte: la dashboard lo chiede per collegare o scollegare una stampante.
  if (!locale.codiceAbbinamento) {
    locale.codiceAbbinamento = nuovoCodiceAbbinamento();
    try {
      salvaLocale(percorso, locale);
    } catch (err) {
      log.error(`[Ponte] codice del ponte non salvato: ${err.message}`);
    }
  }
  log.log(`[Ponte] codice del ponte: ${locale.codiceAbbinamento} (serve alla dashboard Skip Tap per collegare le stampanti)`);

  function accendi() {
    locale = leggiLocale(percorso, { log });
    for (const c of locale.comande) {
      const stampante = config.printers.find((p) => p.name === c.stampante);
      if (!stampante) {
        log.warn(`[Ponte] «${c.stampante}» ha l'indirizzo Skip Tap ma non è tra le stampanti di questo PC`);
        continue;
      }
      const ciclo = creaCicloComande({ indirizzo: c.indirizzo, stampante, server, stampa, raggiungibile, giornale, dormi, log });
      const giro = giraCiclo(ciclo.passo, { log, nome: `Comande ${stampante.name}` });
      accesi.push({ tipo: "comande", stato: ciclo.stato, ferma: giro.ferma });
      log.log(`[Ponte] comande di «${stampante.name}» dalla coda Skip Tap (${indirizzoNascosto(c.indirizzo)})`);
    }
    const ponte = { config, cartella, locale, giornale, server, log, salvaLocale: (l) => salvaLocale(percorso, l) };
    for (const estendi of estensioni) {
      try {
        const acceso = estendi(ponte);
        if (acceso) accesi.push(acceso);
      } catch (err) {
        log.error(`[Ponte] ${err.message}`);
      }
    }
  }

  async function spegni() {
    const vecchi = accesi;
    accesi = [];
    await Promise.all(vecchi.map((a) => a.ferma()));
  }

  accendi();

  return {
    stato: () => accesi.map((a) => ({ tipo: a.tipo, ...a.stato() })),
    /** Rilegge locale.json e riaccende tutto (dopo un collegamento nuovo). */
    async ricarica() {
      await spegni();
      accendi();
    },
    leggiLocale: () => leggiLocale(percorso, { log }),
    codice: () => leggiLocale(percorso, { log }).codiceAbbinamento || locale.codiceAbbinamento,
    salvaLocale: (l) => salvaLocale(percorso, l),
    ferma: spegni,
  };
}

module.exports = { avviaPonte };

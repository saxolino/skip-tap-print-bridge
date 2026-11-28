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
const { leggiLocale, salvaLocale, percorsoLocale, indirizzoNascosto, nuovoCodiceAbbinamento, indirizzoCassaPonte } = require("./locale");
const { creaCicloComande } = require("../comande/ciclo");
const { creaCicloFiscale } = require("../fiscale/ciclo");
const { creaDriverFiscale, profiloFiscale } = require("../fiscale/driver");

const VITA_GIORNALE_MS = 4 * 60 * 60 * 1000; // il server scarta le comande ferme da 3 ore

/**
 * @param {{ config: { printers: object[] }, cartella: string, stampa: Function, raggiungibile: Function,
 *           log?: Console, estensioni?: Array<(ponte: object) => ({ ferma: () => Promise<void>, stato: () => object } | null)> }} o
 */
function avviaPonte({ config, cartella, stampa, raggiungibile, statoCarta = null, server: serverDato = null, log = console, estensioni = [], versione = "2.1.0" }) {
  const percorso = percorsoLocale(cartella);
  const giornale = creaGiornale(path.join(cartella, "dati", "giornale.json"), { log });
  giornale.pulisci(VITA_GIORNALE_MS, "comanda:"); // solo le comande: gli esiti fiscali non scadono
  const server = serverDato || creaClienteSkipTap();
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
    const accendiComande = (indirizzo, stampante, da) => {
      const ciclo = creaCicloComande({ indirizzo, stampante, server, stampa, raggiungibile, statoCarta, giornale, dormi, log });
      const giro = giraCiclo(ciclo.passo, { log, nome: `Comande ${stampante.name}` });
      accesi.push({ tipo: "comande", da, stato: ciclo.stato, ferma: giro.ferma });
      log.log(`[Ponte] comande di «${stampante.name}» dalla coda Skip Tap (${indirizzoNascosto(indirizzo)})`);
    };
    // Collegate a mano col codice di una stampante.
    for (const c of locale.comande) {
      const stampante = config.printers.find((p) => p.name === c.stampante);
      if (!stampante) {
        log.warn(`[Ponte] «${c.stampante}» ha l'indirizzo Skip Tap ma non è tra le stampanti di questo PC`);
        continue;
      }
      accendiComande(c.indirizzo, stampante, "a_mano");
    }
    // Venute dal locale: quelle che l'admin ha chiamato per nome (ponte/sincro.js).
    const giaAccese = new Set(locale.comande.map((c) => c.indirizzo));
    for (const s of locale.ponte ? locale.stampantiDalPonte : []) {
      if (giaAccese.has(s.indirizzo)) continue;
      accendiComande(s.indirizzo, {
        name: s.nome,
        interface: `tcp://${s.ip}:${s.porta}`,
        brand: s.marca,
        type: s.marca,
        width: s.carta,
        codepage: "pc858",
        openCashDrawer: false,
      }, "dal_locale");
    }
    // Scontrini fiscali: un ciclo solo, anche a fiscale spenta (dice al server che il ponte è vivo).
    const cassaPonte = indirizzoCassaPonte(locale);
    if (cassaPonte) {
      const f = locale.fiscale;
      const driver = f.indirizzo ? creaDriverFiscale(f, log) : null;
      if (f.attivo && !driver) log.warn("[Ponte] fiscale accesa ma stampante fiscale non trovata: gli scontrini aspettano in coda");
      if (f.attivo && driver && !driver.verificato) {
        log.warn(`[Ponte] stampante fiscale «${driver.nome}»: comandi NON ancora verificati su una stampante vera (vedi README)`);
      }
      const ciclo = creaCicloFiscale({ indirizzo: cassaPonte, driver, attivo: f.attivo, profilo: profiloFiscale(f), server, giornale, versione, dormi, log });
      const giro = giraCiclo(ciclo.passo, { log, nome: "Fiscale" });
      accesi.push({ tipo: "fiscale", stato: ciclo.stato, ferma: giro.ferma });
      log.log(`[Ponte] scontrini fiscali: ${f.attivo ? (driver ? `stampante ${f.indirizzo}` : "stampante da trovare") : "spenti (locale.json → fiscale.attivo)"}`);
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
    stato: () => accesi.map((a) => ({ tipo: a.tipo, ...(a.da ? { da: a.da } : {}), ...a.stato() })),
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

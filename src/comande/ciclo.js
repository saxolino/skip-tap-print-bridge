/**
 * ciclo delle comande — il ponte chiede alla coda del server le comande di
 * UNA stampante, le stampa e conferma. Una istanza per stampante collegata.
 *
 *   controllo ──PRONTA──▶ chiedo ──COMANDA──▶ stampo ──FINITA──▶ confermo ──CONFERMATA──▶ chiedo
 *     │  │                  │ NIENTE / SERVER_GIU ─▶ riposo        │ CONFERMATA_ERRORE ─▶ riposo
 *     │  └─SPENTA─▶ riposo  │ GIA_STAMPATA ─▶ confermo             │ NON_TROVATA ─▶ chiedo
 *     │                     └ NON_AUTORIZZATO ─▶ fermo             │ SERVER_GIU ─▶ riposo
 *     └─DA_CONFERMARE─▶ confermo                                   └ NON_AUTORIZZATO ─▶ fermo
 *   riposo / fermo ──SVEGLIA──▶ controllo
 *
 * Regole:
 * - Prima di chiedere si guarda se la stampante risponde: ogni richiesta al
 *   server consuma un tentativo della comanda (al terzo fallito è «fallita»),
 *   quindi a stampante spenta non si chiede niente.
 * - Se la stampa non riesce si riprova qui un paio di volte, dentro i 90
 *   secondi che il server aspetta prima di riconsegnarla.
 * - L'esito va sul giornale (disco) PRIMA della conferma al server: una
 *   comanda stampata e riconsegnata perché la conferma si è persa si conferma
 *   senza ristamparla. Niente si perde: senza conferma il server la riconsegna.
 */

const { creaMacchina } = require("../ponte/macchina");
const { attesaCrescente } = require("../ponte/tempo");
const { indirizzoNascosto } = require("../ponte/locale");
const { blocchiDaDoc, colonneDelDoc } = require("./blocchi");

const macchinaComande = creaMacchina("comande", "controllo", {
  controllo: { DA_CONFERMARE: "confermo", PRONTA: "chiedo", SPENTA: "riposo" },
  chiedo: { NIENTE: "riposo", COMANDA: "stampo", GIA_STAMPATA: "confermo", NON_AUTORIZZATO: "fermo", SERVER_GIU: "riposo" },
  stampo: { FINITA: "confermo" },
  confermo: {
    CONFERMATA: "chiedo",
    CONFERMATA_ERRORE: "riposo",
    NON_TROVATA: "chiedo",
    SERVER_GIU: "riposo",
    NON_AUTORIZZATO: "fermo",
  },
  riposo: { SVEGLIA: "controllo" },
  fermo: { SVEGLIA: "controllo" },
});

const PREFISSO = "comanda:";

const TEMPI = Object.freeze({
  intervallo: 3000, // coda vuota: si richiede dopo 3 s
  dopoErrore: 2000, // primo errore di fila; poi 4, 8, 16… fino al massimo
  massimo: 60000,
  fermo: 60000, // indirizzo non valido: si riprova ogni minuto
  riprovaStampa: [4000, 10000], // pause tra i tentativi di stampa qui (totale ben sotto i 90 s del server)
  provaValida: 30000, // una stampante che ha risposto non si ridomanda per 30 s
});

/**
 * @param {object} o
 * @param {string} o.indirizzo          indirizzo Skip Tap della stampante (print-cloud/<codice>)
 * @param {object} o.stampante          config della stampante (config.json)
 * @param {ReturnType<import('../ponte/skiptap').creaClienteSkipTap>} o.server
 * @param {(blocchi: any[], cfg: object) => Promise<{success: boolean, error?: string}>} o.stampa
 * @param {(cfg: object) => Promise<boolean>} o.raggiungibile
 * @param {ReturnType<import('../ponte/giornale').creaGiornale>} o.giornale
 * @param {(ms: number) => Promise<void>} o.dormi
 */
function creaCicloComande({ indirizzo, stampante, server, stampa, raggiungibile, giornale, dormi, ora = Date.now, log = console, tempi = {} }) {
  const T = { ...TEMPI, ...tempi };
  const nome = stampante.name;
  const dove = indirizzoNascosto(indirizzo);
  let stato = macchinaComande.iniziale;
  let errori = 0;
  let inMano = null;
  /** Se il disco non scrive, la conferma da mandare resta almeno qui. */
  const inMemoria = new Map();
  let ultima = null;
  /** Ultima volta che la stampante ha risposto: per 30 s non la si ridomanda (la usa anche RistorAndro). */
  let rispostaAlle = -Infinity;

  const evento = (e) => {
    stato = macchinaComande.passa(stato, e).stato;
  };
  const attesa = () => attesaCrescente(errori - 1, T.dopoErrore, T.massimo);

  function daConfermare() {
    for (const [chiave, voce] of inMemoria) return { chiave, ...voce };
    return giornale.tutte().find((v) => v.chiave.startsWith(PREFISSO) && v.indirizzo === indirizzo) || null;
  }

  function annota(jobId, voce) {
    const chiave = PREFISSO + jobId;
    try {
      giornale.metti(chiave, voce);
    } catch (err) {
      log.error(`[Comande ${nome}] giornale non scritto (${err.message}): tengo la conferma in memoria`);
      inMemoria.set(chiave, voce);
    }
  }

  function dimentica(chiave) {
    inMemoria.delete(chiave);
    try {
      giornale.togli(chiave);
    } catch (err) {
      log.error(`[Comande ${nome}] giornale non scritto (${err.message})`);
    }
  }

  async function passo() {
    switch (stato) {
      case "controllo": {
        if (daConfermare()) {
          evento("DA_CONFERMARE");
          return 0;
        }
        if (ora() - rispostaAlle < T.provaValida || (await raggiungibile(stampante))) {
          if (ora() - rispostaAlle >= T.provaValida) rispostaAlle = ora();
          evento("PRONTA");
          return 0;
        }
        rispostaAlle = -Infinity;
        errori++;
        if (errori === 1 || errori % 10 === 0) log.warn(`[Comande ${nome}] stampante non raggiungibile: non chiedo comande finché non risponde`);
        evento("SPENTA");
        return attesa();
      }

      case "chiedo": {
        const r = await server.chiediComanda(indirizzo);
        if (r.tipo === "non_autorizzato") {
          log.error(`[Comande ${nome}] il server non riconosce l'indirizzo ${dove}: ricollegare la stampante dall'admin (Stampanti → Collega)`);
          evento("NON_AUTORIZZATO");
          return T.fermo;
        }
        const job = r.tipo === "ok" && r.dati ? r.dati.job : undefined;
        if (r.tipo !== "ok" || (job && typeof job.id !== "string")) {
          errori++;
          log.warn(`[Comande ${nome}] server: ${r.motivo || r.tipo}`);
          evento("SERVER_GIU");
          return attesa();
        }
        errori = 0;
        if (!job) {
          evento("NIENTE");
          return T.intervallo;
        }
        const gia = giornale.prendi(PREFISSO + job.id) || inMemoria.get(PREFISSO + job.id);
        if (gia && gia.ok) {
          // Riconsegnata perché la conferma di prima non è arrivata: non si ristampa.
          log.log(`[Comande ${nome}] comanda ${job.id.slice(0, 8)} già stampata: la confermo e basta`);
          evento("GIA_STAMPATA");
          return 0;
        }
        inMano = job;
        evento("COMANDA");
        return 0;
      }

      case "stampo": {
        const job = inMano;
        inMano = null;
        const blocchi = blocchiDaDoc(job.doc);
        const colonne = colonneDelDoc(job.doc);
        const attese = stampante.width === 58 ? 32 : 48;
        if (colonne && colonne !== attese) {
          log.warn(`[Comande ${nome}] la comanda è a ${colonne} colonne ma la carta qui è ${stampante.width} mm: controllare la larghezza nell'admin`);
        }
        let esito;
        if (blocchi.length === 0) {
          esito = { success: false, error: "Comanda vuota: niente da stampare" };
        } else {
          esito = await stampa(blocchi, stampante);
          for (const pausa of T.riprovaStampa) {
            if (esito.success) break;
            await dormi(pausa);
            esito = await stampa(blocchi, stampante);
          }
        }
        if (!esito.success) rispostaAlle = -Infinity;
        annota(job.id, { indirizzo, ok: esito.success === true, errore: esito.success ? null : String(esito.error || "Errore della stampante") });
        ultima = { id: job.id, ok: esito.success === true, errore: esito.success ? null : esito.error || null };
        if (!esito.success) log.warn(`[Comande ${nome}] comanda ${job.id.slice(0, 8)} non stampata: ${esito.error}`);
        evento("FINITA");
        return 0;
      }

      case "confermo": {
        const voce = daConfermare();
        if (!voce) {
          evento("CONFERMATA");
          return 0;
        }
        const jobId = voce.chiave.slice(PREFISSO.length);
        const r = await server.confermaComanda(indirizzo, jobId, voce.ok, voce.errore);
        if (r.tipo === "ok") {
          dimentica(voce.chiave);
          errori = voce.ok ? 0 : errori + 1;
          evento(voce.ok ? "CONFERMATA" : "CONFERMATA_ERRORE");
          // Dopo un errore di stampa una pausa: richiederla subito brucerebbe i tentativi.
          return voce.ok ? 0 : attesa();
        }
        if (r.tipo === "non_trovato" || r.tipo === "rifiutato") {
          // Il server non la aspetta più (scaduta o già chiusa): non c'è altro da fare.
          log.warn(`[Comande ${nome}] conferma di ${jobId.slice(0, 8)} non più attesa dal server (${r.tipo})`);
          dimentica(voce.chiave);
          evento("NON_TROVATA");
          return 0;
        }
        if (r.tipo === "non_autorizzato") {
          log.error(`[Comande ${nome}] il server non riconosce l'indirizzo ${dove}`);
          evento("NON_AUTORIZZATO");
          return T.fermo;
        }
        errori++;
        evento("SERVER_GIU");
        return attesa();
      }

      case "riposo":
      case "fermo":
      default:
        evento("SVEGLIA");
        return 0;
    }
  }

  return {
    passo,
    stato: () => ({ stampante: nome, indirizzo: dove, stato, errori, ultima }),
  };
}

module.exports = { creaCicloComande, macchinaComande, TEMPI };

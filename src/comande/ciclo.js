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
 * - Carta e coperchio (statoCarta.js, DLE EOT): prima e dopo la stampa, se la
 *   stampante lo sa dire. Carta finita o coperchio aperto = comanda di nuovo
 *   in coda col motivo, e niente richieste finché non è a posto; finita
 *   durante la stampa = la comanda si rifà (meglio due mezze che nessuna).
 *   Chi non risponde alla domanda di stato si stampa come sempre.
 * - L'esito va sul giornale (disco) PRIMA della conferma al server: una
 *   comanda stampata e riconsegnata perché la conferma si è persa si conferma
 *   senza ristamparla. Niente si perde: senza conferma il server la riconsegna.
 */

const { creaMacchina } = require("../ponte/macchina");
const { attesaCrescente } = require("../ponte/tempo");
const { indirizzoNascosto } = require("../ponte/locale");
const { blocchiDaDoc, colonneDelDoc } = require("./blocchi");
const { problemaDi } = require("./statoCarta");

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
function creaCicloComande({ indirizzo, stampante, server, stampa, raggiungibile, statoCarta = null, giornale, dormi, ora = Date.now, log = console, tempi = {} }) {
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
  /** La stampante non risponde alla domanda di stato (DLE EOT): non la si fa più. */
  let senzaStato = statoCarta === null;
  /** Carta finita / coperchio aperto visto per ultimo: finché resta, niente comande chieste. */
  let problemaCarta = null;
  let quasiFinitaDetto = false;

  /** Carta e coperchio: il motivo per non stampare, o null (anche quando la stampante non lo dice). */
  async function controllaCarta() {
    if (senzaStato) return null;
    const r = await statoCarta(stampante);
    if (!r.risposta) {
      if (r.collegato || r.nonInRete) {
        senzaStato = true;
        log.log(`[Comande ${nome}] la stampante non dice lo stato della carta: si stampa come sempre`);
      }
      return null;
    }
    if (r.stato.quasiFinita && !quasiFinitaDetto) log.warn(`[Comande ${nome}] carta quasi finita`);
    quasiFinitaDetto = r.stato.quasiFinita;
    return problemaDi(r.stato);
  }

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
          if (problemaCarta) {
            // Carta finita o coperchio aperto l'ultima volta: si chiede di nuovo comande
            // solo quando è a posto (ogni richiesta consuma un tentativo sul server).
            const ancora = await controllaCarta();
            if (ancora) {
              errori++;
              if (errori === 1 || errori % 10 === 0) log.warn(`[Comande ${nome}] ${ancora}: aspetto prima di chiedere comande`);
              evento("SPENTA");
              return attesa();
            }
            log.log(`[Comande ${nome}] ${problemaCarta}: risolto`);
            problemaCarta = null;
            errori = 0;
          }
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
        const primaDi = await controllaCarta();
        if (blocchi.length === 0) {
          esito = { success: false, error: "Comanda vuota: niente da stampare" };
        } else if (primaDi) {
          // La stampante dice che non può: la comanda torna in coda col motivo (l'admin lo vede).
          esito = { success: false, error: primaDi };
          problemaCarta = primaDi;
        } else {
          esito = await stampa(blocchi, stampante);
          for (const pausa of T.riprovaStampa) {
            if (esito.success) break;
            const pb = await controllaCarta();
            if (pb) {
              esito = { success: false, error: pb };
              problemaCarta = pb;
              break;
            }
            await dormi(pausa);
            esito = await stampa(blocchi, stampante);
          }
          if (esito.success) {
            // Finita durante la stampa: la comanda può essere uscita a metà, si rifà.
            const dopo = await controllaCarta();
            if (dopo) {
              esito = { success: false, error: `${dopo} durante la stampa: la comanda può essere incompleta` };
              problemaCarta = dopo;
            }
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
    stato: () => ({ stampante: nome, indirizzo: dove, stato, errori, ultima, carta: senzaStato ? "non si sa" : problemaCarta || "a posto" }),
  };
}

module.exports = { creaCicloComande, macchinaComande, TEMPI };

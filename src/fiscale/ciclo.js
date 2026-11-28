/**
 * ciclo fiscale — il ponte prende dal server gli scontrini del registro della
 * cassa e i comandi (annullo, chiusura, cassetto, preconto), li fa sulla
 * stampante fiscale e dice com'è andata (edge cassa-ponte).
 *
 *   chiedo ─SCONTRINO─▶ controllo ─VALIDO─▶ leggo ─LETTO─▶ segno ─SEGNATO─▶ stampo
 *                                                           (segno ─DA_VERIFICARE─▶ riferisco: niente stampa)
 *     │                   └NON_VALIDO─┐      │ GIA_USCITO / NON_SO / FERMA ─┐   │ USCITO / NON_PARTITO ─┐
 *     │                               │      │                    LASCIATO ─▶ chiedo │ DUBBIO / RIFIUTATO ─▶ verifico ─DECISO─┐
 *     ├─COMANDO─▶ eseguo ─FINITO──────┤      │                                       │                                       │
 *     ├─DA_RIFERIRE───────────────────┴──────┴──────────────▶ riferisco ◀────────────┴───────────────────────────────────────┘
 *     │                                                         └─RIFERITO─▶ chiedo · SERVER_GIU─▶ riposo · NON_AUTORIZZATO─▶ fermo
 *     ├─NIENTE / SERVER_GIU─▶ riposo ─SVEGLIA─▶ chiedo
 *     └─SICUREZZA─▶ sicurezza (resta lì: serve una persona)
 *
 * Regole dei soldi (uno scontrino si stampa UNA volta):
 * 1. Prima di stampare si legge l'ultimo documento della stampante («prima»)
 *    e lo si scrive sul server («segno»). Senza quella risposta non parte niente.
 * 2. Se la risposta della stampante si perde, non si ristampa: si rilegge
 *    l'ultimo documento e si decide con verifica.js (uscito, non uscito, o
 *    incerto → decide una persona guardando la carta).
 * 3. Uno scontrino ripreso col segno «incerto» (ponte riavviato, presa
 *    scaduta) si verifica PRIMA di qualunque invio.
 * 4. L'esito va sul giornale (disco) prima di mandarlo al server, e finché
 *    il server non lo ha preso non si prende altro lavoro.
 * 5. Senza poter leggere l'ultimo documento il ponte NON stampa: lo scontrino
 *    resta in coda con il motivo.
 * 6. Se dopo uno scontrino la stampante dice un totale diverso da quello del
 *    registro (profilo degli importi sbagliato?), lo scontrino è registrato
 *    com'è e il ponte si FERMA (fermo di sicurezza) finché una persona non
 *    controlla: niente secondo scontrino sbagliato.
 */

const { creaMacchina } = require("../ponte/macchina");
const { attesaCrescente } = require("../ponte/tempo");
const { indirizzoNascosto } = require("../ponte/locale");
const { documentoDaLavoro, problemiDocumento } = require("./documento");
const { decidi } = require("./verifica");
const { ipPrivato } = require("../scoperta/rete");

const macchinaFiscale = creaMacchina("fiscale", "chiedo", {
  chiedo: {
    NIENTE: "riposo",
    SCONTRINO: "controllo",
    COMANDO: "eseguo",
    DA_RIFERIRE: "riferisco",
    SERVER_GIU: "riposo",
    NON_AUTORIZZATO: "fermo",
    SICUREZZA: "sicurezza",
  },
  controllo: { VALIDO: "leggo", NON_VALIDO: "riferisco" },
  leggo: { LETTO: "segno", GIA_USCITO: "riferisco", NON_SO: "riferisco", FERMA: "riferisco" },
  segno: { SEGNATO: "stampo", LASCIATO: "chiedo", SERVER_GIU: "riposo", DA_VERIFICARE: "riferisco" },
  stampo: { USCITO: "riferisco", NON_PARTITO: "riferisco", DUBBIO: "verifico", RIFIUTATO: "verifico" },
  verifico: { DECISO: "riferisco" },
  eseguo: { FINITO: "riferisco" },
  riferisco: { RIFERITO: "chiedo", SERVER_GIU: "riposo", NON_AUTORIZZATO: "fermo" },
  riposo: { SVEGLIA: "chiedo" },
  fermo: { SVEGLIA: "chiedo" },
  sicurezza: { SVEGLIA: "sicurezza" },
});

const TEMPI = Object.freeze({
  intervallo: 3000, // nessun lavoro: si richiede dopo 3 s
  spento: 15000, // fiscale spenta o modulo spento: solo «sono vivo»
  dopoErrore: 2000,
  massimo: 60000,
  fermo: 60000,
  sicurezza: 30000,
  statoOgni: 15000, // stato della stampante al massimo ogni 15 s
});

const PREFISSO = "fiscale:";
const CHIAVE_FERMO = "fiscale:fermo";

const quattro = (n) => String(n).padStart(4, "0");

/**
 * @param {object} o
 * @param {string|null} o.indirizzo      edge cassa-ponte/<codice> (null = non collegato)
 * @param {object|null} o.driver         driver fiscale (null = stampante non trovata)
 * @param {boolean} o.attivo             locale.json → fiscale.attivo
 * @param {object} o.profilo             profilo del driver (soloSkipTap, letture, pausa)
 * @param {ReturnType<import('../ponte/skiptap').creaClienteSkipTap>} o.server
 * @param {ReturnType<import('../ponte/giornale').creaGiornale>} o.giornale
 */
function creaCicloFiscale({ indirizzo, driver, attivo, profilo, server, giornale, versione = "2.1.0", dormi, ora = Date.now, log = console, tempi = {} }) {
  const T = { ...TEMPI, ...tempi };
  const dove = indirizzo ? indirizzoNascosto(indirizzo) : "(non collegato)";
  let stato = macchinaFiscale.iniziale;
  let errori = 0;
  let lavoro = null;
  let doc = null;
  let prima = null;
  let rifiuto = null;
  let fotografia = { stato: "sconosciuto", dettaglio: null, quando: 0 };
  const inMemoria = new Map();
  let ultimo = null;
  let cambioConfermato = null;

  const evento = (e) => {
    stato = macchinaFiscale.passa(stato, e).stato;
  };
  const attesa = () => attesaCrescente(errori - 1, T.dopoErrore, T.massimo);
  const acceso = () => attivo === true && driver !== null;

  function annota(voce) {
    const chiave = `${PREFISSO}${voce.tipo}:${voce.id}`;
    try {
      giornale.metti(chiave, voce);
    } catch (err) {
      log.error(`[Fiscale] giornale non scritto (${err.message}): tengo l'esito in memoria`);
      inMemoria.set(chiave, voce);
    }
    ultimo = { tipo: voce.tipo, id: voce.id, esito: voce.esito.esito, dettaglio: voce.esito.dettaglio || null };
  }

  function daRiferire() {
    for (const [chiave, voce] of inMemoria) return { chiave, ...voce };
    return giornale.tutte().find((v) => v.chiave.startsWith(PREFISSO) && v.chiave !== CHIAVE_FERMO && v.tipo) || null;
  }

  function dimentica(chiave) {
    inMemoria.delete(chiave);
    try {
      giornale.togli(chiave);
    } catch (err) {
      log.error(`[Fiscale] giornale non scritto (${err.message})`);
    }
  }

  function fermoDiSicurezza(dettaglio) {
    log.error(`[Fiscale] FERMO DI SICUREZZA: ${dettaglio}`);
    try {
      giornale.metti(CHIAVE_FERMO, { dettaglio });
    } catch {
      inMemoria.set(CHIAVE_FERMO, { dettaglio, fermo: true });
    }
  }
  const fermo = () => giornale.prendi(CHIAVE_FERMO) || (inMemoria.get(CHIAVE_FERMO) ? inMemoria.get(CHIAVE_FERMO) : null);

  /** Esito dello scontrino in mano: sul giornale, poi «riferisco». */
  function esitoScontrino(esito) {
    annota({ tipo: "scontrino", id: lavoro.id, presa: lavoro.presa, esito });
  }

  /**
   * «Prova senza stampare» dalla cassa: solo domande che non stampano niente
   * (stato, matricola, ultimo documento). Pronta = fatto, col riassunto; ogni
   * altra cosa = rifiutato col motivo, così la cassa lo dice subito.
   */
  async function provaSenzaStampare() {
    if (!driver) return { esito: "rifiutato", motivo: "non_risponde", dettaglio: "Stampante fiscale non trovata in rete (locale.json → fiscale.indirizzo)" };
    const s = await driver.stato();
    fotografia = { stato: s.stato, dettaglio: s.dettaglio || null, quando: ora(), data: s.data || null };
    if (s.stato !== "pronta") {
      const motivo = ["carta_finita", "occupata", "non_risponde"].includes(s.stato) ? s.stato : "rifiutato";
      return { esito: "rifiutato", motivo, dettaglio: `Stampante fiscale: ${s.dettaglio || s.stato}` };
    }
    const info = await driver.informazioni();
    const c = await driver.contatori();
    const matricola = info.ok && info.matricola ? ` · matricola …${String(info.matricola).slice(-4)}` : "";
    const ultimo = c.ok ? `ultimo documento ${c.z}/${c.numero}` : "ultimo documento NON leggibile: senza, il ponte non stampa";
    return {
      esito: "fatto",
      risultato: s.data ? { data: s.data } : {},
      dettaglio: `Stampante fiscale pronta${matricola} · ${ultimo}${acceso() ? "" : " · fiscale ancora spenta nel ponte"}`.slice(0, 300),
    };
  }

  async function leggiContatori() {
    let c = await driver.contatori();
    for (let i = 1; !c.ok && i < (profilo.letturePerVerifica || 3); i++) {
      await dormi(profilo.pausaVerificaMs || 2000);
      c = await driver.contatori();
    }
    return c;
  }

  async function passo() {
    switch (stato) {
      case "chiedo": {
        if (daRiferire()) {
          evento("DA_RIFERIRE");
          return 0;
        }
        const f = fermo();
        if (f) {
          evento("SICUREZZA");
          return 0;
        }
        if (!indirizzo) {
          evento("NIENTE");
          return T.spento;
        }
        if (acceso() && ora() - fotografia.quando >= T.statoOgni) {
          const s = await driver.stato();
          fotografia = { stato: s.stato, dettaglio: s.dettaglio || null, quando: ora(), data: s.data || null };
        }
        const r = await server.cassaPonte(indirizzo, "lavoro", {
          versione,
          fiscale_attivo: acceso(),
          stampante: driver ? fotografia.stato : "sconosciuto",
          dettaglio: driver ? fotografia.dettaglio : "Stampante fiscale non trovata in rete",
        });
        if (r.tipo === "non_autorizzato") {
          log.error(`[Fiscale] il server non riconosce il ponte (${dove}): ricollegare una stampante «Print Bridge» dall'admin`);
          evento("NON_AUTORIZZATO");
          return T.fermo;
        }
        if (r.tipo !== "ok" || !r.dati) {
          errori++;
          evento("SERVER_GIU");
          return attesa();
        }
        errori = 0;
        // Cambio d'indirizzo della fiscale confermato dalla cassa: il server non dà
        // lavoro e la scoperta ci sposta (scoperta/avvio.js, fra un lavoro e l'altro).
        // Dal server arriva solo un indirizzo IPv4 della rete del locale: altro si ignora
        // (la scoperta poi accetta solo il cambio che ha proposto lei).
        const c = r.dati.cambio_confermato;
        if (c && typeof c === "object" && ipPrivato(c.a) && (c.da === undefined || ipPrivato(c.da))) {
          cambioConfermato = { da: c.da, a: c.a };
        } else {
          if (c) log.warn("[Fiscale] cambio d'indirizzo dal server non valido: ignorato");
          cambioConfermato = null;
        }
        const l = r.dati.lavoro;
        // La prova senza stampare («stato») si fa anche a fiscale spenta: serve proprio prima di accenderla.
        const prova = l && l.tipo === "comando" && l.comando === "stato";
        if (!l || (!acceso() && !prova)) {
          evento("NIENTE");
          return acceso() && r.dati.cassa !== false ? T.intervallo : T.spento;
        }
        lavoro = l;
        if (l.tipo === "scontrino") {
          evento("SCONTRINO");
          return 0;
        }
        if (l.tipo === "comando") {
          evento("COMANDO");
          return 0;
        }
        log.warn(`[Fiscale] lavoro sconosciuto dal server: ${l.tipo}`);
        evento("NIENTE");
        return T.intervallo;
      }

      case "controllo": {
        doc = documentoDaLavoro(lavoro);
        const problemi = problemiDocumento(doc);
        if (problemi.length) {
          esitoScontrino({ esito: "rifiutato", motivo: "rifiutato", dettaglio: `Scontrino non stampabile: ${problemi.join("; ")}` });
          evento("NON_VALIDO");
          return 0;
        }
        evento("VALIDO");
        return 0;
      }

      case "leggo": {
        const c = await driver.contatori();
        if (!c.ok) {
          // Regola 5: senza l'ultimo documento non si stampa (né si decide).
          esitoScontrino({
            esito: "non_stampato",
            motivo: c.motivo === "carta_finita" || c.motivo === "occupata" ? c.motivo : "non_risponde",
            dettaglio: `Non riesco a leggere l'ultimo documento della stampante: lo scontrino aspetta. ${c.dettaglio || ""}`.trim(),
          });
          evento("FERMA");
          return 0;
        }
        if (lavoro.incerto) {
          // Regola 3: mandato prima e non si sa com'è finita.
          const d = decidi({ prima: lavoro.prima, dopo: c, totaleAtteso: doc.totale, soloSkipTap: profilo.soloSkipTap === true });
          if (d.esito === "stampato") {
            esitoScontrino({
              esito: "stampato",
              chiusura: quattro(d.z),
              documento: quattro(d.numero),
              data: fotografia.data || null,
              dettaglio: `Ritrovato sulla stampante dopo una risposta persa (${d.perche})`,
            });
            evento("GIA_USCITO");
            return 0;
          }
          if (d.esito === "incerto") {
            esitoScontrino({ esito: "incerto", dettaglio: d.perche, dopo: { z: c.z, numero: c.numero } });
            evento("NON_SO");
            return 0;
          }
          log.log(`[Fiscale] scontrino ${lavoro.id.slice(0, 8)}: non era uscito, lo rimando`);
        }
        prima = { z: c.z, numero: c.numero, totale: Number.isInteger(c.totale) ? c.totale : null };
        evento("LETTO");
        return 0;
      }

      case "segno": {
        const r = await server.cassaPonte(indirizzo, "invio", { id: lavoro.id, presa: lavoro.presa, prima });
        if (r.tipo === "ok" && r.dati && r.dati.risultato === "ok") {
          evento("SEGNATO");
          return 0;
        }
        if (r.tipo === "ok" && r.dati && r.dati.risultato === "da_verificare") {
          // Era già stato mandato e l'ultimo documento non è più quello di allora:
          // forse è uscito. Il server non riscrive la prova e qui NON si stampa.
          esitoScontrino({
            esito: "incerto",
            dettaglio: "L'ultimo documento della stampante è cambiato dall'invio di prima: forse lo scontrino è uscito",
            dopo: { z: prima.z, numero: prima.numero },
          });
          evento("DA_VERIFICARE");
          return 0;
        }
        if (r.tipo === "ok") {
          // presa scaduta, annullato, già stampato: non si manda niente.
          log.warn(`[Fiscale] scontrino ${lavoro.id.slice(0, 8)} lasciato: ${r.dati && r.dati.risultato}`);
          evento("LASCIATO");
          return 0;
        }
        errori++;
        log.warn(`[Fiscale] segno prima dell'invio non arrivato (${r.motivo || r.tipo}): non mando niente`);
        evento("SERVER_GIU");
        return attesa();
      }

      case "stampo": {
        const e = await driver.stampaScontrino(doc);
        rifiuto = null;
        if (e.esito === "fatto") {
          let { chiusura, documento } = e;
          const dopo = await driver.contatori();
          if (!documento && dopo.ok) documento = quattro(dopo.numero);
          if (!chiusura && dopo.ok) chiusura = quattro(dopo.z);
          if (!documento || !chiusura) {
            // Uscito, ma senza numero: lo trova la verifica.
            evento("DUBBIO");
            return 0;
          }
          let dettaglio = null;
          if (dopo.ok && Number.isInteger(dopo.totale) && dopo.totale !== doc.totale) {
            dettaglio = `ATTENZIONE: la stampante ha registrato ${dopo.totale} centesimi invece di ${doc.totale}: controllare il profilo degli importi`;
            fermoDiSicurezza(dettaglio);
          }
          esitoScontrino({ esito: "stampato", chiusura, documento, data: e.data || fotografia.data || null, dettaglio });
          evento("USCITO");
          return 0;
        }
        if (e.esito === "non_inviato") {
          // Certo: non è arrivato. Il segno resta sul server: la prossima volta si verifica prima.
          esitoScontrino({ esito: "non_stampato", motivo: e.motivo || "non_risponde", dettaglio: e.dettaglio });
          evento("NON_PARTITO");
          return 0;
        }
        if (e.esito === "rifiutato") {
          rifiuto = e;
          evento("RIFIUTATO");
          return 0;
        }
        rifiuto = null;
        log.warn(`[Fiscale] scontrino ${lavoro.id.slice(0, 8)}: ${e.dettaglio || "risposta persa"}, controllo la stampante`);
        ultimo = { tipo: "scontrino", id: lavoro.id, esito: "incerto", dettaglio: e.dettaglio || null };
        evento("DUBBIO");
        return 0;
      }

      case "verifico": {
        const c = await leggiContatori();
        const d = decidi({ prima, dopo: c, totaleAtteso: doc.totale, soloSkipTap: profilo.soloSkipTap === true });
        const dopo = c.ok ? { z: c.z, numero: c.numero } : undefined;
        if (d.esito === "stampato") {
          esitoScontrino({ esito: "stampato", chiusura: quattro(d.z), documento: quattro(d.numero), data: fotografia.data || null, dettaglio: d.perche });
        } else if (d.esito === "non_stampato" && rifiuto) {
          esitoScontrino(
            rifiuto.riprovabile
              ? { esito: "non_stampato", motivo: rifiuto.motivo, dettaglio: rifiuto.dettaglio, dopo }
              : { esito: "rifiutato", motivo: "rifiutato", dettaglio: rifiuto.dettaglio, dopo },
          );
        } else if (d.esito === "non_stampato") {
          esitoScontrino({ esito: "non_stampato", motivo: "non_risponde", dettaglio: "Nessuna risposta, ma la stampante non ha fatto documenti: si riprova", dopo });
        } else {
          esitoScontrino({ esito: "incerto", dettaglio: `${rifiuto ? rifiuto.dettaglio : "Risposta persa"}; ${d.perche}`, dopo });
        }
        rifiuto = null;
        evento("DECISO");
        return 0;
      }

      case "eseguo": {
        const dati = lavoro.dati || {};
        if (lavoro.comando === "stato") {
          annota({ tipo: "comando", id: lavoro.id, presa: lavoro.presa, esito: await provaSenzaStampare() });
          evento("FINITO");
          return 0;
        }
        let e;
        if (lavoro.comando === "cassetto") e = await driver.apriCassetto();
        else if (lavoro.comando === "preconto") e = await driver.preconto(dati.titolo, Array.isArray(dati.righe) ? dati.righe : [], Number(dati.totale_cent) || 0);
        else if (lavoro.comando === "chiusura") e = await driver.chiusura();
        else if (lavoro.comando === "annullo") e = await driver.annulla({ chiusura: dati.chiusura, documento: dati.documento, data: dati.data });
        else e = { esito: "rifiutato", riprovabile: false, motivo: "rifiutato", dettaglio: `Comando sconosciuto: ${lavoro.comando}` };
        const esito =
          e.esito === "fatto"
            ? { esito: "fatto", risultato: { chiusura: e.chiusura || undefined, documento: e.documento || undefined, data: e.data || undefined } }
            : e.esito === "non_inviato" || (e.esito === "rifiutato" && e.riprovabile)
              ? { esito: "non_fatto", motivo: e.motivo || "non_risponde", dettaglio: e.dettaglio }
              : e.esito === "rifiutato"
                ? { esito: "rifiutato", motivo: "rifiutato", dettaglio: e.dettaglio }
                : { esito: "incerto", dettaglio: e.dettaglio };
        annota({ tipo: "comando", id: lavoro.id, presa: lavoro.presa, esito });
        evento("FINITO");
        return 0;
      }

      case "riferisco": {
        const voce = daRiferire();
        if (!voce) {
          evento("RIFERITO");
          return 0;
        }
        const azione = voce.tipo === "comando" ? "comando-esito" : "esito";
        const r = await server.cassaPonte(indirizzo, azione, { id: voce.id, presa: voce.presa, esito: voce.esito });
        if (r.tipo === "ok") {
          const ris = r.dati && r.dati.risultato;
          if (ris === "conflitto") log.error(`[Fiscale] ATTENZIONE: il server aveva già un altro numero per lo scontrino ${voce.id.slice(0, 8)}`);
          if (ris === "presa_scaduta") log.warn(`[Fiscale] esito di ${voce.id.slice(0, 8)} arrivato tardi: il server non lo usa`);
          dimentica(voce.chiave);
          errori = 0;
          evento("RIFERITO");
          return 0;
        }
        if (r.tipo === "non_autorizzato") {
          evento("NON_AUTORIZZATO");
          return T.fermo;
        }
        if (r.tipo === "rifiutato" || r.tipo === "non_trovato") {
          if (voce.esito.esito === "stampato") {
            // Un fatto non si butta: resta sul giornale e il ponte non prende altro.
            errori++;
            log.error(`[Fiscale] il server rifiuta lo scontrino STAMPATO ${voce.id.slice(0, 8)} (${voce.esito.chiusura}-${voce.esito.documento}): resta sul giornale`);
            evento("SERVER_GIU");
            return T.massimo;
          }
          log.warn(`[Fiscale] esito di ${voce.id.slice(0, 8)} rifiutato dal server: lo lascio`);
          dimentica(voce.chiave);
          evento("RIFERITO");
          return 0;
        }
        errori++;
        evento("SERVER_GIU");
        return attesa();
      }

      case "sicurezza": {
        // Il ponte dice di essere fermo; niente lavoro finché una persona non controlla.
        const f = fermo();
        if (indirizzo) {
          await server.cassaPonte(indirizzo, "lavoro", {
            versione,
            fiscale_attivo: false,
            stampante: "errore",
            dettaglio: `Fermo di sicurezza del ponte: ${f ? f.dettaglio : ""}`.slice(0, 300),
          });
        }
        evento("SVEGLIA");
        return T.sicurezza;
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
    stato: () => ({
      stato,
      errori,
      indirizzo: dove,
      attivo: acceso(),
      stampante: fotografia.stato,
      ultimo,
      fermo: fermo() ? fermo().dettaglio : null,
      cambioConfermato,
    }),
  };
}

module.exports = { creaCicloFiscale, macchinaFiscale, TEMPI, CHIAVE_FERMO };

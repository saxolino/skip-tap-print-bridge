/**
 * driver Custom — stampante fiscale della famiglia Custom (ITAL Retail PR2
 * del cliente pilota) col suo Web Service XML: POST http://<ip>/xml/printer.htm.
 *
 * Implementa il contratto dei driver fiscali del ponte (../driver.js). Ogni
 * operazione torna un esito e non lancia mai:
 *   { esito: "fatto", … }                          la stampante ha detto sì
 *   { esito: "non_inviato", motivo, dettaglio }    CERTO: non è arrivata alla stampante
 *   { esito: "rifiutato", riprovabile, motivo, dettaglio, codice }
 *                                                  la stampante ha risposto no
 *   { esito: "incerto", dettaglio }                partita, risposta persa o illeggibile
 * Lo scontrino «incerto» non si ristampa mai da qui: il ciclo
 * (../ciclo.js) confronta l'ultimo documento della stampante.
 *
 * Tutti i punti da verificare stanno in ./profilo.js.
 */

const { PROFILO_CUSTOM, messaggioErrore, motivoDaCodice } = require("./profilo");
const C = require("./comandi");
const R = require("./risposta");
const { inviaXml } = require("./trasporto");

/**
 * @param {{ indirizzo: string, porta?: number, matricola?: string|null, profilo?: object,
 *           invia?: typeof inviaXml, log?: Console }} o
 */
function creaDriverCustom({ indirizzo, porta = 80, matricola = null, profilo = PROFILO_CUSTOM, invia = inviaXml, log = console }) {
  let conMatricola = profilo.accesso === "matricola";
  let matricolaNota = matricola;

  /** Una richiesta, con l'accesso del profilo. */
  async function scambia(xml, attesaMs) {
    if (!indirizzo) return { tipo: "non_inviato", dettaglio: "Indirizzo della stampante fiscale non impostato" };
    const prova = (auth) =>
      invia({ host: indirizzo, porta, percorso: profilo.percorso, corpo: xml, contentType: profilo.contentType, auth, attesaMs });
    const auth = () => (conMatricola && matricolaNota ? `${matricolaNota}:${matricolaNota}` : null);
    let t = await prova(auth());
    if (t.ricevuta && t.http === 401 && profilo.accesso === "auto" && !conMatricola && matricolaNota) {
      // 401 = non eseguito: si riprova con la matricola e la si tiene.
      conMatricola = true;
      t = await prova(auth());
    }
    if (!t.ricevuta) {
      return t.partita
        ? { tipo: "incerto", dettaglio: `Stampante fiscale: ${t.errore}` }
        : { tipo: "non_inviato", dettaglio: `Stampante fiscale non raggiungibile (${t.errore})` };
    }
    if (t.http === 401 || t.http === 403) {
      return { tipo: "rifiutato", codice: null, dettaglio: "La stampante chiede l'accesso: manca la matricola giusta" };
    }
    if (t.http >= 500) return { tipo: "incerto", dettaglio: `La stampante ha risposto HTTP ${t.http}` };
    if (t.http !== 200) {
      return { tipo: "rifiutato", codice: null, dettaglio: `La stampante ha risposto HTTP ${t.http} (servizio web acceso?)` };
    }
    const r = R.leggiRisposta(t.corpo);
    if (!r.valida) return { tipo: "incerto", dettaglio: "Risposta della stampante non leggibile" };
    if (!r.successo) return { tipo: "rifiutato", codice: r.stato, dettaglio: messaggioErrore(r.stato), risposta: r };
    return { tipo: "ok", risposta: r };
  }

  /** Esito di un'operazione dallo scambio. */
  function esitoDa(s, fatto) {
    if (s.tipo === "ok") return { esito: "fatto", ...fatto(s.risposta) };
    if (s.tipo === "non_inviato") return { esito: "non_inviato", motivo: "non_risponde", dettaglio: s.dettaglio };
    if (s.tipo === "incerto") return { esito: "incerto", dettaglio: s.dettaglio };
    const codice = s.codice;
    const riprovabile = codice !== null && profilo.codiciRiprova.includes(codice);
    return {
      esito: "rifiutato",
      riprovabile,
      codice,
      motivo: codice === null ? "rifiutato" : motivoDaCodice(codice),
      dettaglio: s.dettaglio,
    };
  }

  /** Dopo un rifiuto a metà il documento può restare aperto: si chiude (non se la stampante è solo occupata). */
  async function ripristina(codice) {
    if (codice !== null && profilo.codiciOccupata.includes(codice)) return;
    const s = await scambia(C.xmlRipristino(profilo), profilo.attese.comando);
    if (s.tipo !== "ok") log.warn(`[Fiscale] ripristino dopo il rifiuto non riuscito: ${s.dettaglio || s.tipo}`);
  }

  async function informazioni() {
    const s = await scambia(C.xmlInfo(profilo), profilo.attese.comando);
    if (s.tipo !== "ok") return { ok: false, ...esitoDa(s, () => ({})) };
    const m = R.valore(s.risposta, profilo.campi.matricola);
    if (m && /^[0-9A-Za-z]{6,20}$/.test(m)) matricolaNota = m.toUpperCase();
    const fatte = R.valore(s.risposta, profilo.campi.chiusureFatte);
    return {
      ok: true,
      matricola: matricolaNota,
      chiusureFatte: fatte !== null && /^\d+$/.test(fatte) ? Number(fatte) : null,
    };
  }

  return {
    codice: "custom-xml",
    nome: profilo.nome,
    verificato: profilo.verificato === true,
    get matricola() {
      return matricolaNota;
    },
    informazioni,

    /** Fotografia per la cassa: pronta, occupata, carta_finita, non_risponde, errore. */
    async stato() {
      const s = await scambia(C.xmlStato(), profilo.attese.comando);
      if (s.tipo === "non_inviato" || s.tipo === "incerto") return { stato: "non_risponde", dettaglio: s.dettaglio };
      if (s.tipo === "rifiutato") {
        const m = s.codice === null ? "rifiutato" : motivoDaCodice(s.codice);
        return { stato: m === "occupata" ? "occupata" : m === "carta_finita" ? "carta_finita" : "errore", dettaglio: s.dettaglio };
      }
      const p = R.problemiCarta(R.valore(s.risposta, profilo.campi.statoStampante), profilo);
      if (p.carta) return { stato: "carta_finita", dettaglio: "Carta finita" };
      if (p.coperchio) return { stato: "carta_finita", dettaglio: "Coperchio della carta aperto" };
      if (p.giornale) return { stato: "errore", dettaglio: "Giornale elettronico pieno" };
      const data = R.leggiData(R.primoValore(s.risposta, profilo.campi.data));
      return { stato: "pronta", data };
    },

    /**
     * Ultimo documento della stampante: { ok, z, numero, totale|null }.
     * z = chiusura in corso (chiusure fatte + 1). Serve a sapere, dopo una
     * risposta persa, se lo scontrino è uscito.
     */
    async contatori() {
      const info = await informazioni();
      if (!info.ok) return { ok: false, motivo: info.motivo || "non_risponde", dettaglio: info.dettaglio };
      const s = await scambia(C.xmlUltimoDocumento(profilo), profilo.attese.comando);
      if (s.tipo !== "ok") {
        const e = esitoDa(s, () => ({}));
        return { ok: false, motivo: e.motivo || "non_risponde", dettaglio: e.dettaglio };
      }
      const numero = R.valore(s.risposta, profilo.campi.ultimoNumero);
      if (numero === null || !/^\d+$/.test(numero) || info.chiusureFatte === null) {
        return { ok: false, motivo: "sconosciuto", dettaglio: "La stampante non dice qual è l'ultimo documento" };
      }
      const totale = R.leggiImporto(R.valore(s.risposta, profilo.campi.ultimoTotale));
      return { ok: true, z: info.chiusureFatte + 1, numero: Number(numero), totale };
    },

    /** Scontrino fiscale. Fatto = { chiusura, documento, data } come li scrive la stampante. */
    async stampaScontrino(doc) {
      let xml;
      try {
        xml = C.xmlScontrino(doc, profilo);
      } catch (err) {
        return { esito: "rifiutato", riprovabile: false, codice: null, motivo: "rifiutato", dettaglio: `Scontrino non valido: ${err.message}` };
      }
      const s = await scambia(xml, profilo.attese.documento);
      if (s.tipo === "rifiutato") await ripristina(s.codice);
      return esitoDa(s, (r) => ({
        chiusura: R.leggiNumero(R.primoValore(r, profilo.campi.chiusura)),
        documento: R.leggiNumero(R.primoValore(r, profilo.campi.documento)),
        data: R.leggiData(R.primoValore(r, profilo.campi.data)),
      }));
    },

    /** Annullo dello scontrino {chiusura, documento, data}: prima la verifica, poi l'annullo. */
    async annulla(rif) {
      let verifica;
      let vero;
      try {
        verifica = C.xmlAnnullo(rif, profilo, true);
        vero = C.xmlAnnullo(rif, profilo, false);
      } catch (err) {
        return { esito: "rifiutato", riprovabile: false, codice: null, motivo: "rifiutato", dettaglio: err.message };
      }
      if (profilo.annullo.verificaPrima) {
        const v = await scambia(verifica, profilo.attese.comando);
        if (v.tipo !== "ok") return esitoDa(v, () => ({}));
        const buf = String(R.valore(v.risposta, profilo.annullo.campoVerifica) || "").trim();
        if (buf.startsWith("0")) {
          return { esito: "rifiutato", riprovabile: false, codice: null, motivo: "rifiutato", dettaglio: "Scontrino da annullare non trovato sulla stampante" };
        }
        if (buf.startsWith("2")) {
          return { esito: "rifiutato", riprovabile: false, codice: null, motivo: "rifiutato", dettaglio: "La stampante non permette l'annullo (già annullato o reso?)" };
        }
      }
      const s = await scambia(vero, profilo.attese.documento);
      if (s.tipo === "rifiutato") await ripristina(s.codice);
      return esitoDa(s, (r) => ({
        chiusura: R.leggiNumero(R.primoValore(r, profilo.campi.chiusura)),
        documento: R.leggiNumero(R.primoValore(r, profilo.campi.documento)),
        data: R.leggiData(R.primoValore(r, profilo.campi.data)),
      }));
    },

    /** Chiusura giornaliera (Z). Fatto = { chiusura } se la stampante lo dice. */
    async chiusura() {
      const s = await scambia(C.xmlChiusura(profilo), profilo.attese.chiusura);
      const e = esitoDa(s, (r) => ({ chiusura: R.leggiNumero(R.primoValore(r, profilo.campi.chiusuraFatta)) }));
      if (e.esito === "fatto" && !e.chiusura) {
        const info = await informazioni();
        if (info.ok && info.chiusureFatte !== null) e.chiusura = String(info.chiusureFatte).padStart(4, "0");
      }
      return e;
    },

    async apriCassetto() {
      return esitoDa(await scambia(C.xmlCassetto(), profilo.attese.comando), () => ({}));
    },

    async preconto(titolo, righe, totale) {
      let xml;
      try {
        xml = C.xmlPreconto(titolo, righe, totale, profilo);
      } catch (err) {
        return { esito: "rifiutato", riprovabile: false, codice: null, motivo: "rifiutato", dettaglio: err.message };
      }
      const s = await scambia(xml, profilo.attese.documento);
      if (s.tipo === "rifiutato") await ripristina(s.codice);
      return esitoDa(s, () => ({}));
    },
  };
}

module.exports = { creaDriverCustom };

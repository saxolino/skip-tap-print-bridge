/**
 * profilo — TUTTI i punti da verificare della stampante fiscale Custom
 * (ITAL Retail PR2 del cliente pilota) in un posto solo.
 *
 * NIENTE di questo file è stato provato su una PR2 vera. Le scelte vengono
 * da fonti pubbliche, che non sono d'accordo tra loro (dettaglio e link in
 * skip-tap-flow docs/modules/cassa-stampanti-ricerca.md):
 *   [L] github.com/lyancoder/fiscal-printer (MIT, TypeScript)
 *   [D] github.com/DeusAcc/rt-fiscale (MIT, TypeScript)
 *   [A] github.com/Andry018/IlMondoDelRisparmio (MPL-2.0, C++; cita le pagine
 *       del manuale Custom «WEB SERVICES»): da qui solo i FATTI del protocollo,
 *       nessuna riga di codice.
 * Dove le fonti litigano si sceglie la più prudente o [A], e l'alternativa è
 * scritta accanto. Ogni voce si corregge in locale.json → fiscale.profilo,
 * senza toccare il codice (vedi unisciProfilo). La stampante finta dei test
 * (test/finta-pr2.js) legge LO STESSO profilo: i test provano che il driver
 * fa quello che dice il profilo, NON che il profilo sia giusto per la PR2.
 *
 * Prima di accendere la fiscale (locale.json → fiscale.attivo) va fatta la
 * prova sul posto del README, con un tecnico e la stampante in prova.
 */

const PROFILO_CUSTOM = Object.freeze({
  nome: "Custom Web Service XML (ITAL Retail PR2)",
  verificato: false,

  // --- Trasporto -----------------------------------------------------------
  percorso: "/xml/printer.htm", // [L][D][A] concordi
  /** [A] "text/xml; charset=utf-8"; [L][D] "text/plain". */
  contentType: "text/xml; charset=utf-8",
  /**
   * Accesso: "nessuno" [A], "matricola" = Basic matricola:matricola [L][D],
   * "auto" = prima senza; se la stampante risponde 401, con la matricola
   * (un 401 vuol dire «non eseguito», quindi riprovare è sicuro).
   */
  accesso: "auto",

  // --- Importi e righe -------------------------------------------------------
  /**
   * "centesimi" → "350" [A] (e l'esempio della ricerca) · "virgola" → "3,50" [D].
   * ATTENZIONE: righe e pagamenti usano lo stesso formato, quindi un formato
   * sbagliato può dare uno scontrino che torna ma con importi ×100. Per
   * questo dopo ogni scontrino si rilegge il totale dell'ultimo documento e,
   * se non è quello atteso, il ponte si ferma (fermo di sicurezza).
   */
  importi: "centesimi",
  /**
   * "riga_intera": niente quantità; prezzo = prezzo della riga, con sopra una
   *   riga descrittiva «2 x 3,50» ([A]: la quantità chiede idVat). È la più
   *   prudente: il totale della riga è quello del registro, sempre.
   * "intera" → quantity="2" [A con idVat] · "millesimi" → quantity="2000"
   *   (esempio della ricerca) · "virgola" → quantity="2" o "0,5" [D].
   */
  quantita: "riga_intera",
  /** Caratteri della descrizione: [A] 22, [D] 38. Si taglia, non si rifiuta. */
  descrizioneMax: 22,
  /** [A]: «stampa in ASCII, niente accenti». «è» diventa «e», «€» diventa «EUR». */
  soloAscii: true,

  /**
   * paymentType: [L] (enum) e la ricerca: 0 contanti, 2 carta/elettronico,
   * 3 buoni, 5 non riscosso. [A]: indice della tabella dei pagamenti
   * programmata sulla stampante (la PR2 ne ha 10). DA LEGGERE sulla stampante.
   */
  pagamenti: Object.freeze({ contanti: 0, elettronico: 2, buoni_pasto: 3, non_riscosso: 5 }),
  nomiPagamento: Object.freeze({
    contanti: "CONTANTI",
    elettronico: "ELETTRONICO",
    buoni_pasto: "BUONI PASTO",
    non_riscosso: "NON RISCOSSO",
  }),

  /** Sconto sul totale: [D][L] printRecSubtotalAdjustment adjustmentType="3" (sconto a importo), poi printRecSubtotal. */
  sconto: Object.freeze({ comando: "printRecSubtotalAdjustment", adjustmentType: "3", descrizione: "SCONTO", poiSubtotale: true }),
  /** Fine scontrino: [A] endFiscalReceipt · [L][D] endFiscalReceiptCut. */
  fineScontrino: "endFiscalReceipt",

  // --- Annullo, chiusura, cassetto, preconto ------------------------------------
  annullo: Object.freeze({
    /** docDate: [A][L] "ggmmaa" (6 cifre) · [D] "ggmmaaaa" (8). */
    dataFormato: "ggmmaa",
    /** [A]: prima checkOnly="1" (verifica), poi l'annullo vero. */
    verificaPrima: true,
    /** [A]: dopo beginRtDocAnnulment un endFiscalReceipt; [D][L] no. */
    chiusuraDopo: true,
    /** [A]: risposta della verifica in responseBuf: «0…» = documento non trovato, «2…» = non annullabile. */
    campoVerifica: "responseBuf",
  }),
  /** printZReport: [A] description="" · [L][D] operator="1" timeout="6000". */
  chiusuraZ: Object.freeze({ attributi: Object.freeze({ description: "" }) }),
  /** Preconto (non fiscale): nomi dei tag dalla ricerca (printerNotFiscal…); Epson usa printerNonFiscal. */
  nonFiscale: Object.freeze({
    radice: "printerNotFiscal",
    inizio: "beginNotFiscal",
    riga: "printNormal",
    fine: "endNotFiscal",
    font: "1",
    larghezza: 42,
  }),

  // --- Letture ----------------------------------------------------------------
  /** Ultimo documento (numero e totale): [A] getVatTotalsOnDemand vatgroup=0 doctype=0 → lastDocument/number, lastDocument/total. */
  ultimoDocumento: Object.freeze({ comando: "getVatTotalsOnDemand", attributi: Object.freeze({ vatgroup: "0", doctype: "0" }) }),
  /** Matricola e chiusure fatte: [A][L] getInfo. */
  info: Object.freeze({ comando: "getInfo" }),
  /** Documento rimasto aperto dopo un rifiuto: [A][L] resetPrinter. */
  ripristino: Object.freeze({ comando: "resetPrinter" }),
  campi: Object.freeze({
    /** Numero della chiusura (Z) dopo uno scontrino: [L][A] nClose · [D] zRepNumber. */
    chiusura: Object.freeze(["nClose", "zRepNumber"]),
    /** Numero del documento: [L][A] fiscalDoc · [D] fiscalReceiptNumber. */
    documento: Object.freeze(["fiscalDoc", "fiscalReceiptNumber"]),
    /** Data e ora: [L][A] dateTime (ISO) · [D] fiscalReceiptDate (g/m/aa). */
    data: Object.freeze(["dateTime", "fiscalReceiptDate"]),
    /** Numero della chiusura Z appena fatta: [L] zRepNumber. */
    chiusuraFatta: Object.freeze(["zRepNumber", "nClose"]),
    statoStampante: "printerStatus",
    matricola: "serialNumber",
    /** [A]: chiusure già fatte; i documenti di adesso sono della successiva. */
    chiusureFatte: "zSetNumber",
    ultimoNumero: "lastDocument/number",
    ultimoTotale: "lastDocument/total",
  }),
  /** printerStatus, 5 cifre [A]: posizione 0 coperchio aperto, 1 carta finita, 3 giornale elettronico pieno. */
  bitStato: Object.freeze({ coperchio: 0, carta: 1, giornale: 3 }),

  /** Codici d'errore (status) [A]: quelli per cui si riprova più tardi da soli. */
  codiciRiprova: Object.freeze([16, 21, 37, 48, 64, 75, 76]),
  /** Codici «stampante occupata»: dopo questi NON si manda resetPrinter [A]. */
  codiciOccupata: Object.freeze([21, 48, 75, 76]),

  attese: Object.freeze({ comando: 10000, documento: 60000, chiusura: 180000 }),
  /** Dopo una risposta persa: quante letture dell'ultimo documento, e la pausa tra l'una e l'altra. */
  letturePerVerifica: 3,
  pausaVerificaMs: 2000,
  /**
   * Stampante usata SOLO da Skip Tap (niente RistorAndro accanto): allora un
   * documento in più senza totale leggibile è il nostro. Falso = in quel caso
   * decide una persona guardando la carta.
   */
  soloSkipTap: false,
});

/** Messaggi in italiano per i codici d'errore noti [A] (parole nostre). */
const MESSAGGI = Object.freeze({
  3: "Valore non valido nella richiesta alla stampante",
  5: "Un documento è rimasto aperto sulla stampante",
  8: "Operazione già eseguita",
  9: "Totale dello scontrino troppo alto",
  10: "Totale del giorno troppo alto: serve la chiusura",
  11: "Importo non valido",
  16: "Carta finita",
  18: "Manca l'intestazione sulla stampante",
  21: "Stampante occupata con un altro documento",
  23: "Totale negativo",
  25: "Pagamento non completo: i pagamenti non coprono il totale",
  28: "Aliquota IVA non programmata sulla stampante (reparto)",
  30: "Giornale elettronico pieno",
  33: "Giornale elettronico assente",
  37: "Coperchio della carta aperto",
  46: "Resto non ammesso per questo pagamento",
  47: "Stampante non fiscalizzata",
  48: "Stampante occupata",
  54: "Serve la chiusura giornaliera prima di continuare",
  55: "Stampante in modo addestramento",
  57: "Data e ora non impostate sulla stampante",
  61: "Serve la chiusura giornaliera prima di continuare",
  64: "Coperchio della carta aperto",
  67: "Errore della taglierina: chiamare l'assistenza",
  70: "Serve la chiusura giornaliera prima di continuare",
  71: "Seconda chiusura non ammessa: serve almeno una vendita",
  73: "Verifica periodica scaduta: chiamare l'assistenza",
  75: "Stampante occupata",
  76: "Stampante occupata",
  82: "Stampante non attivata",
  84: "Certificato della stampante scaduto: chiamare l'assistenza",
});

function messaggioErrore(codice) {
  return MESSAGGI[codice] || `Errore ${codice} della stampante`;
}

/** Motivo per la cassa (carta_finita, occupata, …) da un codice d'errore. */
function motivoDaCodice(codice) {
  if (codice === 16 || codice === 37 || codice === 64) return "carta_finita";
  if ([21, 48, 75, 76].includes(codice)) return "occupata";
  return "rifiutato";
}

/** Profilo con le correzioni di locale.json: solo chiavi note, stessi tipi. */
function unisciProfilo(base, correzioni) {
  if (!correzioni || typeof correzioni !== "object" || Array.isArray(correzioni)) return base;
  const fuori = {};
  for (const [chiave, valore] of Object.entries(base)) {
    const nuovo = correzioni[chiave];
    if (nuovo === undefined) {
      fuori[chiave] = valore;
    } else if (valore && typeof valore === "object" && !Array.isArray(valore)) {
      fuori[chiave] = Object.freeze(unisciProfilo(valore, nuovo));
    } else if (Array.isArray(valore)) {
      fuori[chiave] = Array.isArray(nuovo) ? Object.freeze([...nuovo]) : valore;
    } else {
      fuori[chiave] = typeof nuovo === typeof valore ? nuovo : valore;
    }
  }
  return Object.freeze(fuori);
}

module.exports = { PROFILO_CUSTOM, unisciProfilo, messaggioErrore, motivoDaCodice };

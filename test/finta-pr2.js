/**
 * Stampante fiscale FINTA della famiglia Custom (Web Service XML), per i
 * test del ponte. Legge le richieste con LO STESSO profilo del driver
 * (formato degli importi, quantità, nomi dei campi): prova che il driver fa
 * quello che dice il profilo, NON che il profilo sia giusto per la PR2 vera.
 *
 * Tiene i conti come una stampante: chiusure fatte, numero dell'ultimo
 * documento, totali; rifiuta scontrini che non tornano (codice 25), carta
 * finita (16), reparto fuori misura (28). Si possono preparare guasti per i
 * prossimi scontrini:
 *   "stampa_e_tace"  stampa e chiude il collegamento senza rispondere
 *   "tace"           chiude il collegamento senza fare niente
 *   "rifiuta:21"     risponde success="false" status="21" senza fare niente
 *   "illeggibile"    stampa e risponde con un testo che non è XML
 *   "stampa_altro_e_tace"  stampa, un altro programma fa un documento, nessuna risposta
 */

const http = require("node:http");
const { leggiXml } = require("../src/fiscale/custom/xml");
const { PROFILO_CUSTOM } = require("../src/fiscale/custom/profilo");

function creaFintaPr2({
  profilo = PROFILO_CUSTOM,
  matricola = "99MEX012345",
  accesso = "nessuno",
  chiusureFatte = 11,
  numero = 33,
  data = "2026-11-28",
  /** 100 = la stampante legge i centesimi come euro (profilo degli importi sbagliato). */
  fattoreImporti = 1,
  /** true = non sa dire l'ultimo documento (comando sconosciuto). */
  senzaUltimoDocumento = false,
} = {}) {
  const st = {
    chiusureFatte,
    numero,
    ultimoTotale: 0,
    carta: true,
    coperchio: false,
    documenti: [],
    annullati: new Set(),
    richieste: [],
    guasti: [],
    cassetti: 0,
    preconti: 0,
  };

  const importo = (t) => {
    const s = String(t || "");
    if (profilo.importi === "virgola") {
      const m = s.match(/^(\d+),(\d{2})$/);
      return m ? (Number(m[1]) * 100 + Number(m[2])) * fattoreImporti : NaN;
    }
    return /^\d+$/.test(s) ? Number(s) * fattoreImporti : NaN;
  };
  const quantita = (t) => {
    if (t === undefined) return 1;
    if (profilo.quantita === "millesimi") return Number(t) / 1000;
    return Number(String(t).replace(",", "."));
  };
  const scriviImporto = (cent) => (profilo.importi === "virgola" ? `${Math.floor(cent / 100)},${String(cent % 100).padStart(2, "0")}` : String(cent).padStart(9, "0"));
  const q4 = (n) => String(n).padStart(4, "0");

  const ok = (dentro = "", radice = "response") => `<?xml version="1.0" encoding="utf-8"?>\n<${radice} success="true" status="0">${dentro}</${radice}>`;
  const no = (codice) => `<?xml version="1.0" encoding="utf-8"?>\n<response success="false" status="${codice}"><addInfo><lastCommand>0</lastCommand></addInfo></response>`;
  const addInfo = (campi) => `<addInfo>${Object.entries(campi).map(([k, v]) => `<${k}>${v}</${k}>`).join("")}</addInfo>`;
  const statoCarta = () => `${st.coperchio ? "1" : "0"}${st.carta ? "0" : "1"}000`;

  function scontrino(figli) {
    let totale = 0;
    let pagato = 0;
    for (const f of figli) {
      if (f.nome === "printRecItem") {
        const reparto = Number(f.attr.department);
        if (!(reparto >= 1 && reparto <= 99)) return no(28);
        const p = importo(f.attr.unitPrice) * quantita(f.attr.quantity);
        if (!Number.isFinite(p)) return no(11);
        totale += Math.round(p);
      } else if (f.nome === profilo.sconto.comando) {
        const a = importo(f.attr.amount);
        if (!Number.isFinite(a)) return no(11);
        totale -= a;
      } else if (f.nome === "printRecTotal") {
        const a = importo(f.attr.payment);
        if (!Number.isFinite(a) || !/^\d$/.test(String(f.attr.paymentType))) return no(3);
        pagato += a;
      }
    }
    if (!figli.some((f) => f.nome === profilo.fineScontrino)) return no(5);
    if (!st.carta) return no(16);
    if (totale <= 0) return no(23);
    if (pagato < totale) return no(25);
    st.numero++;
    st.ultimoTotale = totale;
    st.documenti.push({ z: st.chiusureFatte + 1, numero: st.numero, totale, tipo: "vendita" });
    return ok(addInfo({ lastCommand: 74, dateTime: `${data}T18:06:21`, printerStatus: statoCarta(), fpStatus: "000", receiptStep: 0, nClose: q4(st.chiusureFatte + 1), fiscalDoc: q4(st.numero) }));
  }

  function annullo(el, figli) {
    const z = Number(el.attr.docRefZ);
    const n = Number(el.attr.docRefNumber);
    const doc = st.documenti.find((d) => d.z === z && d.numero === n && d.tipo === "vendita");
    const chiave = `${z}-${n}`;
    if (el.attr.checkOnly === "1") {
      return ok(addInfo({ responseBuf: !doc ? "0" : st.annullati.has(chiave) ? "2" : "1" }));
    }
    if (!doc) return no(3);
    if (st.annullati.has(chiave)) return no(8);
    if (profilo.annullo.chiusuraDopo && !figli.some((f) => f.nome === "endFiscalReceipt")) return no(5);
    st.annullati.add(chiave);
    st.numero++;
    st.ultimoTotale = doc.totale;
    st.documenti.push({ z: st.chiusureFatte + 1, numero: st.numero, totale: doc.totale, tipo: "annullo", di: chiave });
    return ok(addInfo({ dateTime: `${data}T19:00:00`, nClose: q4(st.chiusureFatte + 1), fiscalDoc: q4(st.numero) }));
  }

  function rispondi(corpo) {
    const radice = leggiXml(corpo);
    const figli = radice.figli;
    const primo = figli[0] || { nome: "", attr: {} };
    if (radice.nome === "printerCommand") {
      switch (primo.nome) {
        case "queryPrinterStatus":
          return ok(addInfo({ printerStatus: statoCarta(), fpStatus: "000", dateTime: `${data}T18:00:00` }));
        case profilo.info.comando:
          return ok(`<serialNumber>${matricola}</serialNumber><zSetNumber>${st.chiusureFatte}</zSetNumber><fiscalized>1</fiscalized>`, "infoResp");
        case profilo.ultimoDocumento.comando:
          if (senzaUltimoDocumento) return no(3);
          return ok(`${addInfo({ lastCommand: 0 })}<lastDocument><number>${st.numero}</number><total>${scriviImporto(st.ultimoTotale)}</total></lastDocument>`);
        case profilo.ripristino.comando:
          return ok(addInfo({ lastCommand: 0 }));
        case "openDrawer":
          st.cassetti++;
          return ok(addInfo({ lastCommand: 0 }));
        default:
          return no(3);
      }
    }
    if (radice.nome === "printerFiscalReceipt") {
      if (primo.nome === "beginFiscalReceipt") return scontrino(figli);
      if (primo.nome === "beginRtDocAnnulment") return annullo(primo, figli);
      return no(3);
    }
    if (radice.nome === "printerFiscalReport" && primo.nome === "printZReport") {
      st.chiusureFatte++;
      st.numero = 0;
      st.ultimoTotale = 0;
      return ok(addInfo({ zRepNumber: q4(st.chiusureFatte), dailyAmount: "0,00" }));
    }
    if (radice.nome === profilo.nonFiscale.radice) {
      if (!st.carta) return no(16);
      st.preconti++;
      return ok(addInfo({ lastCommand: 0 }));
    }
    return no(3);
  }

  const server = http.createServer((req, res) => {
    let corpo = "";
    req.on("data", (c) => (corpo += c));
    req.on("end", () => {
      if (req.method !== "POST" || req.url !== profilo.percorso) return res.writeHead(404).end("Not Found");
      if (accesso === "matricola") {
        const atteso = `Basic ${Buffer.from(`${matricola}:${matricola}`).toString("base64")}`;
        if (req.headers.authorization !== atteso) return res.writeHead(401).end("Unauthorized");
      }
      st.richieste.push(corpo);
      // I guasti preparati valgono per gli scontrini (non per le letture di stato e contatori).
      const guasto = /<beginFiscalReceipt\b/.test(corpo) ? st.guasti.shift() : undefined;
      if (guasto === "tace") return req.socket.destroy();
      if (guasto && guasto.startsWith("rifiuta:")) return res.writeHead(200, { "Content-Type": "text/xml" }).end(no(Number(guasto.slice(8))));
      let risposta;
      try {
        risposta = rispondi(corpo);
      } catch {
        risposta = no(3);
      }
      if (guasto === "stampa_e_tace") return req.socket.destroy();
      if (guasto === "stampa_altro_e_tace") {
        // il nostro esce, poi un altro programma ne stampa uno, e la risposta si perde
        st.numero++;
        st.ultimoTotale = 990;
        st.documenti.push({ z: st.chiusureFatte + 1, numero: st.numero, totale: 990, tipo: "vendita", altro: true });
        return req.socket.destroy();
      }
      if (guasto === "illeggibile") return res.writeHead(200).end("ok grazie");
      res.writeHead(200, { "Content-Type": "text/xml; charset=utf-8" }).end(risposta);
    });
  });

  return {
    stato: st,
    /** Documento fatto da un altro programma (RistorAndro) sulla stessa stampante. */
    altroDocumento(totale) {
      st.numero++;
      st.ultimoTotale = totale;
      st.documenti.push({ z: st.chiusureFatte + 1, numero: st.numero, totale, tipo: "vendita", altro: true });
    },
    async avvia() {
      await new Promise((r) => server.listen(0, "127.0.0.1", r));
      return server.address().port;
    },
    ferma: () => new Promise((r) => server.close(r)),
  };
}

module.exports = { creaFintaPr2 };

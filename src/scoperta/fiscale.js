/**
 * scoperta delle stampanti fiscali nella rete del locale.
 *
 * Solo domande che NON stampano e non cambiano niente:
 *   - Custom / ITAL Retail: POST /xml/printer.htm con queryPrinterStatus, poi
 *     getInfo per la matricola (se risponde senza accesso). Un 401 su quel
 *     percorso = Custom con l'accesso a matricola (la si legge dopo, a mano
 *     o dalla stampante).
 *   - Epson (FPMate): POST /cgi-bin/fpmate.cgi con queryPrinterStatus nella busta SOAP.
 *   - RCH: c'è /service.cgi (solo GET, nessun comando).
 * Epson e RCH si riconoscono soltanto: il ponte non ha ancora il loro driver.
 */

const { inviaXml } = require("../fiscale/custom/trasporto");
const { xmlStato, xmlInfo } = require("../fiscale/custom/comandi");
const { leggiRisposta, valore } = require("../fiscale/custom/risposta");
const { PROFILO_CUSTOM } = require("../fiscale/custom/profilo");
const httpReale = require("http");

const SOAP_STATO_EPSON =
  '<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>' +
  "<printerCommand><queryPrinterStatus/></printerCommand></s:Body></s:Envelope>";

function getSemplice(host, porta, percorso, attesaMs, http = httpReale) {
  return new Promise((r) => {
    const req = http.request({ host, port: porta, path: percorso, method: "GET", agent: false, timeout: attesaMs }, (res) => {
      res.resume();
      r(res.statusCode);
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => r(null));
    req.end();
  });
}

/**
 * Che stampante fiscale c'è a questo indirizzo? null = nessuna riconosciuta.
 * @returns {Promise<null | { tipo: "fiscale", driver: string, disponibile: boolean, indirizzo: string, porta: number,
 *                            modello: string, accesso?: "matricola", matricola?: string }>}
 */
async function riconosciFiscale(indirizzo, { porta = 80, attesaMs = 2500, invia = inviaXml, profilo = PROFILO_CUSTOM } = {}) {
  const chiedi = (corpo, percorso, contentType = profilo.contentType) =>
    invia({ host: indirizzo, porta, percorso, corpo, contentType, attesaMs });

  // Custom
  const c = await chiedi(xmlStato(), profilo.percorso);
  if (c.ricevuta && c.http === 401) {
    return { tipo: "fiscale", driver: "custom-xml", disponibile: true, indirizzo, porta, modello: "Custom (accesso con matricola)", accesso: "matricola" };
  }
  if (c.ricevuta && c.http === 200 && leggiRisposta(c.corpo).valida) {
    const fuori = { tipo: "fiscale", driver: "custom-xml", disponibile: true, indirizzo, porta, modello: "Custom / ITAL Retail" };
    const i = await chiedi(xmlInfo(profilo), profilo.percorso);
    if (i.ricevuta && i.http === 200) {
      const m = valore(leggiRisposta(i.corpo), profilo.campi.matricola);
      if (m && /^[0-9A-Za-z]{6,20}$/.test(m)) fuori.matricola = m.toUpperCase();
    }
    return fuori;
  }
  if (!c.ricevuta && !c.partita) return null; // niente in ascolto

  // Epson FPMate (solo riconosciuta)
  const e = await chiedi(SOAP_STATO_EPSON, "/cgi-bin/fpmate.cgi", "text/xml; charset=utf-8");
  if (e.ricevuta && e.http === 200 && /<response\b[^>]*\bsuccess=/i.test(e.corpo)) {
    return { tipo: "fiscale", driver: "epson-fpmate", disponibile: false, indirizzo, porta, modello: "Epson (FPMate)" };
  }
  // RCH (solo riconosciuta, nessun comando)
  const r = await getSemplice(indirizzo, porta, "/service.cgi", attesaMs);
  if (r !== null && r !== 404) {
    return { tipo: "fiscale", driver: "rch", disponibile: false, indirizzo, porta, modello: "RCH (servizio web)" };
  }
  return null;
}

module.exports = { riconosciFiscale };

/**
 * scoperta delle stampanti fiscali nella rete del locale.
 *
 * Solo domande che NON stampano e non cambiano niente:
 *   - Custom / ITAL Retail: POST /xml/printer.htm con queryPrinterStatus, poi
 *     getInfo per la matricola. Se chiede l'accesso (401) si riprova con la
 *     matricola nota. È CERTA solo con una risposta Custom vera
 *     (<… success="…">).
 *   - Epson (FPMate): POST /cgi-bin/fpmate.cgi con queryPrinterStatus nella
 *     busta SOAP; certa con una risposta <response success=…>.
 *   - RCH: c'è /service.cgi (solo GET, nessun comando): solo un'ipotesi.
 * `certo: false` = ipotesi (una pagina con la password, una telecamera…):
 * finisce nel rapporto ma NON toglie la stampante dalle comande e NON viene
 * mai scelta come fiscale. Epson e RCH: il ponte non ha ancora il driver.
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
 * Che stampante fiscale c'è a questo indirizzo? null = nessuna.
 * @returns {Promise<null | { tipo: "fiscale", driver: string, disponibile: boolean, certo: boolean,
 *                            indirizzo: string, porta: number, modello: string, accesso?: "matricola", matricola?: string }>}
 */
async function riconosciFiscale(indirizzo, { porta = 80, attesaMs = 2500, matricola = null, invia = inviaXml, profilo = PROFILO_CUSTOM } = {}) {
  const chiedi = (corpo, percorso, contentType = profilo.contentType, auth = null) =>
    invia({ host: indirizzo, porta, percorso, corpo, contentType, auth, attesaMs });
  const custom = (r) => r.ricevuta && r.http === 200 && leggiRisposta(r.corpo).valida;

  // Custom
  let auth = null;
  let c = await chiedi(xmlStato(), profilo.percorso);
  if (c.ricevuta && c.http === 401 && matricola) {
    auth = `${matricola}:${matricola}`;
    c = await chiedi(xmlStato(), profilo.percorso, profilo.contentType, auth);
  }
  if (custom(c)) {
    const fuori = { tipo: "fiscale", driver: "custom-xml", disponibile: true, certo: true, indirizzo, porta, modello: "Custom / ITAL Retail", ...(auth ? { accesso: "matricola" } : {}) };
    const i = await chiedi(xmlInfo(profilo), profilo.percorso, profilo.contentType, auth);
    if (custom(i)) {
      const m = valore(leggiRisposta(i.corpo), profilo.campi.matricola);
      if (m && /^[0-9A-Za-z]{6,20}$/.test(m)) fuori.matricola = m.toUpperCase();
    }
    return fuori;
  }
  if (!c.ricevuta && !c.partita) return null; // niente in ascolto
  const chiedeAccesso = c.ricevuta && c.http === 401;

  // Epson FPMate (certa solo con la sua risposta; il ponte non ha il driver)
  const e = await chiedi(SOAP_STATO_EPSON, "/cgi-bin/fpmate.cgi", "text/xml; charset=utf-8");
  if (e.ricevuta && e.http === 200 && /<response\b[^>]*\bsuccess=/i.test(e.corpo)) {
    return { tipo: "fiscale", driver: "epson-fpmate", disponibile: false, certo: true, indirizzo, porta, modello: "Epson (FPMate)" };
  }
  // Solo ipotesi: mai usate per scegliere o per escludere.
  if (chiedeAccesso) {
    return { tipo: "fiscale", driver: "custom-xml", disponibile: true, certo: false, indirizzo, porta, modello: "forse Custom (chiede la matricola)", accesso: "matricola" };
  }
  const r = await getSemplice(indirizzo, porta, "/service.cgi", attesaMs);
  if (r === 200) {
    return { tipo: "fiscale", driver: "rch", disponibile: false, certo: false, indirizzo, porta, modello: "forse RCH (servizio web)" };
  }
  return null;
}

module.exports = { riconosciFiscale };

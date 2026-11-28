/**
 * trasporto — POST dell'XML alla stampante, sapendo se è PARTITO.
 *
 * Per i soldi conta una cosa sola: se la richiesta non è mai arrivata alla
 * stampante (collegamento rifiutato, indirizzo che non risponde) è CERTO che
 * non ha stampato; se il collegamento c'era e la risposta non è arrivata,
 * NON si sa. Per questo si usa http di Node con un collegamento nuovo per
 * ogni richiesta (niente keep-alive) e si guarda se si è collegato.
 *
 * Esiti:
 *   { ricevuta: true, http, corpo }
 *   { ricevuta: false, partita: false, errore }   certo: non è arrivata
 *   { ricevuta: false, partita: true, errore }    forse eseguita
 */

const httpReale = require("http");

/**
 * @param {{ host: string, porta: number, percorso: string, corpo: string, contentType: string,
 *           auth?: string|null, attesaMs: number, http?: typeof import('http') }} o
 */
function inviaXml({ host, porta, percorso, corpo, contentType, auth = null, attesaMs, http = httpReale }) {
  return new Promise((risolvi) => {
    let collegato = false;
    let finito = false;
    const fine = (esito) => {
      if (finito) return;
      finito = true;
      clearTimeout(timer);
      risolvi(esito);
    };
    const dati = Buffer.from(corpo, "utf-8");
    const headers = { "Content-Type": contentType, "Content-Length": dati.length, Connection: "close" };
    if (auth) headers.Authorization = `Basic ${Buffer.from(auth, "utf-8").toString("base64")}`;

    const req = http.request({ host, port: porta, path: percorso, method: "POST", headers, agent: false });
    const timer = setTimeout(() => {
      req.destroy();
      fine({ ricevuta: false, partita: collegato, errore: `nessuna risposta entro ${Math.round(attesaMs / 1000)} s` });
    }, attesaMs);

    req.on("socket", (s) => {
      if (!s.connecting) collegato = true;
      s.once("connect", () => {
        collegato = true;
      });
    });
    req.on("response", (res) => {
      const pezzi = [];
      res.on("data", (c) => pezzi.push(c));
      res.on("end", () => fine({ ricevuta: true, http: res.statusCode, corpo: Buffer.concat(pezzi).toString("utf-8") }));
      res.on("error", (err) => fine({ ricevuta: false, partita: true, errore: err.message }));
    });
    req.on("error", (err) => {
      fine({ ricevuta: false, partita: collegato, errore: err.code ? `${err.code}` : err.message });
    });
    req.end(dati);
  });
}

module.exports = { inviaXml };

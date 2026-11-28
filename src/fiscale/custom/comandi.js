/**
 * comandi — le richieste XML per la stampante Custom, scritte dal profilo.
 * Funzioni pure: stesso documento e stesso profilo = stesso XML.
 */

const { elemento, documento } = require("./xml");

/**
 * Testo che la stampante sa stampare: senza accenti se il profilo lo chiede,
 * tagliato alla misura. `comprimi` = spazi doppi in uno (non per le righe
 * del preconto, che sono già impaginate).
 */
function testoStampabile(testo, massimo, soloAscii, comprimi = true) {
  let s = String(testo === undefined || testo === null ? "" : testo);
  if (soloAscii) {
    s = s.replace(/€/g, "EUR").normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
    s = [...s].filter((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) < 127).join("");
  } else {
    s = [...s].filter((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127).join("");
  }
  s = comprimi ? s.replace(/\s+/g, " ").trim() : s.replace(/[\t\r\n]+/g, " ").replace(/\s+$/, "");
  return (s || "-").slice(0, massimo);
}

/** Centesimi → «3,50» (per le righe da leggere). */
function euro(cent) {
  const segno = cent < 0 ? "-" : "";
  const a = Math.abs(cent);
  return `${segno}${Math.floor(a / 100)},${String(a % 100).padStart(2, "0")}`;
}

/** Importo nel formato del profilo. */
function importo(cent, profilo) {
  if (!Number.isInteger(cent) || cent < 0) throw new Error(`importo non valido: ${cent}`);
  return profilo.importi === "virgola" ? euro(cent) : String(cent);
}

function quantita(q, profilo) {
  if (!Number.isInteger(q) || q < 1) throw new Error(`quantità non valida: ${q}`);
  if (profilo.quantita === "millesimi") return String(q * 1000);
  return String(q); // "intera" e "virgola" (interi: niente decimali)
}

function quattroCifre(n) {
  const s = String(n).replace(/\D/g, "");
  return s.padStart(4, "0").slice(-4);
}

/** Ordine dei pagamenti: prima quelli senza resto, i contanti per ultimi. */
const ORDINE_PAGAMENTI = ["elettronico", "buoni_pasto", "non_riscosso", "contanti"];

/**
 * Scontrino fiscale.
 * @param {{ righe: Array<{descrizione:string, quantita:number, unitario:number, reparto:number}>,
 *           sconto: number, pagamenti: Array<{tipo:string, importo:number}> }} doc
 */
function xmlScontrino(doc, profilo) {
  const el = [elemento("beginFiscalReceipt")];
  for (const r of doc.righe) {
    const descrizione = testoStampabile(r.descrizione, profilo.descrizioneMax, profilo.soloAscii);
    if (profilo.quantita === "riga_intera") {
      if (r.quantita > 1) {
        el.push(
          elemento("printRecMessage", {
            messageType: "1",
            font: "1",
            message: testoStampabile(`${r.quantita} x ${euro(r.unitario)}`, 42, profilo.soloAscii),
          }),
        );
      }
      el.push(elemento("printRecItem", { description: descrizione, unitPrice: importo(r.quantita * r.unitario, profilo), department: String(r.reparto) }));
    } else {
      el.push(
        elemento("printRecItem", {
          description: descrizione,
          quantity: quantita(r.quantita, profilo),
          unitPrice: importo(r.unitario, profilo),
          department: String(r.reparto),
        }),
      );
    }
  }
  if (doc.sconto > 0) {
    el.push(
      elemento(profilo.sconto.comando, {
        description: testoStampabile(profilo.sconto.descrizione, profilo.descrizioneMax, profilo.soloAscii),
        amount: importo(doc.sconto, profilo),
        adjustmentType: profilo.sconto.adjustmentType,
      }),
    );
    if (profilo.sconto.poiSubtotale) el.push(elemento("printRecSubtotal"));
  }
  const pagamenti = [...doc.pagamenti].sort((a, b) => ORDINE_PAGAMENTI.indexOf(a.tipo) - ORDINE_PAGAMENTI.indexOf(b.tipo));
  for (const p of pagamenti) {
    if (!(p.tipo in profilo.pagamenti)) throw new Error(`pagamento sconosciuto: ${p.tipo}`);
    el.push(
      elemento("printRecTotal", {
        description: testoStampabile(profilo.nomiPagamento[p.tipo] || p.tipo, profilo.descrizioneMax, profilo.soloAscii),
        payment: importo(p.importo, profilo),
        paymentType: String(profilo.pagamenti[p.tipo]),
      }),
    );
  }
  el.push(elemento(profilo.fineScontrino));
  return documento("printerFiscalReceipt", el);
}

function xmlComando(tag, attributi) {
  return documento("printerCommand", [elemento(tag, attributi || {})]);
}

const xmlStato = () => xmlComando("queryPrinterStatus");
const xmlInfo = (profilo) => xmlComando(profilo.info.comando);
const xmlUltimoDocumento = (profilo) => xmlComando(profilo.ultimoDocumento.comando, profilo.ultimoDocumento.attributi);
const xmlRipristino = (profilo) => xmlComando(profilo.ripristino.comando);
const xmlCassetto = () => xmlComando("openDrawer");

/** «2026-11-28» → «281126» (o «28112026»). */
function dataAnnullo(dataIso, profilo) {
  const m = String(dataIso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) throw new Error(`data dello scontrino non valida: ${dataIso}`);
  return profilo.annullo.dataFormato === "ggmmaaaa" ? `${m[3]}${m[2]}${m[1]}` : `${m[3]}${m[2]}${m[1].slice(2)}`;
}

/**
 * Annullo dello scontrino {chiusura, documento, data}.
 * soloVerifica = la stampante controlla e basta (checkOnly="1").
 */
function xmlAnnullo(rif, profilo, soloVerifica) {
  const attributi = {
    docRefZ: quattroCifre(rif.chiusura),
    docRefNumber: quattroCifre(rif.documento),
    docDate: dataAnnullo(rif.data, profilo),
    checkOnly: soloVerifica ? "1" : undefined,
  };
  const el = [elemento("beginRtDocAnnulment", attributi)];
  if (!soloVerifica && profilo.annullo.chiusuraDopo) el.push(elemento("endFiscalReceipt"));
  return documento("printerFiscalReceipt", el);
}

function xmlChiusura(profilo) {
  return documento("printerFiscalReport", [elemento("printZReport", profilo.chiusuraZ.attributi)]);
}

/** Riga a due colonne nella larghezza del preconto. */
function rigaDoppia(sx, dx, larghezza) {
  const destra = String(dx);
  const sinistra = String(sx).slice(0, Math.max(0, larghezza - destra.length - 1));
  return sinistra + " ".repeat(Math.max(1, larghezza - sinistra.length - destra.length)) + destra;
}

/** Preconto: foglio NON fiscale con il conto. */
function xmlPreconto(titolo, righe, totale, profilo) {
  const nf = profilo.nonFiscale;
  const L = nf.larghezza;
  const riga = (testo) => elemento(nf.riga, { font: nf.font, data: testoStampabile(testo, L, profilo.soloAscii, false) });
  const el = [elemento(nf.inizio)];
  el.push(riga(titolo || "PRECONTO"));
  el.push(riga("-".repeat(L)));
  for (const r of righe) {
    const sx = testoStampabile(`${r.quantita} x ${r.descrizione}`, L, profilo.soloAscii);
    el.push(riga(rigaDoppia(sx, euro(r.quantita * r.unitario), L)));
  }
  el.push(riga("-".repeat(L)));
  el.push(riga(rigaDoppia("TOTALE", euro(totale), L)));
  el.push(riga("NON E' UNO SCONTRINO FISCALE"));
  el.push(elemento(nf.fine));
  return documento(nf.radice, el);
}

module.exports = {
  testoStampabile,
  euro,
  importo,
  xmlScontrino,
  xmlComando,
  xmlStato,
  xmlInfo,
  xmlUltimoDocumento,
  xmlRipristino,
  xmlCassetto,
  xmlAnnullo,
  xmlChiusura,
  xmlPreconto,
  dataAnnullo,
  quattroCifre,
};

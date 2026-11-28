/**
 * documento — dallo scontrino del registro (come lo manda il server) al
 * documento neutro dei driver, con lo stesso controllo della cassa
 * (skip-tap-flow src/modules/cassa/driver/stampante-fiscale/controlla.ts):
 * se i conti non tornano lo scontrino NON parte.
 */

const TIPI = ["contanti", "elettronico", "buoni_pasto", "non_riscosso"];

/** Lavoro del server { righe, sconto_cent, totale_cent, pagamenti:{contanti,…} } → documento. */
function documentoDaLavoro(lavoro) {
  const righe = Array.isArray(lavoro && lavoro.righe) ? lavoro.righe : [];
  const p = (lavoro && lavoro.pagamenti) || {};
  return {
    righe: righe.map((r) => ({
      descrizione: String(r && r.descrizione !== undefined ? r.descrizione : ""),
      quantita: Number(r && r.quantita),
      unitario: Number(r && r.unitario),
      reparto: Number(r && r.reparto),
      aliquota: r && typeof r.aliquota === "string" ? r.aliquota : null,
    })),
    sconto: Number((lavoro && lavoro.sconto_cent) || 0),
    pagamenti: TIPI.map((tipo) => ({ tipo, importo: Number(p[tipo] || 0) })).filter((x) => x.importo !== 0),
    totale: Number(lavoro && lavoro.totale_cent),
  };
}

const intero = (n) => Number.isInteger(n);

/** Elenco dei problemi; vuoto se il documento è a posto. */
function problemiDocumento(doc) {
  const problemi = [];
  if (doc.righe.length === 0) problemi.push("lo scontrino non ha righe");
  doc.righe.forEach((r, i) => {
    if (!r.descrizione.trim()) problemi.push(`riga ${i + 1}: manca la descrizione`);
    if (!intero(r.quantita) || r.quantita < 1) problemi.push(`riga ${i + 1}: quantità non valida`);
    if (!intero(r.unitario) || r.unitario <= 0) problemi.push(`riga ${i + 1}: prezzo non valido`);
    if (!intero(r.reparto) || r.reparto < 1 || r.reparto > 99) problemi.push(`riga ${i + 1}: reparto non valido`);
  });
  if (!intero(doc.sconto) || doc.sconto < 0) problemi.push("sconto non valido");
  if (doc.pagamenti.length === 0) problemi.push("manca il pagamento");
  doc.pagamenti.forEach((p) => {
    if (!intero(p.importo) || p.importo < 0) problemi.push(`pagamento ${p.tipo}: importo non valido`);
  });
  if (problemi.length) return problemi;
  const righe = doc.righe.reduce((s, r) => s + r.unitario * r.quantita, 0);
  const dovuto = righe - doc.sconto;
  if (dovuto <= 0) problemi.push("il totale dopo lo sconto deve essere maggiore di zero");
  if (doc.pagamenti.reduce((s, p) => s + p.importo, 0) !== dovuto) problemi.push("i pagamenti non coincidono con il totale");
  if (intero(doc.totale) && doc.totale !== dovuto) problemi.push("il totale non coincide con righe e sconto");
  return problemi;
}

module.exports = { documentoDaLavoro, problemiDocumento };

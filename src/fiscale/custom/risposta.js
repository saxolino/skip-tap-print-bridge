/**
 * risposta — cosa ha detto la stampante Custom.
 *
 *   <response success="true" status="0"><addInfo>…<nClose>0972</nClose>…</addInfo></response>
 *
 * success="false" + status = codice d'errore (vedi profilo.js, MESSAGGI).
 */

const { leggiXml, foglie } = require("./xml");

/**
 * @returns {{ valida: boolean, radice: string|null, successo: boolean, stato: number|null, valori: Array<[string,string]> }}
 */
function leggiRisposta(testo) {
  try {
    const radice = leggiXml(testo);
    const successo = String(radice.attr.success || "").toLowerCase() === "true";
    const s = radice.attr.status;
    const stato = s !== undefined && /^-?\d+$/.test(String(s).trim()) ? Number(s) : null;
    // Una risposta Custom ha sempre «success»: senza, non è la stampante.
    const valida = Object.prototype.hasOwnProperty.call(radice.attr, "success");
    return { valida, radice: radice.nome, successo: valida && successo, stato, valori: foglie(radice) };
  } catch {
    return { valida: false, radice: null, successo: false, stato: null, valori: [] };
  }
}

/** Valore di un campo: percorso uguale o che finisce con «/nome». */
function valore(risposta, nome) {
  const coda = `/${nome}`;
  for (const [percorso, testo] of risposta.valori) {
    if (percorso === nome || percorso.endsWith(coda)) return testo;
  }
  return null;
}

/** Il primo dei campi che c'è (le fonti chiamano lo stesso dato in modi diversi). */
function primoValore(risposta, nomi) {
  for (const n of nomi) {
    const v = valore(risposta, n);
    if (v !== null && v !== "") return v;
  }
  return null;
}

/**
 * Importo letto dalla stampante → centesimi.
 * «000000900» = 900 (centesimi) · «9.00» o «9,00» = 900 · «-1,50» = -150.
 */
function leggiImporto(testo) {
  const t = String(testo === null || testo === undefined ? "" : testo).trim();
  if (/^-?\d+$/.test(t)) return Number(t);
  const m = t.match(/^(-?)(\d+)[.,](\d{1,2})$/);
  if (!m) return null;
  const cent = Number(m[2]) * 100 + Number(m[3].padEnd(2, "0"));
  return m[1] ? -cent : cent;
}

/** Data della stampante → «AAAA-MM-GG». «2022-04-20T18:06:21» · «20/04/22» · «20/04/2022». */
function leggiData(testo) {
  const t = String(testo || "").trim();
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})/);
  if (m) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  return null;
}

/** Numero di documento o di chiusura, solo cifre (come la stampante lo scrive). */
function leggiNumero(testo) {
  const t = String(testo || "").trim();
  return /^\d{1,6}$/.test(t) ? t : null;
}

/** printerStatus «20110» → cosa non va (posizioni dal profilo). */
function problemiCarta(testo, profilo) {
  const s = String(testo || "");
  const b = profilo.bitStato;
  return {
    coperchio: s[b.coperchio] === "1",
    carta: s[b.carta] === "1",
    giornale: s[b.giornale] === "1",
  };
}

module.exports = { leggiRisposta, valore, primoValore, leggiImporto, leggiData, leggiNumero, problemiCarta };

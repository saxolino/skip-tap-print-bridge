/**
 * verifica — dopo una risposta persa: lo scontrino è uscito?
 *
 * Si confronta l'ultimo documento della stampante letto PRIMA dell'invio
 * («prima», salvato anche sul server) con quello letto adesso («dopo»):
 *   - uguale                                   → NON uscito (si può rimandare)
 *   - un documento in più, col totale atteso   → uscito, ed è quello
 *   - un documento in più senza totale leggibile → uscito solo se la stampante
 *     la usa soltanto Skip Tap (profilo.soloSkipTap); altrimenti incerto
 *   - qualunque altra cosa (altro totale, due documenti in più, chiusura
 *     cambiata, lettura impossibile)           → incerto: decide una persona
 *     guardando la carta. Mai una seconda stampa «per sicurezza».
 */

/**
 * @param {{ prima: {z:number, numero:number}|null, dopo: {ok:boolean, z?:number, numero?:number, totale?:number|null}|null,
 *           totaleAtteso: number, soloSkipTap?: boolean }} o
 * @returns {{ esito: "stampato"|"non_stampato"|"incerto", z?: number, numero?: number, perche: string }}
 */
function decidi({ prima, dopo, totaleAtteso, soloSkipTap = false }) {
  if (!prima || !Number.isInteger(prima.z) || !Number.isInteger(prima.numero)) {
    return { esito: "incerto", perche: "manca l'ultimo documento di prima dell'invio" };
  }
  if (!dopo || !dopo.ok) return { esito: "incerto", perche: "non riesco a leggere l'ultimo documento della stampante" };
  if (dopo.z === prima.z && dopo.numero === prima.numero) {
    return { esito: "non_stampato", perche: "l'ultimo documento è lo stesso di prima dell'invio" };
  }
  if (dopo.z === prima.z && dopo.numero === prima.numero + 1) {
    if (Number.isInteger(dopo.totale)) {
      return dopo.totale === totaleAtteso
        ? { esito: "stampato", z: dopo.z, numero: dopo.numero, perche: "c'è un documento in più con il totale di questo scontrino" }
        : { esito: "incerto", perche: `c'è un documento in più ma con un altro totale (${dopo.totale} invece di ${totaleAtteso} centesimi)` };
    }
    return soloSkipTap
      ? { esito: "stampato", z: dopo.z, numero: dopo.numero, perche: "c'è un documento in più e la stampante la usa solo Skip Tap" }
      : { esito: "incerto", perche: "c'è un documento in più ma la stampante non dice il totale" };
  }
  return { esito: "incerto", perche: `l'ultimo documento è cambiato troppo (da ${prima.z}/${prima.numero} a ${dopo.z}/${dopo.numero})` };
}

module.exports = { decidi };

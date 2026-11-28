/**
 * primoAvvio — quando «Stampanti Skip Tap» parte a mano in una finestra
 * (Windows: il file .bat dell'admin; Mac/Linux: start.sh) e il PC non è
 * ancora collegato, chiede lì il codice dell'admin (di solito quello del
 * locale, «Collega il tablet o il PC»). Da servizio (senza
 * finestra) non chiede niente: resta la pagina http://localhost:9100/collega.
 */

/**
 * @param {{ domanda: (testo: string) => Promise<string>, scrivi: (testo: string) => void,
 *           stampanti: () => Array<{name: string, interface?: string}>,
 *           collegaConCodice: (d: object) => Promise<{ok: boolean, messaggio: string}>,
 *           indirizzoPagina: string, tentativi?: number }} o
 * @returns {Promise<boolean>} vero se ha collegato una stampante
 */
async function chiediCodiceAlPrimoAvvio({ domanda, scrivi, stampanti, collegaConCodice, indirizzoPagina, tentativi = 3 }) {
  const elenco = stampanti();
  scrivi("");
  scrivi("  Stampanti Skip Tap: collega questo PC");
  scrivi("  Nell'admin di Skip Tap apri Stampanti › «Collega il tablet o il PC»: compare un codice.");
  scrivi(`  Puoi scriverlo qui, oppure aprire ${indirizzoPagina} nel browser di questo PC.`);

  // La stampante serve solo per il codice di UNA stampante (il modo di prima).
  let stampante;
  if (elenco.length > 1) {
    elenco.forEach((s, i) => scrivi(`    ${i + 1}. ${s.name}${s.interface ? ` (${s.interface})` : ""}`));
    const scelta = (await domanda(`  Solo per il codice di UNA stampante: quale? (1-${elenco.length}, Invio per il codice del locale) `)).trim();
    const n = Number(scelta);
    if (scelta && Number.isInteger(n) && n >= 1 && n <= elenco.length) stampante = elenco[n - 1].name;
  }

  for (let i = 0; i < tentativi; i++) {
    const codice = (await domanda("  Scrivi il codice che vedi nell'admin (Invio per saltare): ")).trim();
    if (!codice) {
      scrivi("  Saltato: puoi farlo quando vuoi dalla pagina.");
      return false;
    }
    const r = await collegaConCodice({ stampante, codice });
    scrivi(`  ${r.messaggio}`);
    if (r.ok) return true;
  }
  scrivi(`  Riprova dalla pagina ${indirizzoPagina}.`);
  return false;
}

module.exports = { chiediCodiceAlPrimoAvvio };

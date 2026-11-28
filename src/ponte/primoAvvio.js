/**
 * primoAvvio — quando il ponte parte a mano in una finestra (Windows: il file
 * .bat dell'admin; Mac/Linux: start.sh) e nessuna stampante è collegata a
 * Skip Tap, chiede lì il codice breve dell'admin. Da servizio (senza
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
  if (elenco.length === 0) return false;
  scrivi("");
  scrivi("  Collega una stampante a Skip Tap");
  scrivi("  Nell'admin Skip Tap: Stampanti → la stampante → «Collega» (tipo «Stampante su un PC»): compare un codice.");
  scrivi(`  Puoi scriverlo qui, oppure aprire ${indirizzoPagina} nel browser di questo PC.`);

  let stampante = elenco[0].name;
  if (elenco.length > 1) {
    elenco.forEach((s, i) => scrivi(`    ${i + 1}. ${s.name}${s.interface ? ` (${s.interface})` : ""}`));
    const n = Number((await domanda(`  Quale stampante? (1-${elenco.length}, Invio per saltare) `)).trim());
    if (!Number.isInteger(n) || n < 1 || n > elenco.length) {
      scrivi("  Saltato: puoi farlo quando vuoi dalla pagina.");
      return false;
    }
    stampante = elenco[n - 1].name;
  }

  for (let i = 0; i < tentativi; i++) {
    const codice = (await domanda(`  Scrivi il codice che vedi nell'admin per «${stampante}» (Invio per saltare): `)).trim();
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

/**
 * tempo — pause e attese crescenti, uguali per tutti i cicli del ponte.
 */

const dormi = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Attesa dopo `tentativi` errori di fila: base, 2×base, 4×base… fino a `massimo`.
 * Zero errori = base.
 */
function attesaCrescente(tentativi, base, massimo) {
  const n = Math.max(0, Number(tentativi) || 0);
  return Math.min(massimo, base * 2 ** Math.min(n, 20));
}

/**
 * Fa girare un ciclo: `passo()` fa un giro e dice quanti millisecondi
 * aspettare prima del prossimo. Un errore inatteso non ferma mai il ciclo:
 * si scrive nel registro e si riprova dopo `attesaErrore`.
 */
function giraCiclo(passo, { dormiFn = dormi, log = console, nome = "ciclo", attesaErrore = 10000 } = {}) {
  let fermato = false;
  const fatto = (async () => {
    while (!fermato) {
      let ms;
      try {
        ms = await passo();
      } catch (err) {
        log.error(`[${nome}] errore inatteso: ${err && err.message ? err.message : String(err)}`);
        ms = attesaErrore;
      }
      if (fermato) break;
      await dormiFn(Math.max(0, ms || 0));
    }
  })();
  return {
    ferma() {
      fermato = true;
      return fatto;
    },
  };
}

module.exports = { dormi, attesaCrescente, giraCiclo };

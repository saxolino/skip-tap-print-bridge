/**
 * macchina — aiutante unico per i cicli del ponte (comande e scontrini).
 *
 * Una macchina è una TABELLA: per ogni stato, quali eventi sono ammessi e in
 * quale stato portano. Un evento che non è in tabella non cambia niente: lo
 * stato resta quello di prima. Stesso stile delle macchine della cassa
 * (skip-tap-flow, src/modules/cassa/macchine/macchina.ts).
 */

/**
 * @param {string} nome
 * @param {string} iniziale
 * @param {Record<string, Record<string, string>>} tabella
 */
function creaMacchina(nome, iniziale, tabella) {
  return {
    nome,
    iniziale,
    /** @returns {{ stato: string, cambiato: boolean }} */
    passa(stato, evento) {
      const prossimo = tabella[stato] && tabella[stato][evento];
      return prossimo ? { stato: prossimo, cambiato: true } : { stato, cambiato: false };
    },
    puo(stato, evento) {
      return Boolean(tabella[stato] && tabella[stato][evento]);
    },
    eventiAmmessi(stato) {
      return Object.keys(tabella[stato] || {});
    },
    stati() {
      return Object.keys(tabella);
    },
  };
}

module.exports = { creaMacchina };

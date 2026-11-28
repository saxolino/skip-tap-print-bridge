/**
 * rete — chi risponde, nella rete del locale, sulle porte che servono:
 * 9100 (stampanti delle comande) e 80 (servizio web delle fiscali).
 */

const { getLocalSubnets, probePort } = require("../scanner");

/**
 * @returns {Promise<Record<number, string[]>>} porta → indirizzi che rispondono
 */
async function cercaInRete({ subnets = getLocalSubnets(), porte = [9100, 80], prova = probePort, lotto = 50, attesaMs = 400 } = {}) {
  const host = [];
  for (const s of subnets) for (let i = 1; i <= 254; i++) host.push(`${s}.${i}`);
  const fuori = Object.fromEntries(porte.map((p) => [p, []]));
  const domande = host.flatMap((h) => porte.map((p) => [h, p]));
  for (let i = 0; i < domande.length; i += lotto) {
    const risposte = await Promise.all(domande.slice(i, i + lotto).map(async ([h, p]) => [h, p, await prova(h, p, attesaMs)]));
    for (const [h, p, aperta] of risposte) if (aperta) fuori[p].push(h);
  }
  return fuori;
}

module.exports = { cercaInRete };

/**
 * Indirizzo IPv4 scritto in cifre (niente nomi, niente porte) e della rete
 * di un locale (RFC 1918: 10/8, 172.16/12, 192.168/16). Solo questi possono
 * diventare l'indirizzo di una stampante.
 */
function ipPrivato(ip) {
  const m = String(ip === undefined || ip === null ? "" : ip).match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const o = m.slice(1).map((x) => (x.length > 1 && x.startsWith("0") ? NaN : Number(x)));
  if (o.some((x) => !Number.isInteger(x) || x > 255)) return false;
  return o[0] === 10 || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 192 && o[1] === 168);
}

module.exports.ipPrivato = ipPrivato;

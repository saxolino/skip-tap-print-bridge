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

/**
 * ritrova — le stampanti che hanno cambiato indirizzo, riconosciute da chi
 * sono e MAI per tentativi. Qui si trovano solo le CANDIDATE; chi decide se
 * spostarsi è scoperta/avvio.js:
 *   - fiscale: dalla matricola (getInfo → serialNumber). Una matricola si può
 *     imitare (chiunque nella rete può rispondere al servizio web), quindi il
 *     ponte NON si sposta da solo: propone il cambio al server e resta
 *     sull'indirizzo di prima finché una persona non conferma dalla cassa;
 *   - comande: dal MAC della scheda di rete (tabella ARP); spostamento
 *     automatico solo dopo più ricerche uguali (vedi avvio.js).
 * Senza un'identità sicura (matricola o MAC sconosciuti, due candidate
 * uguali) niente candidata: lo si scrive nel rapporto e basta.
 */

const { normalizzaMac } = require("./arp");

/**
 * Stampante fiscale. `candidate` = indirizzi della rete con il servizio web
 * acceso; `riconosci(indirizzo)` = scoperta/fiscale.js.
 * - indirizzo già scelto e lei risponde lì: niente da fare (si impara la matricola);
 * - indirizzo già scelto e non risponde: `candidato` {da, a, matricola} se
 *   un'altra ha la stessa matricola — fiscale NON cambiata;
 * - prima volta: si sceglie solo se in rete ce n'è una (cambiato = true;
 *   la prova sul posto prima di accendere la fiscale fa da conferma).
 * @returns {Promise<{ fiscale: object, cambiato: boolean, candidato?: {da:string, a:string, matricola:string}, trovate: object[], nota?: string }>}
 */
async function ritrovaFiscale({ fiscale, candidate, riconosci }) {
  const f = { ...fiscale };
  // 1. Dove l'avevamo lasciata.
  if (f.indirizzo) {
    const qui = await riconosci(f.indirizzo);
    if (qui && qui.certo && qui.driver === f.driver && (!f.matricola || !qui.matricola || qui.matricola === f.matricola)) {
      if (!f.matricola && qui.matricola) f.matricola = qui.matricola;
      return { fiscale: f, cambiato: f.matricola !== fiscale.matricola, trovate: [qui] };
    }
  }
  // 2. Le altre in rete.
  const trovate = [];
  for (const ip of candidate) {
    if (ip === f.indirizzo) continue;
    const t = await riconosci(ip);
    if (t) trovate.push(t);
  }
  // Solo quelle riconosciute con certezza: un'ipotesi non si sceglie e non si propone.
  const stesse = trovate.filter((t) => t.certo && t.driver === f.driver);
  if (f.indirizzo) {
    if (!f.matricola) {
      return { fiscale: f, cambiato: false, trovate, nota: "La stampante fiscale non risponde all'indirizzo di prima e la matricola non è nota: non la cerco altrove" };
    }
    const lei = stesse.filter((t) => t.matricola === f.matricola);
    if (lei.length !== 1) {
      return { fiscale: f, cambiato: false, trovate, nota: lei.length ? "Due stampanti in rete dicono la stessa matricola: niente cambio" : "Stampante fiscale non trovata in rete" };
    }
    return {
      fiscale: f,
      cambiato: false,
      candidato: { da: f.indirizzo, a: lei[0].indirizzo, matricola: f.matricola },
      trovate,
      nota: `La stampante fiscale sembra passata da ${f.indirizzo} a ${lei[0].indirizzo}: serve la conferma dalla cassa`,
    };
  }
  // 3. Prima volta: si sceglie solo se ce n'è UNA del tipo giusto.
  if (stesse.length === 1) {
    f.indirizzo = stesse[0].indirizzo;
    if (stesse[0].matricola) f.matricola = stesse[0].matricola;
    return { fiscale: f, cambiato: true, trovate };
  }
  return {
    fiscale: f,
    cambiato: false,
    trovate,
    nota: stesse.length > 1 ? "Più stampanti fiscali in rete: scegliere quella giusta in locale.json → fiscale.indirizzo" : "Nessuna stampante fiscale trovata in rete",
  };
}

const ipDi = (iface) => {
  const m = String(iface || "").match(/^tcp:\/\/(\d{1,3}(?:\.\d{1,3}){3}):(\d+)$/);
  return m ? { ip: m[1], porta: Number(m[2]) } : null;
};

/**
 * Stampanti delle comande (tcp://IP:9100). `mac` = nome → MAC già noti
 * (locale.json); `arp` = tabella ARP; `aperte` = indirizzi con la 9100
 * aperta; `raggiungibile(cfg)`. Torna le CANDIDATE (niente spostato qui):
 * stampante che non risponde all'indirizzo di prima e il suo MAC, una volta
 * sola, a un altro indirizzo con la 9100 aperta.
 * @returns {Promise<{ mac: Record<string,string>, candidate: Array<{nome:string, da:string, a:string, porta:number, mac:string}> }>}
 */
async function ritrovaComande({ stampanti, mac, arp, aperte, raggiungibile }) {
  const macNoti = { ...mac };
  const candidate = [];
  for (const s of stampanti) {
    const dove = ipDi(s.interface);
    if (!dove) continue;
    if (await raggiungibile(s)) {
      // Risponde: si impara il suo MAC (per ritrovarla la prossima volta).
      const voce = arp.find((a) => a.indirizzo === dove.ip);
      if (voce) macNoti[s.name] = voce.mac;
      continue;
    }
    const suo = normalizzaMac(macNoti[s.name]);
    const nuove = suo ? arp.filter((a) => a.mac === suo && a.indirizzo !== dove.ip && aperte.includes(a.indirizzo)) : [];
    if (nuove.length === 1) candidate.push({ nome: s.name, da: dove.ip, a: nuove[0].indirizzo, porta: dove.porta, mac: suo });
  }
  return { mac: macNoti, candidate };
}

module.exports = { ritrovaFiscale, ritrovaComande, ipDi };

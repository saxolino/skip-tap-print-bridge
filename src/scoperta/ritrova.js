/**
 * ritrova — le stampanti che hanno cambiato indirizzo, riconosciute da chi
 * sono e MAI per tentativi:
 *   - fiscale: dalla matricola (getInfo → serialNumber);
 *   - comande: dal MAC della scheda di rete (tabella ARP).
 * Se non c'è un'identità sicura (matricola o MAC sconosciuti, due candidate
 * uguali) non si cambia niente: lo si scrive nel rapporto e basta.
 */

const { normalizzaMac } = require("./arp");

/**
 * Stampante fiscale. `candidate` = indirizzi della rete con il servizio web
 * acceso; `riconosci(indirizzo)` = scoperta/fiscale.js.
 * @returns {Promise<{ fiscale: object, cambiato: boolean, cambiato_da?: string, trovate: object[], nota?: string }>}
 */
async function ritrovaFiscale({ fiscale, candidate, riconosci }) {
  const f = { ...fiscale };
  // 1. Dove l'avevamo lasciata.
  if (f.indirizzo) {
    const qui = await riconosci(f.indirizzo);
    if (qui && qui.driver === f.driver && (!f.matricola || !qui.matricola || qui.matricola === f.matricola)) {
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
  const stesse = trovate.filter((t) => t.driver === f.driver);
  if (f.indirizzo) {
    if (!f.matricola) {
      return { fiscale: f, cambiato: false, trovate, nota: "La stampante fiscale non risponde all'indirizzo di prima e la matricola non è nota: non la cerco altrove" };
    }
    const lei = stesse.find((t) => t.matricola === f.matricola);
    if (!lei) return { fiscale: f, cambiato: false, trovate, nota: "Stampante fiscale non trovata in rete" };
    const prima = f.indirizzo;
    f.indirizzo = lei.indirizzo;
    return { fiscale: f, cambiato: true, cambiato_da: prima, trovate };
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
 * aperta; `raggiungibile(cfg)`.
 * @returns {Promise<{ stampanti: object[], mac: Record<string,string>, cambiate: Array<{nome, da, a}> }>}
 */
async function ritrovaComande({ stampanti, mac, arp, aperte, raggiungibile }) {
  const macNoti = { ...mac };
  const cambiate = [];
  const fuori = [];
  for (const s of stampanti) {
    const dove = ipDi(s.interface);
    if (!dove) {
      fuori.push(s);
      continue;
    }
    if (await raggiungibile(s)) {
      // Risponde: si impara il suo MAC (per ritrovarla la prossima volta).
      const voce = arp.find((a) => a.indirizzo === dove.ip);
      if (voce) macNoti[s.name] = voce.mac;
      fuori.push(s);
      continue;
    }
    const suo = normalizzaMac(macNoti[s.name]);
    const nuove = suo ? arp.filter((a) => a.mac === suo && a.indirizzo !== dove.ip && aperte.includes(a.indirizzo)) : [];
    if (nuove.length === 1) {
      const a = `tcp://${nuove[0].indirizzo}:${dove.porta}`;
      cambiate.push({ nome: s.name, da: dove.ip, a: nuove[0].indirizzo });
      fuori.push({ ...s, interface: a });
    } else {
      fuori.push(s);
    }
  }
  return { stampanti: fuori, mac: macNoti, cambiate };
}

module.exports = { ritrovaFiscale, ritrovaComande, ipDi };

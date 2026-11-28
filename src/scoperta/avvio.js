/**
 * scoperta all'avvio (e ogni 6 ore, e quando la fiscale non risponde da
 * qualche minuto): cerca le stampanti nella rete del locale, ritrova quelle
 * che hanno cambiato indirizzo (matricola per la fiscale, MAC per le
 * comande), lo scrive nelle impostazioni e lo dice al server (edge
 * cassa-ponte, «rilevate»). Così nessuno deve scrivere indirizzi a mano.
 * Il rapporto ha solo indirizzi, porte e modelli: niente matricole.
 */

const { ritrovaFiscale, ritrovaComande, ipDi } = require("./ritrova");
const { indirizzoCassaPonte } = require("../ponte/locale");

const SEI_ORE = 6 * 60 * 60 * 1000;

/** Il rapporto per il server, già pulito (le stampanti fiscali non sono «comande»). */
function rapporto({ aperte9100, trovateFiscali, stampanti, fiscale, cambiateComande, fiscaleCambiataDa }) {
  const fiscali = new Set(trovateFiscali.map((t) => t.indirizzo));
  const comande = aperte9100
    .filter((ip) => !fiscali.has(ip))
    .map((ip) => {
      const s = stampanti.find((p) => (ipDi(p.interface) || {}).ip === ip);
      const c = cambiateComande.find((x) => x.a === ip);
      return { tipo: "comande", indirizzo: ip, porta: 9100, configurata: Boolean(s), ...(s ? { nome: s.name } : {}), ...(c ? { cambiato_da: c.da } : {}) };
    });
  const f = trovateFiscali.map((t) => ({
    tipo: "fiscale",
    indirizzo: t.indirizzo,
    porta: t.porta,
    configurata: t.indirizzo === fiscale.indirizzo,
    modello: t.modello,
    ...(fiscaleCambiataDa && t.indirizzo === fiscale.indirizzo ? { cambiato_da: fiscaleCambiataDa } : {}),
  }));
  return [...f, ...comande].slice(0, 50);
}

/**
 * @param {{ ponte: object, config: { printers: object[] }, salvaConfig: (c: object) => boolean,
 *           cerca: () => Promise<Record<number,string[]>>, riconosci: (ip: string) => Promise<object|null>,
 *           arp: () => Array<{indirizzo:string, mac:string}>, raggiungibile: (cfg: object) => Promise<boolean>,
 *           server: object, versione?: string, log?: Console, ora?: () => number }} o
 */
function creaScoperta({ ponte, config, salvaConfig, cerca, riconosci, arp, raggiungibile, server, versione = "2.1.0", log = console, ora = Date.now }) {
  let inCorso = false;
  let ultimoGiro = 0;
  let mute = 0;

  async function giro() {
    if (inCorso) return null;
    inCorso = true;
    ultimoGiro = ora();
    try {
      const locale = ponte.leggiLocale();
      const aperte = await cerca();
      const aperte9100 = aperte[9100] || [];
      const aperte80 = aperte[80] || [];

      const rf = await ritrovaFiscale({ fiscale: locale.fiscale, candidate: aperte80, riconosci });
      const rc = await ritrovaComande({ stampanti: config.printers, mac: locale.mac, arp: arp(), aperte: aperte9100, raggiungibile });

      let riaccendi = false;
      let salva = false;
      if (rf.cambiato) {
        if (rf.cambiato_da) log.log(`[Scoperta] stampante fiscale ritrovata: ${rf.cambiato_da} → ${rf.fiscale.indirizzo} (stessa matricola)`);
        else if (rf.fiscale.indirizzo !== locale.fiscale.indirizzo) log.log(`[Scoperta] stampante fiscale trovata a ${rf.fiscale.indirizzo}`);
        locale.fiscale = rf.fiscale;
        salva = true;
        riaccendi = true;
      } else if (rf.nota) {
        log.warn(`[Scoperta] ${rf.nota}`);
      }
      if (JSON.stringify(rc.mac) !== JSON.stringify(locale.mac)) {
        locale.mac = rc.mac;
        salva = true;
      }
      if (rc.cambiate.length) {
        for (const c of rc.cambiate) log.log(`[Scoperta] «${c.nome}» ritrovata: ${c.da} → ${c.a} (stesso MAC)`);
        // Stesso oggetto config del server: le rotte vedono subito l'indirizzo nuovo.
        config.printers.splice(0, config.printers.length, ...rc.stampanti);
        salvaConfig(config);
        riaccendi = true;
      }
      if (salva) ponte.salvaLocale(locale);
      if (riaccendi) await ponte.ricarica();

      const trovate = rapporto({
        aperte9100,
        trovateFiscali: rf.trovate,
        stampanti: config.printers,
        fiscale: locale.fiscale,
        cambiateComande: rc.cambiate,
        fiscaleCambiataDa: rf.cambiato_da,
      });
      const indirizzo = indirizzoCassaPonte(locale);
      if (indirizzo) {
        const r = await server.cassaPonte(indirizzo, "rilevate", { versione, trovate });
        if (r.tipo !== "ok") log.warn(`[Scoperta] rapporto non arrivato al server (${r.motivo || r.tipo})`);
      }
      return { trovate, fiscale: rf, comande: rc };
    } catch (err) {
      log.error(`[Scoperta] ${err.message}`);
      return null;
    } finally {
      inCorso = false;
    }
  }

  /**
   * Da chiamare ogni minuto: se la fiscale non risponde da 3 minuti si cerca
   * (al massimo ogni 10 minuti); ogni 6 ore comunque.
   */
  async function controlla() {
    const fiscale = ponte.stato().find((c) => c.tipo === "fiscale");
    mute = fiscale && fiscale.attivo && fiscale.stampante === "non_risponde" ? mute + 1 : 0;
    const passato = ora() - ultimoGiro;
    if ((mute >= 3 && passato >= 10 * 60 * 1000) || passato >= SEI_ORE) {
      mute = 0;
      return giro();
    }
    return null;
  }

  return { giro, controlla };
}

module.exports = { creaScoperta, rapporto };

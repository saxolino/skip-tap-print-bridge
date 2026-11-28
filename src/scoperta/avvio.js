/**
 * scoperta — cerca le stampanti nella rete del locale (all'avvio, ogni 6 ore,
 * quando una stampante non risponde), lo dice al server (edge cassa-ponte,
 * «rilevate») e ritrova chi ha cambiato indirizzo. Così nessuno scrive
 * indirizzi a mano, ma niente si sposta alla cieca:
 *
 * - STAMPANTE FISCALE: mai da sola. Se non risponde più e un'altra con la
 *   stessa matricola risponde altrove, il ponte lo PROPONE (cambio_fiscale:
 *   da, a, MAC, ultime 4 cifre della matricola) e continua sull'indirizzo di
 *   prima. Una persona conferma dalla cassa (cassa_ponte_conferma_cambio);
 *   allora il server non dà lavoro, il ciclo fiscale passa la conferma qui
 *   (fra un lavoro e l'altro, mai con uno scontrino in volo), si ricontrolla
 *   la matricola al nuovo indirizzo e solo allora ci si sposta.
 * - STAMPANTI DELLE COMANDE: automatico ma prudente. Si sposta solo se per 3
 *   ricerche di fila, in almeno 2 minuti, l'indirizzo di prima non risponde e
 *   lo stesso MAC sta allo stesso indirizzo nuovo; il cambio si scrive nel
 *   registro e si manda al server PRIMA di salvarlo (se il server non lo
 *   prende, non si sposta).
 * Il rapporto ha indirizzi, porte, modelli e MAC; della matricola solo le
 * ultime 4 cifre.
 */

const { ritrovaFiscale, ritrovaComande, ipDi } = require("./ritrova");
const { indirizzoCassaPonte } = require("../ponte/locale");
const { ipPrivato } = require("./rete");

const SEI_ORE = 6 * 60 * 60 * 1000;
const DIECI_MINUTI = 10 * 60 * 1000;
const RICERCHE_UGUALI = 3;
const TEMPO_MINIMO_MS = 2 * 60 * 1000;

const fine4 = (m) => (m ? String(m).slice(-4).toUpperCase() : undefined);

/** Chi è una stampante per questo PC: il MAC se si legge, se no ip:porta. */
function chiaveStampante(ip, porta, mac) {
  return mac ? `mac:${mac}` : `ip:${ip}:${porta}`;
}

/**
 * Numero della stampante (1–99), stabile su questo PC: lo stesso del foglietto
 * «STAMPANTE N» e dell'admin. Se prima la si conosceva per ip:porta e adesso
 * si legge il MAC, tiene il numero di prima. Cambia `numeri` (da salvare).
 */
function numeroDi(numeri, ip, porta, mac) {
  const chiave = chiaveStampante(ip, porta, mac);
  if (numeri[chiave]) return numeri[chiave];
  const perIp = `ip:${ip}:${porta}`;
  if (mac && numeri[perIp]) {
    numeri[chiave] = numeri[perIp];
    return numeri[chiave];
  }
  const usati = new Set(Object.values(numeri));
  for (let n = 1; n <= 99; n++) {
    if (!usati.has(n)) {
      numeri[chiave] = n;
      return n;
    }
  }
  return null;
}

/**
 * Il rapporto per il server, già pulito: le stampanti fiscali (anche le
 * «forse fiscale») non sono «comande»; ogni stampante delle comande ha il suo
 * numero e il MAC se si legge; «configurata» = collegata a mano o già
 * chiamata per nome nell'admin.
 */
function rapporto({ aperte9100, trovateFiscali, stampanti, fiscale, spostate, numeri = {}, tabella = [], dalPonte = [] }) {
  const fiscali = new Set(trovateFiscali.map((t) => t.indirizzo));
  const comande = aperte9100
    .filter((ip) => !fiscali.has(ip))
    .map((ip) => {
      const sp = spostate.find((x) => x.a === ip);
      const s = stampanti.find((p) => (ipDi(p.interface) || {}).ip === ip) || (sp ? stampanti.find((p) => p.name === sp.nome) : null);
      const daAdmin = dalPonte.find((x) => x.ip === ip && x.porta === 9100);
      const mac = (tabella.find((x) => x.indirizzo === ip) || {}).mac;
      const numero = numeroDi(numeri, ip, 9100, mac);
      return {
        tipo: "comande",
        indirizzo: ip,
        porta: 9100,
        configurata: Boolean(s || daAdmin),
        ...(s ? { nome: s.name } : daAdmin ? { nome: daAdmin.nome } : {}),
        ...(numero ? { numero } : {}),
        ...(mac ? { mac } : {}),
        ...(sp ? { cambiato_da: sp.da } : {}),
      };
    });
  const f = trovateFiscali.map((t) => ({
    tipo: "fiscale",
    indirizzo: t.indirizzo,
    porta: t.porta,
    configurata: t.indirizzo === fiscale.indirizzo,
    modello: t.certo ? t.modello : String(t.modello || "forse fiscale").slice(0, 40),
  }));
  return [...f, ...comande].slice(0, 50);
}

/** Il foglietto sulle stampanti nuove: grande il numero, sotto cosa fare. */
function blocchiFoglietto(numero) {
  return [
    { text: `STAMPANTE ${numero}`, align: "center", bold: true, size: "large" },
    { feed: 1 },
    { text: "Dalle un nome nell'admin di Skip Tap › Stampanti", align: "center", bold: false, size: "normal" },
  ];
}

/**
 * @param {{ ponte: object, config: { printers: object[] }, salvaConfig: (c: object) => boolean,
 *           cerca: () => Promise<Record<number,string[]>>, riconosci: (ip: string) => Promise<object|null>,
 *           arp: () => Array<{indirizzo:string, mac:string}>, raggiungibile: (cfg: object) => Promise<boolean>,
 *           server: object, versione?: string, log?: Console, ora?: () => number }} o
 */
function creaScoperta({
  ponte,
  config,
  salvaConfig,
  cerca,
  riconosci,
  arp,
  raggiungibile,
  server,
  /** È proprio una stampante (risponde alla domanda di stato)? Solo lì il foglietto. */
  stampanteCerta = async () => false,
  /** Stampa i blocchi su una stampante {name, interface, width}: { success }. */
  stampa = null,
  /** Dopo ogni rapporto arrivato al server: si richiede l'elenco delle stampanti (ponte/sincro.js). */
  dopoRapporto = null,
  versione = "2.1.0",
  log = console,
  ora = Date.now,
}) {
  let ultima = null;
  let inCorso = false;
  let ultimoGiro = -Infinity;
  let mute = 0;
  /** Stampanti delle comande forse spostate: nome → { a, da, porta, mac, volte, primo }. */
  const inAttesa = new Map();
  /** Cambio della fiscale proposto al server (o null). */
  let cambioFiscale = null;
  /** Indirizzi col servizio web acceso nell'ultima ricerca. */
  let ultimiWeb = [];

  async function giro() {
    if (inCorso) return null;
    inCorso = true;
    ultimoGiro = ora();
    try {
      const locale = ponte.leggiLocale();
      const aperte = await cerca();
      const aperte9100 = aperte[9100] || [];
      const aperte80 = aperte[80] || [];
      ultimiWeb = aperte80;
      const tabella = arp();

      // Fiscale: si sceglie da sola solo la prima volta; uno spostamento si propone.
      const rf = await ritrovaFiscale({ fiscale: locale.fiscale, candidate: aperte80, riconosci });
      let salva = false;
      let riaccendi = false;
      if (rf.cambiato) {
        if (rf.fiscale.indirizzo !== locale.fiscale.indirizzo) {
          log.log(`[Scoperta] stampante fiscale trovata a ${rf.fiscale.indirizzo}`);
          riaccendi = true;
        }
        locale.fiscale = rf.fiscale;
        salva = true;
      }
      if (rf.candidato) {
        const mac = (tabella.find((x) => x.indirizzo === rf.candidato.a) || {}).mac;
        const nuovo = { da: rf.candidato.da, a: rf.candidato.a, ...(mac ? { mac } : {}), matricola_fine: fine4(rf.candidato.matricola) };
        if (!cambioFiscale || cambioFiscale.a !== nuovo.a) log.warn(`[Scoperta] ${rf.nota} (stessa matricola …${nuovo.matricola_fine})`);
        cambioFiscale = nuovo;
      } else {
        if (rf.nota) log.warn(`[Scoperta] ${rf.nota}`);
        cambioFiscale = null;
      }

      // Comande: candidate che devono ripetersi uguali.
      const rc = await ritrovaComande({ stampanti: config.printers, mac: locale.mac, arp: tabella, aperte: aperte9100, raggiungibile });
      if (JSON.stringify(rc.mac) !== JSON.stringify(locale.mac)) {
        locale.mac = rc.mac;
        salva = true;
      }
      const viste = new Set();
      for (const c of rc.candidate) {
        viste.add(c.nome);
        const prima = inAttesa.get(c.nome);
        if (prima && prima.a === c.a && prima.da === c.da) prima.volte++;
        else inAttesa.set(c.nome, { ...c, volte: 1, primo: ora() });
      }
      for (const nome of [...inAttesa.keys()]) if (!viste.has(nome)) inAttesa.delete(nome); // tornata a rispondere, o MAC sparito
      const pronte = [...inAttesa.values()].filter((c) => c.volte >= RICERCHE_UGUALI && ora() - c.primo >= TEMPO_MINIMO_MS);

      if (salva) ponte.salvaLocale(locale);

      // Le stampanti con la 9100 e il servizio web: fiscali (o forse) che la ricerca
      // della fiscale non ha guardato (si ferma dove l'aveva lasciata). Mai «comande».
      const fiscaliTutte = [...rf.trovate];
      for (const ip of aperte9100) {
        if (!aperte80.includes(ip) || fiscaliTutte.some((t) => t.indirizzo === ip)) continue;
        const t = await riconosci(ip);
        if (t) fiscaliTutte.push(t);
      }

      // Rapporto PRIMA di spostare qualcosa.
      const numeriPrima = JSON.stringify(locale.numeri);
      const trovate = rapporto({
        aperte9100,
        trovateFiscali: fiscaliTutte,
        stampanti: config.printers,
        fiscale: locale.fiscale,
        spostate: pronte,
        numeri: locale.numeri,
        tabella,
        dalPonte: locale.ponte ? locale.stampantiDalPonte : [],
      });
      if (JSON.stringify(locale.numeri) !== numeriPrima) ponte.salvaLocale(locale);
      const indirizzo = indirizzoCassaPonte(locale);
      let arrivato = false;
      if (indirizzo) {
        const r = await server.cassaPonte(indirizzo, "rilevate", { versione, trovate, cambio_fiscale: cambioFiscale });
        arrivato = r.tipo === "ok";
        if (!arrivato) log.warn(`[Scoperta] rapporto non arrivato al server (${r.motivo || r.tipo})`);
      }
      const comandeTrovate = trovate.filter((t) => t.tipo === "comande");
      ultima = { trovate: comandeTrovate.length, quando: ora() };

      // Foglietto «STAMPANTE N»: solo col codice del locale, solo su stampanti certe e non
      // ancora configurate, una volta per stampante (mai sulle fiscali, che qui non ci sono).
      if (locale.ponte && stampa) {
        for (const t of comandeTrovate) {
          if (t.configurata || !t.numero) continue;
          const chiave = chiaveStampante(t.indirizzo, t.porta, t.mac);
          const dopo = ponte.leggiLocale();
          if (dopo.foglietti.includes(chiave) || dopo.foglietti.includes(`ip:${t.indirizzo}:${t.porta}`)) continue;
          if (!(await stampanteCerta(t.indirizzo, t.porta))) continue;
          const e = await stampa(blocchiFoglietto(t.numero), { name: `Stampante ${t.numero}`, interface: `tcp://${t.indirizzo}:${t.porta}`, width: 80, brand: "epson" });
          if (e && e.success) {
            dopo.foglietti = [...dopo.foglietti, chiave];
            ponte.salvaLocale(dopo);
            log.log(`[Scoperta] foglietto «STAMPANTE ${t.numero}» stampato su ${t.indirizzo}`);
          } else {
            log.warn(`[Scoperta] foglietto «STAMPANTE ${t.numero}» non stampato su ${t.indirizzo}: riprovo alla prossima ricerca`);
          }
        }
      }

      const spostate = [];
      if (pronte.length && arrivato) {
        for (const c of pronte) {
          const s = config.printers.find((p) => p.name === c.nome);
          if (!s) continue;
          log.log(`[Scoperta] «${c.nome}» spostata: ${c.da} → ${c.a} (stesso MAC ${c.mac}, ${c.volte} ricerche uguali)`);
          s.interface = `tcp://${c.a}:${c.porta}`;
          inAttesa.delete(c.nome);
          spostate.push(c);
        }
        if (spostate.length) {
          salvaConfig(config);
          riaccendi = true;
        }
      } else if (pronte.length) {
        log.warn(`[Scoperta] ${pronte.length} stampanti da spostare, ma il server non ha preso il rapporto: aspetto`);
      }
      if (riaccendi) await ponte.ricarica();
      if (arrivato && dopoRapporto) {
        try {
          await dopoRapporto();
        } catch (err) {
          log.warn(`[Scoperta] elenco delle stampanti non aggiornato: ${err.message}`);
        }
      }
      return { trovate, fiscale: rf, comande: rc, spostate, inAttesa: [...inAttesa.values()], cambioFiscale };
    } catch (err) {
      log.error(`[Scoperta] ${err.message}`);
      return null;
    } finally {
      inCorso = false;
    }
  }

  /**
   * Una persona ha confermato dalla cassa che la fiscale è al nuovo indirizzo:
   * si ricontrolla (stessa matricola lì?) e ci si sposta. In ogni caso un
   * rapporto nuovo: senza cambio il server lo toglie e ridà lavoro.
   */
  async function applicaCambioFiscale(cambio) {
    const locale = ponte.leggiLocale();
    const a = cambio && cambio.a;
    // Solo il cambio proposto da QUESTO ponte, a un indirizzo della rete del
    // locale visto nell'ultima ricerca: mai un indirizzo deciso dal server.
    if (!ipPrivato(a) || !cambioFiscale || cambioFiscale.a !== a || !ultimiWeb.includes(a)) {
      log.error(`[Scoperta] conferma di un cambio della fiscale che il ponte non ha proposto (${ipPrivato(a) ? a : "indirizzo non valido"}): ignorata`);
      return giro();
    }
    const lei = await riconosci(a);
    if (lei && lei.driver === locale.fiscale.driver && lei.matricola && lei.matricola === locale.fiscale.matricola) {
      log.log(`[Scoperta] stampante fiscale spostata (confermato dalla cassa): ${locale.fiscale.indirizzo} → ${a}`);
      locale.fiscale = { ...locale.fiscale, indirizzo: a };
      ponte.salvaLocale(locale);
      cambioFiscale = null;
      await ponte.ricarica();
    } else {
      log.error(`[Scoperta] cambio della fiscale confermato ma a ${a} non c'è la stessa matricola: resto dov'ero`);
    }
    return giro();
  }

  /** Da chiamare ogni minuto. */
  async function controlla() {
    const stati = ponte.stato();
    const fiscale = stati.find((c) => c.tipo === "fiscale");
    if (fiscale && fiscale.cambioConfermato) return applicaCambioFiscale(fiscale.cambioConfermato);
    mute = fiscale && fiscale.attivo && fiscale.stampante === "non_risponde" ? mute + 1 : 0;
    const comandeMute = stati.some((c) => c.tipo === "comande" && c.errori >= 3);
    const passato = ora() - ultimoGiro;
    const serve =
      (inAttesa.size > 0 && passato >= 55 * 1000) || // stampante forse spostata: si ricontrolla ogni minuto
      ((mute >= 3 || comandeMute) && passato >= DIECI_MINUTI) ||
      passato >= SEI_ORE;
    if (!serve) return null;
    mute = 0;
    return giro();
  }

  return { giro, controlla, applicaCambioFiscale, ultimaRicerca: () => ultima };
}

module.exports = { creaScoperta, rapporto, numeroDi, chiaveStampante, blocchiFoglietto, RICERCHE_UGUALI, TEMPO_MINIMO_MS };

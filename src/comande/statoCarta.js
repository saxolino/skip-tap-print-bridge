/**
 * statoCarta — la stampante delle comande ha la carta? il coperchio è chiuso?
 *
 * Sulla porta 9100 una stampa «riuscita» vuol dire solo che i byte sono
 * arrivati: con la carta finita la comanda non esce ma risulta stampata. La
 * maggior parte delle stampanti ESC/POS risponde però alla domanda di stato
 * in tempo reale DLE EOT n (0x10 0x04 n) con UN byte per domanda:
 *   n=1 stato della stampante  bit 3 = fuori linea
 *   n=2 perché è fuori linea   bit 2 = coperchio aperto, bit 5 = ferma per carta finita, bit 6 = errore
 *   n=4 sensore della carta    bit 2-3 = carta quasi finita, bit 5-6 = carta finita
 * Ogni byte di risposta ha i bit 1 e 4 a 1 e i bit 0 e 7 a 0: così si
 * riconosce una risposta vera da byte qualunque.
 * Chi non risponde (alcune Star, stampanti di sistema, USB) resta com'era:
 * il ciclo se lo ricorda e non chiede più.
 */

const netReale = require("net");

const DOMANDA = Buffer.from([0x10, 0x04, 0x01, 0x10, 0x04, 0x02, 0x10, 0x04, 0x04]);

const byteValido = (b) => (b & 0x93) === 0x12;

/** Tre byte di risposta → cosa non va; null se non sono una risposta di stato. */
function leggiStato(byte) {
  if (!byte || byte.length < 3) return null;
  const [s1, s2, s4] = byte;
  if (![s1, s2, s4].every(byteValido)) return null;
  return {
    fuoriLinea: (s1 & 0x08) !== 0,
    coperchio: (s2 & 0x04) !== 0,
    fineCarta: (s2 & 0x20) !== 0 || (s4 & 0x60) !== 0,
    errore: (s2 & 0x40) !== 0,
    quasiFinita: (s4 & 0x0c) !== 0,
  };
}

/** Il motivo da dire alla coda (e all'avviso dell'admin), o null se si può stampare. */
function problemaDi(stato) {
  if (!stato) return null;
  if (stato.coperchio) return "Coperchio della stampante aperto";
  if (stato.fineCarta) return "Carta finita";
  if (stato.errore) return "Stampante in errore";
  return null;
}

/**
 * Domanda di stato su un collegamento nuovo e breve.
 * @returns {Promise<{ risposta: true, stato: object } | { risposta: false, collegato: boolean }>}
 */
function chiediStatoCarta(host, porta, { attesaMs = 800, net = netReale } = {}) {
  return new Promise((risolvi) => {
    let collegato = false;
    let finito = false;
    let ricevuti = Buffer.alloc(0);
    const s = new net.Socket();
    const fine = (esito) => {
      if (finito) return;
      finito = true;
      clearTimeout(timer);
      s.destroy();
      risolvi(esito);
    };
    const timer = setTimeout(() => fine({ risposta: false, collegato }), attesaMs);
    s.on("connect", () => {
      collegato = true;
      s.write(DOMANDA);
    });
    s.on("data", (d) => {
      ricevuti = Buffer.concat([ricevuti, d]);
      if (ricevuti.length >= 3) {
        const stato = leggiStato(ricevuti.subarray(0, 3));
        fine(stato ? { risposta: true, stato } : { risposta: false, collegato: true });
      }
    });
    s.on("error", () => fine({ risposta: false, collegato }));
    s.connect(porta, host);
  });
}

/** Per una stampante di config.json: solo quelle in rete (tcp://IP:PORTA). */
function statoCartaPerCfg(cfg, opz) {
  const m = String((cfg && cfg.interface) || "").match(/^tcp:\/\/([^:/]+):(\d+)$/);
  if (!m) return Promise.resolve({ risposta: false, collegato: false, nonInRete: true });
  return chiediStatoCarta(m[1], Number(m[2]), opz);
}

module.exports = { leggiStato, problemaDi, chiediStatoCarta, statoCartaPerCfg, DOMANDA };

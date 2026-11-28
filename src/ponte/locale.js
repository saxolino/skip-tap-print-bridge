/**
 * locale — le impostazioni del ponte che NON vanno nel repository.
 *
 * File `locale.json` accanto a `config.json` (escluso da git, vedi .gitignore):
 * contiene gli indirizzi Skip Tap delle stampanti, che hanno dentro il codice
 * segreto della stampante, e la stampante fiscale (con la matricola).
 * `config.json` invece è nel repository e resta senza segreti.
 *
 * {
 *   "comande": [ { "stampante": "Cucina", "indirizzo": "https://<ref>.supabase.co/functions/v1/print-cloud/<codice>" } ],
 *   "cassaPonte": null,            // se vuoto: lo stesso codice della prima stampante, edge cassa-ponte
 *   "codiceAbbinamento": "K7PQ2M9X", // lo crea il ponte: la dashboard lo chiede per collegare una stampante
 *   "serverAmmessi": [],           // altri server Skip Tap oltre a quello di produzione (prove)
 *   "originiDashboard": [],        // altri siti della dashboard oltre a skiptap.com
 *   "mac": { "Cucina": "00:11:62:0a:0b:0c" }, // li impara il ponte: per ritrovare chi cambia indirizzo
 *   "fiscale": {
 *     "attivo": false,             // VERO solo dopo la prova sul posto (vedi README)
 *     "driver": "custom-xml",
 *     "indirizzo": "192.168.1.50", // lo trova da solo la ricerca, se vuoto
 *     "porta": 80,
 *     "matricola": null,           // la legge dalla stampante; serve a ritrovarla se cambia indirizzo
 *     "profilo": {}                // correzioni ai punti da verificare (src/fiscale/custom/profilo.js)
 *   }
 * }
 */

const fsReale = require("fs");
const path = require("path");

const CODICE_RE = /^[0-9a-f]{64}$/;

/**
 * Server Skip Tap a cui il ponte accetta di collegarsi (il progetto Supabase
 * di produzione). Un indirizzo verso un altro server viene rifiutato: nessuno
 * può dirottare le comande o gli scontrini verso un sito suo. Altri server
 * (prove, un dominio nuovo) si aggiungono in locale.json → "serverAmmessi".
 */
const SERVER_SKIPTAP = Object.freeze(["ridnraqlgqwhyzgyyrmw.supabase.co"]);

/** Siti della dashboard Skip Tap che possono parlare col ponte dal browser. Altri in locale.json → "originiDashboard". */
const ORIGINI_DASHBOARD = Object.freeze(["https://skiptap.com", "https://www.skiptap.com"]);

const HOST_RE = /^[a-z0-9.-]{1,253}$/;
/** https://qualcosa, oppure http://localhost / 127.0.0.1 con la porta (la dashboard in prova su questo PC). */
const ORIGINE_RE = /^(https:\/\/[a-z0-9.-]{1,253}(:\d{1,5})?|http:\/\/(localhost|127\.0\.0\.1):\d{1,5})$/;

/**
 * Indirizzo Skip Tap valido: server ammesso, https (http solo verso questo PC
 * e solo se ammesso, per le prove), codice di 64 cifre in fondo.
 */
function indirizzoValido(indirizzo, funzione = "print-cloud", ammessi = SERVER_SKIPTAP) {
  let u;
  try {
    u = new URL(String(indirizzo || ""));
  } catch {
    return false;
  }
  if (!ammessi.includes(u.hostname.toLowerCase())) return false;
  const locale = u.hostname === "127.0.0.1" || u.hostname === "localhost";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && locale)) return false;
  if (u.username || u.password || u.search || u.hash) return false;
  const parti = u.pathname.split("/").filter(Boolean);
  const i = parti.lastIndexOf(funzione);
  return i >= 0 && i === parti.length - 2 && CODICE_RE.test(parti[i + 1]);
}

/** Server ammessi: quelli di Skip Tap più quelli aggiunti a mano in locale.json. */
function serverAmmessiDi(dati) {
  const extra = dati && Array.isArray(dati.serverAmmessi) ? dati.serverAmmessi : [];
  return [...new Set([...SERVER_SKIPTAP, ...extra.map((h) => String(h).toLowerCase()).filter((h) => HOST_RE.test(h))])];
}

/** Codice per collegare le stampanti dalla dashboard: 8 caratteri facili da leggere. */
const CODICE_ABBINAMENTO_RE = /^[A-HJ-NP-Z2-9]{8}$/;
function nuovoCodiceAbbinamento(casuale = require("crypto").randomInt) {
  const alfabeto = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let c = "";
  for (let i = 0; i < 8; i++) c += alfabeto[casuale(alfabeto.length)];
  return c;
}

/** Per i registri: mai il codice intero, solo le ultime 4 cifre. */
function indirizzoNascosto(indirizzo) {
  try {
    const u = new URL(String(indirizzo));
    const parti = u.pathname.split("/").filter(Boolean);
    const codice = parti[parti.length - 1] || "";
    return `${u.host}/…/${parti[parti.length - 2] || ""}/…${codice.slice(-4)}`;
  } catch {
    return "(indirizzo non valido)";
  }
}

const FISCALE_VUOTO = Object.freeze({
  attivo: false,
  driver: "custom-xml",
  indirizzo: null,
  porta: 80,
  matricola: null,
  profilo: {},
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHIAVE_STAMPANTE_RE = /^(mac:([0-9a-f]{2}:){5}[0-9a-f]{2}|ip:\d{1,3}(\.\d{1,3}){3}:\d{1,5})$/;

/** IPv4 in cifre della rete di un locale (10/8, 172.16/12, 192.168/16). */
function ipDelLocale(ip) {
  const m = String(ip === undefined || ip === null ? "" : ip).match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const o = m.slice(1).map((x) => (x.length > 1 && x.startsWith("0") ? NaN : Number(x)));
  if (o.some((x) => !Number.isInteger(x) || x > 255)) return false;
  return o[0] === 10 || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 192 && o[1] === 168);
}

/** Il codice del locale (dal codice di «Collega il tablet o il PC»): {codice, indirizzo, locale} o null. */
function ponteValido(p, ammessi) {
  if (!p || typeof p !== "object") return null;
  const codice = String(p.codice || "");
  if (!CODICE_RE.test(codice) || !indirizzoValido(p.indirizzo, "cassa-ponte", ammessi)) return null;
  if (!String(p.indirizzo).endsWith(`/cassa-ponte/${codice}`)) return null;
  return { codice, indirizzo: String(p.indirizzo), locale: typeof p.locale === "string" && p.locale.trim() ? p.locale.trim().slice(0, 80) : null };
}

/** Una stampante delle comande venuta dal locale (azione «stampanti»), o null se qualcosa non va. */
function stampanteDalPonte(s, ammessi) {
  if (!s || typeof s !== "object") return null;
  const porta = Number(s.porta);
  const carta = Number(s.carta);
  const nome = typeof s.nome === "string" ? s.nome.trim().slice(0, 60) : "";
  if (!UUID_RE.test(String(s.id || "")) || !nome || !indirizzoValido(s.indirizzo, "print-cloud", ammessi) || !ipDelLocale(s.ip)) return null;
  if (!Number.isInteger(porta) || porta < 1 || porta > 65535) return null;
  return {
    id: String(s.id).toLowerCase(),
    nome,
    indirizzo: String(s.indirizzo),
    ip: String(s.ip),
    porta,
    carta: carta === 58 ? 58 : 80,
    marca: s.marca === "star" ? "star" : "epson",
  };
}

/** Riempie i campi mancanti e scarta quelli sbagliati. */
function normalizzaLocale(dati) {
  const d = dati && typeof dati === "object" ? dati : {};
  const ammessi = serverAmmessiDi(d);
  const comande = Array.isArray(d.comande)
    ? d.comande
        .filter((c) => c && typeof c.stampante === "string" && indirizzoValido(c.indirizzo, "print-cloud", ammessi))
        .map((c) => ({ stampante: c.stampante, indirizzo: String(c.indirizzo) }))
    : [];
  const originiExtra = Array.isArray(d.originiDashboard) ? d.originiDashboard.map(String).filter((o) => ORIGINE_RE.test(o)) : [];
  const f = d.fiscale && typeof d.fiscale === "object" ? d.fiscale : {};
  const porta = Number(f.porta);
  return {
    comande,
    cassaPonte: indirizzoValido(d.cassaPonte, "cassa-ponte", ammessi) ? String(d.cassaPonte) : null,
    serverAmmessi: ammessi.filter((h) => !SERVER_SKIPTAP.includes(h)),
    originiDashboard: [...new Set(originiExtra)],
    codiceAbbinamento: typeof d.codiceAbbinamento === "string" && CODICE_ABBINAMENTO_RE.test(d.codiceAbbinamento) ? d.codiceAbbinamento : null,
    // Collegato col codice del locale: il codice vale per TUTTO cassa-ponte (mai quello di una stampante).
    ponte: ponteValido(d.ponte, ammessi),
    // L'admin ha tolto questo PC (o ne ha collegato un altro): fermo finché non si scrive un codice nuovo.
    scollegato: d.scollegato === true,
    // Stampanti delle comande che l'admin ha chiamato per nome (azione «stampanti»).
    stampantiDalPonte: Array.isArray(d.stampantiDalPonte)
      ? d.stampantiDalPonte.slice(0, 50).map((x) => stampanteDalPonte(x, ammessi)).filter(Boolean)
      : [],
    // Numero di ogni stampante trovata (per MAC, se no per ip:porta): lo stesso del foglietto e dell'admin.
    numeri:
      d.numeri && typeof d.numeri === "object" && !Array.isArray(d.numeri)
        ? Object.fromEntries(Object.entries(d.numeri).filter(([k, v]) => CHIAVE_STAMPANTE_RE.test(k) && Number.isInteger(v) && v >= 1 && v <= 99))
        : {},
    // Stampanti su cui il foglietto «STAMPANTE N» è già uscito (una volta sola).
    foglietti: Array.isArray(d.foglietti) ? [...new Set(d.foglietti.filter((k) => typeof k === "string" && CHIAVE_STAMPANTE_RE.test(k)))].slice(0, 200) : [],
    // MAC delle stampanti delle comande (nome → MAC): per ritrovarle se cambiano indirizzo.
    mac:
      d.mac && typeof d.mac === "object" && !Array.isArray(d.mac)
        ? Object.fromEntries(Object.entries(d.mac).filter(([k, v]) => typeof k === "string" && typeof v === "string" && /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(v)))
        : {},
    fiscale: {
      attivo: f.attivo === true,
      driver: typeof f.driver === "string" && f.driver ? f.driver : FISCALE_VUOTO.driver,
      indirizzo: typeof f.indirizzo === "string" && /^\d{1,3}(\.\d{1,3}){3}$/.test(f.indirizzo) ? f.indirizzo : null,
      porta: Number.isInteger(porta) && porta > 0 && porta < 65536 ? porta : FISCALE_VUOTO.porta,
      matricola: typeof f.matricola === "string" && /^[0-9A-Za-z]{6,20}$/.test(f.matricola) ? f.matricola.toUpperCase() : null,
      profilo: f.profilo && typeof f.profilo === "object" && !Array.isArray(f.profilo) ? f.profilo : {},
    },
  };
}

/**
 * Indirizzo della edge cassa-ponte. Collegato col codice del locale: SEMPRE
 * quello. Tolto dall'admin: nessuno (fermo). Altrimenti, come prima, quello
 * scritto o lo stesso codice della prima stampante delle comande.
 */
function indirizzoCassaPonte(locale) {
  if (locale.ponte) return locale.ponte.indirizzo;
  if (locale.scollegato) return null;
  if (locale.cassaPonte) return locale.cassaPonte;
  const prima = locale.comande[0];
  if (!prima) return null;
  const derivato = prima.indirizzo.replace(/\/print-cloud\/([0-9a-f]{64})$/, "/cassa-ponte/$1");
  return indirizzoValido(derivato, "cassa-ponte", serverAmmessiDi(locale)) ? derivato : null;
}

function percorsoLocale(cartella) {
  return path.join(cartella, "locale.json");
}

function leggiLocale(percorso, { fs = fsReale, log = console } = {}) {
  try {
    if (!fs.existsSync(percorso)) return normalizzaLocale({});
    return normalizzaLocale(JSON.parse(fs.readFileSync(percorso, "utf-8")));
  } catch (err) {
    log.error(`[Locale] ${percorso} illeggibile: ${err.message}`);
    return normalizzaLocale({});
  }
}

function salvaLocale(percorso, locale, { fs = fsReale } = {}) {
  const tmp = `${percorso}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(normalizzaLocale(locale), null, 2), "utf-8");
  fs.renameSync(tmp, percorso);
}

/** Siti della dashboard ammessi (quelli di Skip Tap più gli aggiunti). */
function originiAmmesse(locale) {
  return [...new Set([...ORIGINI_DASHBOARD, ...((locale && locale.originiDashboard) || [])])];
}

module.exports = {
  ipDelLocale,
  stampanteDalPonte,
  SERVER_SKIPTAP,
  ORIGINI_DASHBOARD,
  indirizzoValido,
  serverAmmessiDi,
  originiAmmesse,
  nuovoCodiceAbbinamento,
  indirizzoNascosto,
  normalizzaLocale,
  indirizzoCassaPonte,
  percorsoLocale,
  leggiLocale,
  salvaLocale,
};

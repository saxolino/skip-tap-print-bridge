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

/** Indirizzo Skip Tap valido: https (http solo verso questo PC, per le prove) e codice di 64 cifre in fondo. */
function indirizzoValido(indirizzo, funzione = "print-cloud") {
  let u;
  try {
    u = new URL(String(indirizzo || ""));
  } catch {
    return false;
  }
  const locale = u.hostname === "127.0.0.1" || u.hostname === "localhost";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && locale)) return false;
  const parti = u.pathname.split("/").filter(Boolean);
  const i = parti.lastIndexOf(funzione);
  return i >= 0 && i === parti.length - 2 && CODICE_RE.test(parti[i + 1]);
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

/** Riempie i campi mancanti e scarta quelli sbagliati. */
function normalizzaLocale(dati) {
  const d = dati && typeof dati === "object" ? dati : {};
  const comande = Array.isArray(d.comande)
    ? d.comande
        .filter((c) => c && typeof c.stampante === "string" && indirizzoValido(c.indirizzo, "print-cloud"))
        .map((c) => ({ stampante: c.stampante, indirizzo: String(c.indirizzo) }))
    : [];
  const f = d.fiscale && typeof d.fiscale === "object" ? d.fiscale : {};
  const porta = Number(f.porta);
  return {
    comande,
    cassaPonte: indirizzoValido(d.cassaPonte, "cassa-ponte") ? String(d.cassaPonte) : null,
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
 * Indirizzo della edge cassa-ponte: quello scritto, oppure lo stesso codice
 * della prima stampante delle comande (il server accetta il codice di una
 * qualsiasi stampante «Print Bridge» del locale).
 */
function indirizzoCassaPonte(locale) {
  if (locale.cassaPonte) return locale.cassaPonte;
  const prima = locale.comande[0];
  if (!prima) return null;
  const derivato = prima.indirizzo.replace(/\/print-cloud\/([0-9a-f]{64})$/, "/cassa-ponte/$1");
  return indirizzoValido(derivato, "cassa-ponte") ? derivato : null;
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

module.exports = {
  indirizzoValido,
  indirizzoNascosto,
  normalizzaLocale,
  indirizzoCassaPonte,
  percorsoLocale,
  leggiLocale,
  salvaLocale,
};

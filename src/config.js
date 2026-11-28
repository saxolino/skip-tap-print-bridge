const fs = require("fs");
const path = require("path");
const {
  SUPPORTED,
  DEFAULT_BRAND,
  DEFAULT_CODEPAGE,
  DEFAULT_WIDTH_MM,
} = require("./printerProfiles");

let loadedFrom = null;

/**
 * Normalizza una config stampante riempiendo i campi nuovi (brand, codepage,
 * width, openCashDrawer) con default sensati e retro-compatibilità: le vecchie
 * config hanno solo `type` + `width`. Valori non supportati → default.
 */
function normalizePrinter(p) {
  const brandRaw = String(p.brand || p.type || DEFAULT_BRAND).toLowerCase();
  const brand = SUPPORTED.brands.includes(brandRaw) ? brandRaw : DEFAULT_BRAND;
  const widthMm = SUPPORTED.widths.includes(Number(p.width)) ? Number(p.width) : DEFAULT_WIDTH_MM;
  const codepageRaw = String(p.codepage || DEFAULT_CODEPAGE).toLowerCase();
  const codepage = SUPPORTED.codepages.includes(codepageRaw) ? codepageRaw : DEFAULT_CODEPAGE;
  return {
    name: String(p.name || "Stampante"),
    interface: String(p.interface || ""),
    brand,
    type: brand, // retro-compat: alcuni consumer leggono ancora `type`
    width: widthMm,
    codepage,
    openCashDrawer: p.openCashDrawer === true,
  };
}

/**
 * Load config.json from:
 * 1. Project root (for development: node src/server.js)
 * 2. Same directory as the executable (for pkg builds)
 */
function loadConfig() {
  const candidates = [
    // dev: project root (where you run `node src/server.js` from)
    path.join(process.cwd(), "config.json"),
    // dev fallback: relative to this file
    path.join(__dirname, "..", "config.json"),
    // pkg: executable directory
    path.join(path.dirname(process.execPath), "config.json"),
  ];

  for (const configPath of candidates) {
    if (fs.existsSync(configPath)) {
      try {
        const raw = fs.readFileSync(configPath, "utf-8");
        const config = JSON.parse(raw);
        config.printers = Array.isArray(config.printers) ? config.printers.map(normalizePrinter) : [];
        loadedFrom = configPath;
        console.log(`[Config] Loaded from ${configPath}`);
        return config;
      } catch (err) {
        console.error(`[Config] Error parsing ${configPath}:`, err.message);
      }
    }
  }

  // Default config if no file found — create one in cwd
  console.warn("[Config] No config.json found, creating default");
  const defaultConfig = { port: 9100, printers: [] };
  const defaultPath = path.join(process.cwd(), "config.json");
  try {
    fs.writeFileSync(defaultPath, JSON.stringify(defaultConfig, null, 2), "utf-8");
    loadedFrom = defaultPath;
  } catch {
    // Fallback
  }
  return defaultConfig;
}

/**
 * Save config back to the same file it was loaded from.
 */
function saveConfig(config) {
  if (!loadedFrom) {
    loadedFrom = path.join(process.cwd(), "config.json");
  }

  try {
    fs.writeFileSync(loadedFrom, JSON.stringify(config, null, 2), "utf-8");
    console.log(`[Config] Saved to ${loadedFrom}`);
    return true;
  } catch (err) {
    console.error(`[Config] Could not save to ${loadedFrom}:`, err.message);
    return false;
  }
}

/** Cartella del config.json in uso: lì stanno anche locale.json e dati/ del ponte. */
function configDir() {
  return path.dirname(loadedFrom || path.join(process.cwd(), "config.json"));
}

module.exports = { loadConfig, saveConfig, normalizePrinter, configDir };

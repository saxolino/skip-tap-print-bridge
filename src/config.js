const fs = require("fs");
const path = require("path");

let loadedFrom = null;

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

module.exports = { loadConfig, saveConfig };

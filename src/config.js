const fs = require("fs");
const path = require("path");

/**
 * Load config.json from:
 * 1. Same directory as the executable (for pkg builds)
 * 2. Project root (for development)
 */
function loadConfig() {
  const candidates = [
    // pkg: executable directory
    path.join(path.dirname(process.execPath), "config.json"),
    // dev: project root
    path.join(__dirname, "..", "config.json"),
  ];

  for (const configPath of candidates) {
    if (fs.existsSync(configPath)) {
      try {
        const raw = fs.readFileSync(configPath, "utf-8");
        const config = JSON.parse(raw);
        console.log(`[Config] Loaded from ${configPath}`);
        return config;
      } catch (err) {
        console.error(`[Config] Error parsing ${configPath}:`, err.message);
      }
    }
  }

  // Default config if no file found
  console.warn("[Config] No config.json found, using defaults");
  return {
    port: 9100,
    printers: [],
  };
}

/**
 * Save config back to disk (for runtime configuration via API)
 */
function saveConfig(config) {
  const candidates = [
    path.join(path.dirname(process.execPath), "config.json"),
    path.join(__dirname, "..", "config.json"),
  ];

  for (const configPath of candidates) {
    try {
      fs.writeFileSync(configPath, JSON.stringify(config, null, 2), "utf-8");
      console.log(`[Config] Saved to ${configPath}`);
      return true;
    } catch {
      // Try next candidate
    }
  }
  console.error("[Config] Could not save config");
  return false;
}

module.exports = { loadConfig, saveConfig };

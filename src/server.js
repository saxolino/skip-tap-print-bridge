const express = require("express");
const cors = require("cors");
const { loadConfig, saveConfig } = require("./config");
const { renderHtmlToImage, closeBrowser } = require("./renderer");
const { printImage, checkPrinter } = require("./printer");
const { scanForPrinters } = require("./scanner");

const config = loadConfig();
const app = express();

app.use(cors());
app.use(express.json({ limit: "5mb" }));

// ---------------------------------------------------------------------------
// GET /health
// ---------------------------------------------------------------------------
app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    version: "1.0.0",
    printers: config.printers.length,
    timestamp: new Date().toISOString(),
  });
});

// ---------------------------------------------------------------------------
// GET /printers — list configured printers with live status
// ---------------------------------------------------------------------------
app.get("/printers", async (_req, res) => {
  try {
    const results = await Promise.all(
      config.printers.map(async (p) => {
        const status = await checkPrinter(p);
        return { ...status, interface: p.interface, type: p.type, width: p.width };
      })
    );
    res.json(results);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// GET /discover — scan local network for thermal printers (port 9100)
// ---------------------------------------------------------------------------
let isScanning = false;

app.get("/discover", async (_req, res) => {
  if (isScanning) {
    return res.status(409).json({ error: "Scansione già in corso" });
  }

  isScanning = true;
  console.log("[Server] Starting network scan for printers...");

  try {
    const found = await scanForPrinters((scanned, total) => {
      // Log progress every 50 hosts
      if (scanned % 50 === 0) {
        console.log(`[Scanner] ${scanned}/${total} hosts scanned...`);
      }
    });

    // Filter out printers already configured
    const configuredIPs = new Set(
      config.printers.map((p) => {
        const match = p.interface.match(/tcp:\/\/(.+?):/);
        return match ? match[1] : null;
      }).filter(Boolean)
    );

    const results = found.map((f) => ({
      ip: f.ip,
      port: f.port,
      alreadyConfigured: configuredIPs.has(f.ip),
    }));

    console.log(`[Server] Scan complete: ${found.length} printer(s) found`);
    res.json({ printers: results, scannedHosts: 254 });
  } catch (err) {
    console.error("[Server] Scan error:", err);
    res.status(500).json({ error: err.message });
  } finally {
    isScanning = false;
  }
});

// ---------------------------------------------------------------------------
// POST /configure — add a printer to config.json from the web app
// Body: { name: string, ip: string, type?: string, width?: number }
// ---------------------------------------------------------------------------
app.post("/configure", (req, res) => {
  const { name, ip, type = "epson", width = 80 } = req.body;

  if (!name || !ip) {
    return res.status(400).json({ error: "name and ip are required" });
  }

  // Check if already exists
  const existing = config.printers.find(
    (p) => p.interface === `tcp://${ip}:9100`
  );
  if (existing) {
    return res.status(409).json({
      error: `Stampante già configurata come "${existing.name}"`,
    });
  }

  const newPrinter = {
    name,
    type,
    interface: `tcp://${ip}:9100`,
    width,
  };

  config.printers.push(newPrinter);
  const saved = saveConfig(config);

  if (saved) {
    console.log(`[Server] Added printer "${name}" at ${ip}`);
    res.json({ success: true, printer: newPrinter });
  } else {
    res.status(500).json({ error: "Failed to save config" });
  }
});

// ---------------------------------------------------------------------------
// DELETE /configure/:name — remove a printer from config.json
// ---------------------------------------------------------------------------
app.delete("/configure/:name", (req, res) => {
  const name = decodeURIComponent(req.params.name);
  const index = config.printers.findIndex((p) => p.name === name);

  if (index === -1) {
    return res.status(404).json({ error: `Stampante "${name}" non trovata` });
  }

  config.printers.splice(index, 1);
  const saved = saveConfig(config);

  if (saved) {
    console.log(`[Server] Removed printer "${name}"`);
    res.json({ success: true });
  } else {
    res.status(500).json({ error: "Failed to save config" });
  }
});

// ---------------------------------------------------------------------------
// POST /print — the main endpoint, matches printService.ts client contract
// Body: { printer?: string, content: string, type: "html" }
// ---------------------------------------------------------------------------
app.post("/print", async (req, res) => {
  const { printer: printerName, content, type } = req.body;

  if (!content) {
    return res.status(400).json({ success: false, error: "Missing content" });
  }

  if (type !== "html") {
    return res.status(400).json({ success: false, error: `Unsupported type: ${type}. Only "html" is supported.` });
  }

  // Find printer config — if no name specified, use the first one
  const printerConfig = printerName
    ? config.printers.find((p) => p.name === printerName)
    : config.printers[0];

  if (!printerConfig) {
    return res.status(404).json({
      success: false,
      error: printerName
        ? `Stampante "${printerName}" non trovata in config.json`
        : "Nessuna stampante configurata in config.json",
    });
  }

  try {
    console.log(`[Server] Print job for "${printerConfig.name}" (${printerConfig.interface})`);

    // 1. Render HTML → PNG
    const imageBuffer = await renderHtmlToImage(content, printerConfig.width || 80);
    console.log(`[Server] Rendered ${imageBuffer.length} bytes PNG`);

    // 2. Send to thermal printer via ESC/POS
    const result = await printImage(imageBuffer, printerConfig);

    if (result.success) {
      res.json({ success: true });
    } else {
      res.status(500).json({ success: false, error: result.error });
    }
  } catch (err) {
    console.error("[Server] Print error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ---------------------------------------------------------------------------
// Start server
// ---------------------------------------------------------------------------
const PORT = config.port || 9100;

app.listen(PORT, () => {
  console.log("");
  console.log("  ╔══════════════════════════════════════════╗");
  console.log("  ║   Skip Tap Print Bridge v1.0.0           ║");
  console.log(`  ║   Running on http://localhost:${PORT}       ║`);
  console.log(`  ║   Stampanti configurate: ${config.printers.length}               ║`);
  console.log("  ╚══════════════════════════════════════════╝");
  console.log("");

  if (config.printers.length === 0) {
    console.warn("  ⚠ Nessuna stampante configurata!");
    console.warn("  Apri la dashboard Skip Tap > Stampanti per configurare.");
    console.warn("");
  } else {
    config.printers.forEach((p, i) => {
      console.log(`  ${i + 1}. ${p.name} (${p.type}) → ${p.interface}`);
    });
    console.log("");
  }
});

// Graceful shutdown
process.on("SIGINT", async () => {
  console.log("\n[Server] Shutting down...");
  await closeBrowser();
  process.exit(0);
});

process.on("SIGTERM", async () => {
  await closeBrowser();
  process.exit(0);
});

const express = require("express");
const cors = require("cors");
const { loadConfig } = require("./config");
const { renderHtmlToImage, closeBrowser } = require("./renderer");
const { printImage, checkPrinter } = require("./printer");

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
    const results = await Promise.all(config.printers.map(checkPrinter));
    res.json(results);
  } catch (err) {
    res.status(500).json({ error: err.message });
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
    console.warn("  Modifica config.json per aggiungere le stampanti.");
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

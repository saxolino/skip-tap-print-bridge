const net = require("net");
const os = require("os");
const { execFileSync } = require("child_process");
const fs = require("fs");

/**
 * Get the local subnet base (e.g. "192.168.1") from network interfaces.
 */
function getLocalSubnets() {
  const interfaces = os.networkInterfaces();
  const subnets = [];

  for (const iface of Object.values(interfaces)) {
    for (const addr of iface) {
      if (addr.family === "IPv4" && !addr.internal) {
        const parts = addr.address.split(".");
        subnets.push(parts.slice(0, 3).join("."));
      }
    }
  }

  return [...new Set(subnets)];
}

/**
 * Try TCP connection to host:port with timeout.
 */
function probePort(host, port, timeoutMs = 500) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(timeoutMs);

    socket.on("connect", () => {
      socket.destroy();
      resolve(true);
    });

    socket.on("timeout", () => {
      socket.destroy();
      resolve(false);
    });

    socket.on("error", () => {
      socket.destroy();
      resolve(false);
    });

    socket.connect(port, host);
  });
}

/**
 * Scan local network for thermal printers (port 9100).
 */
async function scanForPrinters(onProgress) {
  const subnets = getLocalSubnets();
  const PRINTER_PORT = 9100;
  const found = [];
  const allHosts = [];

  for (const subnet of subnets) {
    for (let i = 1; i <= 254; i++) {
      allHosts.push(`${subnet}.${i}`);
    }
  }

  const total = allHosts.length;
  let scanned = 0;
  const BATCH_SIZE = 50;

  for (let i = 0; i < allHosts.length; i += BATCH_SIZE) {
    const batch = allHosts.slice(i, i + BATCH_SIZE);
    const results = await Promise.all(
      batch.map(async (host) => {
        const open = await probePort(host, PRINTER_PORT, 400);
        scanned++;
        return { host, open };
      })
    );

    for (const { host, open } of results) {
      if (open) {
        found.push({ ip: host, port: PRINTER_PORT });
        console.log(`[Scanner] Found network printer at ${host}:${PRINTER_PORT}`);
      }
    }

    if (onProgress) onProgress(scanned, total);
  }

  return found;
}

/**
 * Detect USB/system printers connected to this machine.
 * Cross-platform: macOS/Linux (lpstat), Linux (/dev/usb), Windows (PowerShell).
 * Uses execFileSync (no shell injection risk).
 *
 * @returns {Array<{ name: string, interface: string, type: 'usb' }>}
 */
function detectUsbPrinters() {
  const found = [];
  const platform = os.platform();

  try {
    if (platform === "darwin" || platform === "linux") {
      // lpstat -p lists all CUPS printers (safe: no user input)
      try {
        const output = execFileSync("lpstat", ["-p"], {
          encoding: "utf-8",
          timeout: 5000,
          stdio: ["pipe", "pipe", "pipe"],
        });
        const lines = output.split("\n").filter((l) => l.startsWith("printer"));

        for (const line of lines) {
          const match = line.match(/^printer\s+(\S+)/);
          if (match) {
            const printerName = match[1];
            found.push({
              name: printerName.replace(/_/g, " "),
              interface: `printer:${printerName}`,
              type: "usb",
            });
          }
        }
      } catch {
        // lpstat not available
      }

      // Linux: check /dev/usb/lp* (direct USB devices)
      if (platform === "linux") {
        for (let i = 0; i < 10; i++) {
          const devPath = `/dev/usb/lp${i}`;
          if (fs.existsSync(devPath)) {
            found.push({
              name: `USB Stampante ${i}`,
              interface: devPath,
              type: "usb",
            });
            console.log(`[Scanner] Found USB printer at ${devPath}`);
          }
        }
      }
    } else if (platform === "win32") {
      // Windows: PowerShell Get-Printer (safe: no user input, execFileSync)
      try {
        const output = execFileSync("powershell", [
          "-NoProfile",
          "-Command",
          "Get-Printer | Select-Object Name,PortName | ConvertTo-Csv -NoTypeInformation",
        ], { encoding: "utf-8", timeout: 10000, stdio: ["pipe", "pipe", "pipe"] });

        const lines = output.split("\n").slice(1).filter((l) => l.trim());
        for (const line of lines) {
          const match = line.match(/"([^"]+)","([^"]+)"/);
          if (match) {
            found.push({
              name: match[1],
              interface: match[2].startsWith("USB") || match[2].startsWith("COM")
                ? match[2]
                : `printer:${match[1]}`,
              type: "usb",
            });
          }
        }
      } catch {
        // PowerShell not available
      }
    }
  } catch (err) {
    console.error("[Scanner] USB detection error:", err.message);
  }

  console.log(`[Scanner] Found ${found.length} USB/system printer(s)`);
  return found;
}

/**
 * Full discovery: network scan + USB detection in parallel.
 */
async function discoverAll(onProgress) {
  const [networkPrinters, usbPrinters] = await Promise.all([
    scanForPrinters(onProgress),
    Promise.resolve(detectUsbPrinters()),
  ]);

  return { networkPrinters, usbPrinters };
}

module.exports = { scanForPrinters, detectUsbPrinters, discoverAll, getLocalSubnets, probePort };

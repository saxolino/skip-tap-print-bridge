const net = require("net");
const os = require("os");

/**
 * Get the local subnet base (e.g. "192.168.1") from network interfaces.
 */
function getLocalSubnets() {
  const interfaces = os.networkInterfaces();
  const subnets = [];

  for (const iface of Object.values(interfaces)) {
    for (const addr of iface) {
      if (addr.family === "IPv4" && !addr.internal) {
        // Extract first 3 octets
        const parts = addr.address.split(".");
        subnets.push(parts.slice(0, 3).join("."));
      }
    }
  }

  return [...new Set(subnets)];
}

/**
 * Try TCP connection to host:port with timeout.
 * Returns true if port is open.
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
 * Scans .1-.254 on each local subnet.
 * Uses batches of 50 concurrent connections to avoid socket exhaustion.
 *
 * @param {function} onProgress - callback(scanned, total) for progress
 * @returns {Promise<Array<{ ip: string, port: number }>>}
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
        console.log(`[Scanner] Found printer at ${host}:${PRINTER_PORT}`);
      }
    }

    if (onProgress) onProgress(scanned, total);
  }

  return found;
}

module.exports = { scanForPrinters, getLocalSubnets };

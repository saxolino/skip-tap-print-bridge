/**
 * arp — quale indirizzo ha adesso ogni scheda di rete (MAC) della rete del
 * locale. Serve a ritrovare una stampante delle comande che ha cambiato
 * indirizzo: la si riconosce dal MAC, mai «a occhio».
 *
 * Formati letti (tutti da `arp -a`):
 *   macOS   ? (192.168.1.60) at 0:11:62:a:b:c on en0 ifscope [ethernet]
 *   Linux   ? (192.168.1.60) at 00:11:62:0a:0b:0c [ether] on eth0
 *   Windows   192.168.1.60          00-11-62-0a-0b-0c     dinamico
 */

const { execFileSync } = require("child_process");

/** MAC in forma unica: «00:11:62:0a:0b:0c». */
function normalizzaMac(mac) {
  const parti = String(mac || "").toLowerCase().split(/[:-]/);
  if (parti.length !== 6 || parti.some((p) => !/^[0-9a-f]{1,2}$/.test(p))) return null;
  const m = parti.map((p) => p.padStart(2, "0")).join(":");
  return m === "ff:ff:ff:ff:ff:ff" || m === "00:00:00:00:00:00" ? null : m;
}

/** Testo di `arp -a` → [{ indirizzo, mac }]. */
function leggiTabellaArp(testo) {
  const fuori = [];
  for (const riga of String(testo || "").split(/\r?\n/)) {
    let m = riga.match(/\((\d{1,3}(?:\.\d{1,3}){3})\)\s+at\s+([0-9a-fA-F:]+)/);
    if (!m) m = riga.match(/^\s*(\d{1,3}(?:\.\d{1,3}){3})\s+([0-9a-fA-F]{1,2}(?:-[0-9a-fA-F]{1,2}){5})\s/);
    if (!m) continue;
    const mac = normalizzaMac(m[2]);
    if (mac) fuori.push({ indirizzo: m[1], mac });
  }
  return fuori;
}

/** La tabella di questo PC (vuota se `arp` non c'è). */
function tabellaArp() {
  try {
    return leggiTabellaArp(execFileSync("arp", ["-a"], { encoding: "utf-8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }));
  } catch {
    return [];
  }
}

module.exports = { normalizzaMac, leggiTabellaArp, tabellaArp };

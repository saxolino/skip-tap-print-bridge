/**
 * paginaCollega — la pagina del ponte per collegare una stampante col codice
 * dell'admin: http://localhost:9100/collega (si apre sul PC dove gira il
 * ponte). Si sceglie la stampante, si scrive il codice, «Collega».
 *
 * Chi può usarla: solo questa stessa pagina, aperta su questo PC.
 * - Host deve essere localhost o 127.0.0.1 (con la porta): un sito che si fa
 *   risolvere su 127.0.0.1 (DNS rebinding) ha un altro Host e riceve 403;
 * - dal browser l'Origin deve essere ESATTAMENTE http://<lo stesso Host>: un
 *   altro sito aperto sul PC riceve 403 (la guardia di rotte.js lascia
 *   passare l'origine propria SOLO per /collega);
 * - senza Origin (un programma di questo PC) si passa, come per le altre rotte:
 *   chi gira sul PC può comunque scrivere locale.json.
 * Non serve il codice del ponte (X-Codice-Ponte): la prova è il codice breve,
 * che vale una volta sola ed è dell'admin del locale. Le altre protezioni di
 * /skiptap restano (stampante del PC, «sostituisci», solo server Skip Tap).
 */

const express = require("express");
const crypto = require("crypto");
const { asincrono, daQuestaPagina } = require("./rotte");

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function pagina({ stampanti, collegate, nonce }) {
  const voci = stampanti
    .map((s, i) => {
      const c = collegate.has(s.name);
      return `<label class="voce"><input type="radio" name="stampante" value="${esc(s.name)}" data-collegata="${c ? "1" : ""}"${i === 0 ? " checked" : ""}>
        <span><b>${esc(s.name)}</b><small>${esc(s.interface || "")}${c ? " · già collegata" : ""}</small></span></label>`;
    })
    .join("\n");
  const vuoto = stampanti.length === 0
    ? `<p class="avviso">Su questo PC non c'è ancora nessuna stampante. Accendila, collegala alla rete o all'USB e riavvia il programma: la cerca da solo.</p>`
    : "";
  return `<!doctype html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Collega una stampante · Skip Tap</title>
<style nonce="${nonce}">
  :root { color-scheme: light; --ink:#252820; --muted:#73766d; --line:#e2e2d9; --orange:#f26636; --ok:#2e9d5a; --err:#b9401b; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #f6f5f0; color: var(--ink); font: 16px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 560px; margin: 0 auto; padding: 32px 16px 48px; display: grid; gap: 20px; }
  h1 { margin: 0; font-size: 24px; }
  p { margin: 0; }
  .sotto { color: var(--muted); font-size: 14px; }
  .scheda { background: #fff; border: 1px solid var(--line); border-radius: 14px; padding: 18px; display: grid; gap: 14px; }
  .voce { display: grid; grid-template-columns: 22px 1fr; gap: 10px; align-items: start; padding: 10px; border: 1.5px solid var(--line); border-radius: 12px; cursor: pointer; }
  .voce:has(input:checked) { border-color: var(--orange); }
  .voce small { display: block; color: var(--muted); font-size: 13px; }
  .voce input { margin-top: 4px; accent-color: var(--orange); }
  label.campo { display: grid; gap: 6px; font-weight: 600; }
  #codice { font: 700 30px/1.2 ui-monospace, Menlo, Consolas, monospace; letter-spacing: .08em; text-transform: uppercase;
    padding: 12px 14px; border: 1.5px solid var(--line); border-radius: 12px; width: 100%; }
  #codice:focus { outline: 2px solid var(--orange); outline-offset: 1px; }
  .spunta { display: none; gap: 8px; align-items: center; font-size: 14px; }
  .spunta.si { display: flex; }
  button { font: 600 17px system-ui, sans-serif; min-height: 52px; border: 0; border-radius: 12px; background: var(--orange); color: #fff; cursor: pointer; }
  button:disabled { opacity: .55; cursor: default; }
  #esito { min-height: 1.4em; font-weight: 600; }
  #esito[data-ok="1"] { color: var(--ok); }
  #esito[data-ok="0"] { color: var(--err); }
  .avviso { color: var(--err); }
  .gruppo { border: 0; padding: 0; margin: 0; display: grid; gap: 8px; }
  .gruppo legend { font-weight: 600; margin-bottom: 6px; padding: 0; }
</style>
</head>
<body>
<main>
  <div>
    <h1>Collega una stampante a Skip Tap</h1>
    <p class="sotto">Nell'admin Skip Tap apri Stampanti, scegli la stampante, premi «Collega» (tipo «Stampante su un PC»): compare un codice. Scrivilo qui.</p>
  </div>
  <form class="scheda" id="modulo" autocomplete="off">
    ${vuoto}
    <fieldset class="gruppo">
      <legend>1. Quale stampante di questo PC</legend>
      ${voci}
    </fieldset>
    <label class="campo">2. Scrivi il codice che vedi nell'admin
      <input id="codice" name="codice" inputmode="text" autocapitalize="characters" spellcheck="false" maxlength="16" placeholder="K7Q2 M9XD 3P" required>
    </label>
    <label class="spunta" id="spunta"><input type="checkbox" id="sostituisci"> Sostituisci il collegamento di prima di questa stampante</label>
    <button type="submit" id="vai"${stampanti.length === 0 ? " disabled" : ""}>Collega</button>
    <p id="esito" role="status" aria-live="polite"></p>
  </form>
  <p class="sotto">Il codice vale 10 minuti e una volta sola. Se è scaduto, nell'admin premi «Nuovo codice».</p>
</main>
<script nonce="${nonce}">
  const modulo = document.getElementById("modulo");
  const esito = document.getElementById("esito");
  const vai = document.getElementById("vai");
  const spunta = document.getElementById("spunta");
  function aggiornaSpunta() {
    const s = modulo.querySelector('input[name="stampante"]:checked');
    spunta.classList.toggle("si", !!(s && s.dataset.collegata));
  }
  modulo.addEventListener("change", aggiornaSpunta);
  aggiornaSpunta();
  modulo.addEventListener("submit", async (e) => {
    e.preventDefault();
    const s = modulo.querySelector('input[name="stampante"]:checked');
    if (!s) return;
    vai.disabled = true;
    esito.removeAttribute("data-ok");
    esito.textContent = "Collego…";
    try {
      const r = await fetch("/collega", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stampante: s.value, codice: document.getElementById("codice").value, sostituisci: document.getElementById("sostituisci").checked }),
      });
      const d = await r.json().catch(() => ({}));
      esito.dataset.ok = d.ok ? "1" : "0";
      esito.textContent = d.messaggio || (d.ok ? "Fatto." : "Non è andata: riprova.");
      if (d.ok) { s.dataset.collegata = "1"; document.getElementById("codice").value = ""; aggiornaSpunta(); }
    } catch {
      esito.dataset.ok = "0";
      esito.textContent = "Il programma non risponde: controlla che sia acceso.";
    } finally {
      vai.disabled = false;
    }
  });
</script>
</body>
</html>`;
}

/**
 * @param {{ ponte: () => any, stampanti: () => Array<{name: string, interface?: string}>,
 *           collegaConCodice: (d: object) => Promise<any>, log?: Console }} o
 */
function rotteCollega({ ponte, stampanti, collegaConCodice, log = console }) {
  const router = express.Router();
  const soloQui = (req, res, next) => {
    if (!daQuestaPagina(req)) {
      log.warn("[Ponte] /collega chiamata da fuori da questo PC: rifiutata");
      return res.status(403).json({ ok: false, messaggio: "Questa pagina si apre solo sul PC dove gira il ponte." });
    }
    res.set("X-Frame-Options", "DENY");
    res.set("Cache-Control", "no-store");
    return next();
  };

  router.get("/collega", soloQui, (_req, res) => {
    const nonce = crypto.randomBytes(16).toString("base64");
    const p = ponte();
    const collegate = new Set(p ? p.leggiLocale().comande.map((c) => c.stampante) : []);
    res.set(
      "Content-Security-Policy",
      `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
    );
    res.type("html").send(pagina({ stampanti: stampanti(), collegate, nonce }));
  });

  router.post(
    "/collega",
    soloQui,
    express.json({ limit: "4kb" }),
    asincrono(async (req, res) => {
      const { stampante, codice, sostituisci } = req.body || {};
      const r = await collegaConCodice({ stampante, codice, sostituisci: sostituisci === true });
      const { stato, ...corpo } = r;
      return res.status(stato || (r.ok ? 200 : 400)).json(corpo);
    }, log),
  );

  router.use("/collega", (err, _req, res, _next) => {
    if (res.headersSent) return;
    res.status(400).json({ ok: false, messaggio: "Richiesta non valida" });
  });
  return router;
}

module.exports = { rotteCollega, pagina };

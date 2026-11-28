/**
 * xml — il poco XML che serve per parlare con la stampante, senza librerie:
 * scrivere elementi con attributi e leggere le risposte.
 *
 * Lettura: un albero { nome, attr, figli, testo }. Le risposte Custom sono
 * corte e semplici (<response success="true" status="0"><addInfo>…</addInfo>
 * </response>); un XML rotto lancia un errore, e chi chiama lo tratta come
 * «risposta illeggibile».
 */

function escapa(v) {
  return String(v)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** <nome a="1" b="x"/> */
function elemento(nome, attributi = {}) {
  const a = Object.entries(attributi)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => ` ${k}="${escapa(v)}"`)
    .join("");
  return `<${nome}${a}/>`;
}

const INTESTAZIONE = '<?xml version="1.0" encoding="utf-8"?>';

/** Documento completo: intestazione e radice con gli elementi dentro. */
function documento(radice, elementi) {
  return `${INTESTAZIONE}\n<${radice}>\n${elementi.join("\n")}\n</${radice}>`;
}

function decodifica(t) {
  return t.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, e) => {
    if (e === "amp") return "&";
    if (e === "lt") return "<";
    if (e === "gt") return ">";
    if (e === "quot") return '"';
    if (e === "apos") return "'";
    const n = e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    try {
      return String.fromCodePoint(n);
    } catch {
      return "";
    }
  });
}

function leggiAttributi(testo) {
  const attr = {};
  const re = /([A-Za-z_][\w.:-]*)\s*=\s*("([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(testo))) attr[m[1]] = decodifica(m[3] !== undefined ? m[3] : m[4]);
  return attr;
}

/**
 * Legge un documento XML e torna l'elemento radice.
 * @returns {{ nome: string, attr: Record<string,string>, figli: any[], testo: string }}
 */
function leggiXml(sorgente) {
  const s = String(sorgente || "").replace(/^﻿/, "");
  const pila = [];
  let radice = null;
  let i = 0;
  while (i < s.length) {
    const lt = s.indexOf("<", i);
    const testo = lt < 0 ? s.slice(i) : s.slice(i, lt);
    if (pila.length && testo) pila[pila.length - 1].testo += decodifica(testo);
    if (lt < 0) break;
    if (s.startsWith("<?", lt)) {
      const fine = s.indexOf("?>", lt);
      if (fine < 0) throw new Error("XML rotto");
      i = fine + 2;
      continue;
    }
    if (s.startsWith("<!--", lt)) {
      const fine = s.indexOf("-->", lt);
      if (fine < 0) throw new Error("XML rotto");
      i = fine + 3;
      continue;
    }
    if (s.startsWith("<![CDATA[", lt)) {
      const fine = s.indexOf("]]>", lt);
      if (fine < 0) throw new Error("XML rotto");
      if (pila.length) pila[pila.length - 1].testo += s.slice(lt + 9, fine);
      i = fine + 3;
      continue;
    }
    const gt = s.indexOf(">", lt);
    if (gt < 0) throw new Error("XML rotto");
    const dentro = s.slice(lt + 1, gt);
    i = gt + 1;
    if (dentro.startsWith("!")) continue; // <!DOCTYPE …>
    if (dentro.startsWith("/")) {
      const nome = dentro.slice(1).trim();
      const aperto = pila.pop();
      if (!aperto || aperto.nome !== nome) throw new Error("XML rotto");
      if (pila.length === 0) {
        radice = aperto;
        break;
      }
      continue;
    }
    const chiuso = dentro.endsWith("/");
    const corpo = chiuso ? dentro.slice(0, -1) : dentro;
    const m = corpo.match(/^\s*([A-Za-z_][\w.:-]*)([\s\S]*)$/);
    if (!m) throw new Error("XML rotto");
    const el = { nome: m[1], attr: leggiAttributi(m[2]), figli: [], testo: "" };
    if (pila.length) pila[pila.length - 1].figli.push(el);
    if (chiuso) {
      if (pila.length === 0) {
        radice = el;
        break;
      }
    } else {
      pila.push(el);
    }
  }
  if (!radice) throw new Error("XML rotto o vuoto");
  return radice;
}

/**
 * Le foglie dell'albero come percorso → testo: «addInfo/nClose» → «0972».
 * Il percorso non comprende la radice.
 */
function foglie(radice) {
  const fuori = [];
  const giro = (el, percorso) => {
    for (const f of el.figli) {
      const p = percorso ? `${percorso}/${f.nome}` : f.nome;
      if (f.figli.length === 0) fuori.push([p, f.testo.trim()]);
      else giro(f, p);
    }
  };
  giro(radice, "");
  return fuori;
}

module.exports = { escapa, elemento, documento, leggiXml, foglie, INTESTAZIONE };

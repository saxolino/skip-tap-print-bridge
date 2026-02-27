/**
 * Parse receipt HTML and extract structured data.
 * Instead of rendering HTML with Puppeteer (300MB+),
 * we parse the content and send ESC/POS text commands directly.
 *
 * This is 100x lighter and faster.
 */

/**
 * Extract text content from simple HTML receipt.
 * Handles: <h1>, <h2>, <h3>, <p>, <strong>, <b>, <table>, <tr>, <td>, <hr>, <br>
 *
 * @param {string} html - HTML receipt string
 * @returns {{ lines: Array<{ text: string, bold: boolean, align: string, size: 'normal'|'large' }>, separator: boolean }[]}
 */
function parseReceiptHtml(html) {
  const blocks = [];

  // Strip head/style/script tags
  let body = html
    .replace(/<head[\s\S]*?<\/head>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "");

  // Extract body content
  const bodyMatch = body.match(/<body[^>]*>([\s\S]*)<\/body>/i);
  if (bodyMatch) body = bodyMatch[1];

  // Split into block-level elements
  const tokens = body.split(/(<\/?(?:h[1-3]|p|div|table|tr|td|th|hr|br|strong|b)[^>]*>)/gi);

  let currentLine = "";
  let bold = false;
  let align = "left";
  let size = "normal";

  const flush = () => {
    const text = currentLine
      .replace(/<[^>]+>/g, "") // strip remaining inline tags
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&euro;/g, "€")
      .replace(/&nbsp;/g, " ")
      .replace(/&#\d+;/g, "")
      .trim();

    if (text) {
      blocks.push({ text, bold, align, size });
    }
    currentLine = "";
  };

  for (const token of tokens) {
    const lower = token.toLowerCase().trim();

    if (lower === "<hr>" || lower === "<hr/>") {
      flush();
      blocks.push({ text: "---", bold: false, align: "center", size: "normal", separator: true });
    } else if (lower === "<br>" || lower === "<br/>") {
      flush();
    } else if (lower.startsWith("<h1")) {
      flush();
      bold = true;
      size = "large";
      align = "center";
    } else if (lower === "</h1>") {
      flush();
      bold = false;
      size = "normal";
      align = "left";
    } else if (lower.startsWith("<h2") || lower.startsWith("<h3")) {
      flush();
      bold = true;
      size = "normal";
    } else if (lower === "</h2>" || lower === "</h3>") {
      flush();
      bold = false;
    } else if (lower === "<strong>" || lower === "<b>") {
      bold = true;
    } else if (lower === "</strong>" || lower === "</b>") {
      bold = false;
    } else if (lower.startsWith("<p") || lower.startsWith("<div") || lower.startsWith("<tr")) {
      flush();
    } else if (lower === "</p>" || lower === "</div>" || lower === "</tr>") {
      flush();
    } else if (lower.startsWith("<td") || lower.startsWith("<th")) {
      currentLine += "  "; // column separator
    } else if (lower === "</td>" || lower === "</th>") {
      // nothing
    } else if (!lower.startsWith("<")) {
      currentLine += token;
    }
  }
  flush();

  return blocks;
}

module.exports = { parseReceiptHtml };

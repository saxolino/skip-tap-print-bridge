let browser = null;

/**
 * Initialize Puppeteer browser (reuse across requests for performance).
 */
async function initBrowser() {
  if (browser) return browser;

  const puppeteer = require("puppeteer");
  browser = await puppeteer.launch({
    headless: "new",
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
    ],
  });

  console.log("[Renderer] Puppeteer browser launched");
  return browser;
}

/**
 * Render HTML receipt to a PNG buffer.
 *
 * @param {string} html - Full HTML document string
 * @param {number} widthMm - Paper width in mm (58 or 80)
 * @returns {Promise<Buffer>} PNG image buffer
 */
async function renderHtmlToImage(html, widthMm = 80) {
  const b = await initBrowser();
  const page = await b.newPage();

  // 203 DPI thermal: 80mm = ~576px, 58mm = ~416px
  const widthPx = widthMm === 58 ? 416 : 576;

  await page.setViewport({ width: widthPx, height: 1 });
  await page.setContent(html, { waitUntil: "networkidle0", timeout: 10000 });

  // Let fonts/images settle
  await page.evaluate(() => new Promise((r) => setTimeout(r, 200)));

  const screenshot = await page.screenshot({
    fullPage: true,
    type: "png",
    omitBackground: false,
  });

  await page.close();
  return screenshot;
}

/**
 * Gracefully close the browser on shutdown.
 */
async function closeBrowser() {
  if (browser) {
    await browser.close();
    browser = null;
    console.log("[Renderer] Browser closed");
  }
}

module.exports = { renderHtmlToImage, closeBrowser };

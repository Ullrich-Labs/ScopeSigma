#!/usr/bin/env node
// Render ScopeSigma promotional pages: inline every local asset into one self-contained
// HTML file, then print an A4 PDF and PNG previews with Playwright Chromium.
//
// Usage: node build.cjs <page.html>... [--out <dir>]
// Needs the `playwright` package (NODE_PATH or a local install) and a Chromium build;
// set CHROMIUM to its executable when Playwright's default browser is not installed.
"use strict";
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const MIME = { woff2: "font/woff2", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", svg: "image/svg+xml" };
const dataUri = (file) => {
  const ext = path.extname(file).slice(1).toLowerCase();
  if (!MIME[ext]) throw new Error(`Unsupported asset type: ${file}`);
  return `data:${MIME[ext]};base64,${fs.readFileSync(file).toString("base64")}`;
};

function inline(htmlPath) {
  const base = path.dirname(htmlPath);
  let html = fs.readFileSync(htmlPath, "utf8");
  html = html.replace(/<link\s+rel="stylesheet"\s+href="([^"]+)"\s*\/?>/g, (_, href) => {
    const cssPath = path.resolve(base, href);
    const css = fs.readFileSync(cssPath, "utf8").replace(/url\((?:'|")?([^)'"]+)(?:'|")?\)/g, (m, u) =>
      u.startsWith("data:") || u.startsWith("#") ? m : `url(${dataUri(path.resolve(path.dirname(cssPath), u))})`);
    return `<style>\n${css}\n</style>`;
  });
  html = html.replace(/<script\s+src="([^"]+)"><\/script>/g, (_, src) =>
    `<script>\n${fs.readFileSync(path.resolve(base, src), "utf8")}\n</script>`);
  html = html.replace(/(<img\b[^>]*?\ssrc=")([^"]+)(")/g, (m, pre, src, post) =>
    src.startsWith("data:") ? m : `${pre}${dataUri(path.resolve(base, src))}${post}`);
  return html;
}

async function main() {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf("--out");
  const outDir = outIdx >= 0 ? path.resolve(args.splice(outIdx, 2)[1]) : null;
  if (!args.length) throw new Error("Usage: node build.cjs <page.html>... [--out <dir>]");
  const executablePath = process.env.CHROMIUM || undefined;
  const browser = await chromium.launch({ executablePath });
  const report = [];
  try {
    for (const input of args) {
      const src = path.resolve(input);
      const dir = outDir || path.join(path.dirname(src), "out");
      fs.mkdirSync(dir, { recursive: true });
      const name = path.basename(src, ".html");
      const html = inline(src);
      fs.writeFileSync(path.join(dir, `${name}.html`), html);

      const page = await browser.newPage({ viewport: { width: 794, height: 1123 }, deviceScaleFactor: 2 });
      const consoleMessages = [];
      page.on("console", (msg) => consoleMessages.push(`${msg.type()}: ${msg.text()}`));
      page.on("pageerror", (err) => consoleMessages.push(`pageerror: ${err.message}`));
      await page.setContent(html, { waitUntil: "load" });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForFunction(() => !document.body.hasAttribute("data-wait") || document.body.dataset.ready === "1", null, { timeout: 8000 });
      const size = await page.evaluate(() => {
        const r = document.querySelector(".page").getBoundingClientRect();
        return { width: Math.ceil(r.width), height: Math.ceil(r.height) };
      });
      if (size.width !== 794 || size.height !== 1123) await page.setViewportSize(size);
      await page.waitForTimeout(150);

      // Layout checks: every .page must not overflow, and no element may leave its page.
      const checks = await page.evaluate(() => {
        const pages = [...document.querySelectorAll(".page")];
        const issues = [];
        pages.forEach((p, i) => {
          if (p.scrollHeight > p.clientHeight + 1 || p.scrollWidth > p.clientWidth + 1)
            issues.push(`page ${i + 1} overflows (${p.scrollWidth}x${p.scrollHeight} > ${p.clientWidth}x${p.clientHeight})`);
          const pr = p.getBoundingClientRect();
          p.querySelectorAll("*").forEach((el) => {
            const r = el.getBoundingClientRect();
            if (!r.width && !r.height) return;
            if (r.right > pr.right + 1 || r.bottom > pr.bottom + 1 || r.left < pr.left - 1 || r.top < pr.top - 1)
              issues.push(`page ${i + 1}: <${el.tagName.toLowerCase()} class="${el.getAttribute("class") || ""}"> leaves the page`);
          });
          p.querySelectorAll("[data-fit]").forEach((el) => {
            if (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1)
              issues.push(`page ${i + 1}: [data-fit] ${el.getAttribute("data-fit")} overflows`);
          });
        });
        const fonts = [...document.fonts].filter((f) => f.status === "loaded").map((f) => `${f.family} ${f.weight} ${f.style}`);
        const words = (document.body.innerText.match(/\S+/g) || []).length;
        return { pages: pages.length, issues: [...new Set(issues)].slice(0, 20), fonts: [...new Set(fonts)], words };
      });

      const pageCount = Math.max(checks.pages, 1);
      for (let i = 0; i < pageCount; i++) {
        const suffix = pageCount > 1 ? `-p${i + 1}` : "";
        const box = await page.evaluate((idx) => {
          const el = document.querySelectorAll(".page")[idx];
          const r = el.getBoundingClientRect();
          return { x: r.left + window.scrollX, y: r.top + window.scrollY, width: r.width, height: r.height };
        }, i);
        await page.screenshot({ path: path.join(dir, `${name}${suffix}.png`), clip: box, fullPage: true });
      }
      await page.emulateMedia({ media: "print" });
      await page.pdf({ path: path.join(dir, `${name}.pdf`), preferCSSPageSize: true, printBackground: true });
      const pdfPages = (fs.readFileSync(path.join(dir, `${name}.pdf`), "latin1").match(/\/Type\s*\/Page(?!s)/g) || []).length;
      if (pdfPages !== pageCount) checks.issues.push(`PDF has ${pdfPages} page(s), expected ${pageCount}`);
      checks.pdfPages = pdfPages;

      // Small JPEG thumbnail of the first page for review sheets.
      const thumb = await browser.newPage({ viewport: size, deviceScaleFactor: 0.76 });
      await thumb.setContent(html, { waitUntil: "load" });
      await thumb.evaluate(() => document.fonts.ready);
      await thumb.waitForFunction(() => !document.body.hasAttribute("data-wait") || document.body.dataset.ready === "1", null, { timeout: 8000 });
      await thumb.waitForTimeout(150);
      await thumb.screenshot({ path: path.join(dir, `${name}-thumb.jpg`), type: "jpeg", quality: 82, clip: { x: 0, y: 0, width: size.width, height: size.height } });
      await thumb.close();
      await page.close();
      report.push({ name, ...checks, console: consoleMessages });
    }
  } finally {
    await browser.close();
  }
  for (const r of report) {
    console.log(`\n${r.name}: ${r.pages} page(s), PDF ${r.pdfPages} page(s), ${r.words} words`);
    console.log(`  fonts: ${r.fonts.join(", ") || "none loaded"}`);
    console.log(r.issues.length ? `  ISSUES:\n    ${r.issues.join("\n    ")}` : "  layout: ok");
    if (r.console.length) console.log(`  console:\n    ${r.console.join("\n    ")}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

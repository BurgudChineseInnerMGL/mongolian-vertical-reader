/* 在真实 deepseek.com 上复现原位显示错乱，输出覆盖层与源元素的位置关系 */
const puppeteer = require("puppeteer");
const path = require("path");
const EXT = path.resolve(__dirname, "../../extension");
const EDGE = process.env.CHROME_PATH || "C://Program Files (x86)//Microsoft//Edge//Application//msedge.exe";
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const browser = await puppeteer.launch({
    executablePath: EDGE,
    headless: "new",
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, "--no-sandbox", "--disable-dev-shm-usage", "--no-first-run"],
  });
  let id = null;
  for (let i = 0; i < 60 && !id; i++) {
    const sw = browser.targets().find(t => t.type() === "service_worker" && t.url());
    if (sw) id = sw.url().split("/")[2];
    if (!id) await sleep(250);
  }
  if (!id) throw new Error("extension service worker not found");

  const popup = await browser.newPage();
  await popup.goto(`chrome-extension://${id}/popup.html`, { waitUntil: "load" });
  await popup.evaluate(() => chrome.storage.local.clear());
  await popup.evaluate(() => chrome.storage.local.set({
    "vt:site:www.deepseek.com": {
      enabled: true, mode: "inline", direction: "cjk-mixed", showMn: false,
      mnHorizontal: false, inPlace: true, keepLayout: false,
      scale: 1, lineHeight: 2, serif: true,
    },
  }));
  await sleep(300);

  const page = await browser.newPage();
  await page.setViewport({ width: 1350, height: 768, deviceScaleFactor: 1 });
  page.on("pageerror", e => console.log("PAGEERR", e.message));
  await page.goto("https://www.deepseek.com/", { waitUntil: "networkidle2", timeout: 60000 });
  await sleep(3000);
  await page.screenshot({ path: path.join(__dirname, "output", "deepseek-before.png") }).catch(() => {});

  const info = await page.evaluate(() => {
    const layers = [...document.querySelectorAll(".vt-inplace-layer")];
    const hiddens = [...document.querySelectorAll(".vt-src-hidden")];
    return {
      count: layers.length,
      hiddenCount: hiddens.length,
      inplaceStyle: document.querySelectorAll("[data-vt-inplace]").length,
      wideLayers: layers.filter(l => l.getBoundingClientRect().width > 600).length,
      root: (() => { const r = document.getElementById("vt-inplace-root"); const cs = r && getComputedStyle(r); return cs ? { pos: cs.position, transform: cs.transform, parent: r.parentElement.tagName } : null; })(),
      layers: layers.slice(0, 40).map(l => {
        const r = l.getBoundingClientRect();
        const cs = getComputedStyle(l);
        const host = l.__vtHost;
        const hr = host ? host.getBoundingClientRect() : null;
        return {
          text: l.textContent.replace(/\s+/g, " ").trim().slice(0, 26),
          layer: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
          host: hr ? [Math.round(hr.left), Math.round(hr.top), Math.round(hr.width), Math.round(hr.height)] : null,
          shift: hr ? [Math.round(r.left - hr.left), Math.round(r.top - hr.top)] : null,
          cssW: cs.width, cssH: cs.height, maxH: cs.maxHeight, wm: cs.writingMode,
          scrollW: l.scrollWidth, scrollH: l.scrollHeight,
          vars: ["--vt-layer-x", "--vt-layer-y", "--vt-layer-w", "--vt-layer-h"].map(v => l.style.getPropertyValue(v)),
        };
      }),
    };
  });
  require("fs").writeFileSync(path.join(__dirname, "output", "deepseek-probe.json"), JSON.stringify(info, null, 2));
  console.log("COUNT", info.count, "HIDDEN", info.hiddenCount, "ROOT", JSON.stringify(info.root));
  console.log("SHIFTS", info.layers.map(l => l.shift && l.shift.join(",")).join(" | "));
  console.log("SAMPLE", JSON.stringify(info.layers.slice(0, 12), null, 1));

  await page.screenshot({ path: path.join(__dirname, "output", "deepseek-after.png") }).catch(() => {});
  await browser.close();
})();

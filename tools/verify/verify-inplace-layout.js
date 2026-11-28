/* v4.10.0：原位显示 —— 竖排文字落在源文字位置，页面布局/滚动位置零改动 */
const path = require("path"), fs = require("fs"), http = require("http"), puppeteer = require("puppeteer");
const EXT = path.resolve(__dirname, "..", "..", "extension");
const EDGE = process.env.CHROME_PATH || "C://Program Files (x86)//Microsoft//Edge//Application//msedge.exe";
const SHOTS = path.join(__dirname, "output", "inplace"); fs.mkdirSync(SHOTS, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => process.stdout.write("[inplace] " + a.join(" ") + "\n");
const MOCK_PORT = 8174, PAGE_PORT = 8173, MOCK = `http://127.0.0.1:${MOCK_PORT}`;
const MN = "ᠮᠣᠩᠭᠣᠯ ᠪᠢᠴᠢᠭ";
const ZH = "从回鹘文到屏幕：传统蒙古文为什么必须竖着写";
let browserRef = null;

const mock = http.createServer((req, res) => {
  const cors = {
    "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*",
    "Access-Control-Allow-Methods": "POST,GET,OPTIONS",
    "Content-Type": "application/json; charset=utf-8",
  };
  if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
  let body = "";
  req.on("data", d => (body += d));
  req.on("end", () => {
    if (req.url === "/prod-api/member/member/translate") {
      res.writeHead(200, cors);
      return res.end(JSON.stringify({ code: 200, msg: "success", data: MN }));
    }
    res.writeHead(404, cors); res.end(JSON.stringify({ code: 404, msg: "not found" }));
  });
});

const pages = http.createServer((q, r) => {
  const p = path.join(EXT, decodeURIComponent(q.url.split("?")[0]));
  fs.readFile(p, (e, d) => {
    if (e) return r.writeHead(404).end("nf");
    r.writeHead(200, { "Content-Type": p.endsWith(".css") ? "text/css" : p.endsWith(".js") ? "text/javascript" : "text/html; charset=utf-8" });
    r.end(d);
  });
});

async function shoot(p, name) {
  try { await p.screenshot({ path: path.join(SHOTS, name) }); log("shot", name); }
  catch (e) { log("shot", name, "skip", e.message); }
}

const snapshot = () => ({
  y: window.scrollY,
  x: window.scrollX,
  h: document.body.scrollHeight,
  w: document.body.scrollWidth,
  rects: [...document.querySelectorAll("h1,#top,article p,aside li")].slice(0, 8).map(el => {
    const r = el.getBoundingClientRect();
    return { top: Math.round(r.top), left: Math.round(r.left), w: Math.round(r.width), h: Math.round(r.height) };
  }),
});

const diff = (a, b) => ({
  scrollY: b.y - a.y,
  scrollX: b.x - a.x,
  height: b.h - a.h,
  width: b.w - a.w,
  rectShift: Math.max.apply(null, a.rects.map((r, i) => {
    const q = b.rects[i] || r;
    return Math.max(Math.abs(r.top - q.top), Math.abs(r.left - q.left), Math.abs(r.w - q.w), Math.abs(r.h - q.h));
  }).concat([0])),
});

(async () => {
  await new Promise(r => mock.listen(MOCK_PORT, "127.0.0.1", r));
  await new Promise(r => pages.listen(PAGE_PORT, r));

  const b = await puppeteer.launch({
    executablePath: EDGE, headless: "new",
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, "--no-first-run", "--no-sandbox"],
    defaultViewport: { width: 1360, height: 860 },
  });
  let sw = null;
  for (let i = 0; i < 40 && !sw; i++) { sw = b.targets().find(t => t.type() === "service_worker"); if (!sw) await sleep(250); }
  browserRef = b;
  const id = sw.url().split("/")[2]; log("ext", id);

  const ext = await b.newPage();
  await ext.goto(`chrome-extension://${id}/popup.html`, { waitUntil: "load" });
  await ext.evaluate(() => new Promise(r => chrome.storage.local.clear(() => chrome.storage.sync.clear(() => r()))));
  const t0 = Date.now();
  await ext.evaluate(async ({ mockUrl, zh, mn, t0 }) => {
    await chrome.storage.local.set({
      "vt:site:localhost": {
        enabled: true, mode: "inline", direction: "cjk-mixed", showMn: false,
        mnHorizontal: false, inPlace: true, keepLayout: false,
        scale: 1, lineHeight: 2, serif: true,
      },
      "vt:glossary": {
        version: 1, updatedAt: t0,
        entries: [{ id: "seed-1", zh, mn, source: "manual", updatedAt: t0 }],
      },
      "vt:nmg.api": { token: "", endpoint: mockUrl, source: "cookie", at: t0, verified: false, verifyMsg: "", loginTabAt: 0 },
    });
    await chrome.cookies.set({ url: mockUrl + "/", name: "Admin-Token", value: "cookie-token-inplace" });
  }, { mockUrl: MOCK, zh: ZH, mn: MN, t0 });
  await sleep(300);

  const page = await b.newPage();
  page.on("pageerror", e => log("PAGEERR", e.message));
  page.setDefaultTimeout(20000);
  await page.goto(`http://localhost:${PAGE_PORT}/test/article-demo.html`, { waitUntil: "load" });
  await page.evaluate(() => window.scrollTo(0, 600));
  await sleep(500);
  const before = await page.evaluate(snapshot);
  log("0) 开启前:", JSON.stringify({ y: before.y, h: before.h, w: before.w }));

  const send = state => ext.evaluate(async ({ state }) => {
    const ts = await chrome.tabs.query({});
    await Promise.all(ts.map(t => chrome.tabs.sendMessage(t.id, { type: "VT_SET", state }).catch(() => {})));
  }, { state });

  await page.bringToFront();
  await sleep(1600);

  const snap1 = await page.evaluate(snapshot);
  const r1 = Object.assign(snap1, await page.evaluate(() => {
    const layers = [...document.querySelectorAll(".vt-inplace-layer")];
    const hosts = [...document.querySelectorAll("[data-vt-inplace]")];
    const c0 = layers[0] ? getComputedStyle(layers[0]) : null;
    return {
      layers: layers.length,
      hosts: hosts.length,
      oldInline: document.querySelectorAll(".vt-inline").length,
      mode: c0 ? c0.writingMode : "",
      pos: c0 ? c0.position : "",
      hiddenFill: hosts[0] ? getComputedStyle(hosts[0]).webkitTextFillColor : "",
      layerText: layers[0] ? layers[0].textContent.slice(0, 12) : "",
      root: !!document.getElementById("vt-inplace-root"),
    };
  }));
  const d1 = diff(before, r1);
  log("1) 原位显示:", JSON.stringify({ layers: r1.layers, hosts: r1.hosts, oldInline: r1.oldInline, mode: r1.mode, pos: r1.pos, root: r1.root }));
  log("   布局差异:", JSON.stringify(d1));

  if (r1.layers < 10) throw new Error("没有生成足够的原位覆盖层");
  if (r1.oldInline !== 0) throw new Error("仍走了会改布局的就地竖排路径");
  if (r1.mode !== "vertical-rl") throw new Error("覆盖层没有竖排");
  if (r1.pos !== "absolute") throw new Error("覆盖层不在文档流之外");
  if (!r1.root) throw new Error("缺少独立覆盖层容器");
  if (!/transparent|rgba\(0, 0, 0, 0\)/.test(r1.hiddenFill)) throw new Error("原文没有透明占位");
  if (Math.abs(d1.scrollY) > 2) throw new Error("视口被提上去了：" + d1.scrollY + "px");
  if (Math.abs(d1.height) > 2) throw new Error("页面高度被改变：" + d1.height + "px");
  if (d1.rectShift > 2) throw new Error("原元素位置被改变：" + d1.rectShift + "px");
  await shoot(page, "r01-原位竖排-页面不跳动.png");

  /* 打开「页面显示蒙古文」：词库命中的那条应立刻变成蒙文，布局仍然不动 */
  await send({
    enabled: true, mode: "inline", direction: "mongolian", showMn: true,
    mnHorizontal: false, inPlace: true, keepLayout: false,
    scale: 1, lineHeight: 2, serif: true,
  });
  await page.bringToFront();
  await sleep(1800);
  const r2 = Object.assign(await page.evaluate(snapshot), await page.evaluate(() => ({
    mnLayers: [...document.querySelectorAll(".vt-inplace-layer.vt-mn-text")].length,
    mnText: [...document.querySelectorAll(".vt-inplace-layer.vt-mn-text")].map(e => e.textContent).find(t => t.includes("ᠮᠣᠩᠭᠣᠯ")) || "",
    lead: [...document.querySelectorAll(".vt-inplace-layer.vt-mn-text")].filter(e => e.textContent.startsWith("\u202f")).length,
    zhLayers: [...document.querySelectorAll(".vt-inplace-layer")].filter(e => /[\u4e00-\u9fff]/.test(e.textContent)).length,
    zhSample: [...document.querySelectorAll(".vt-inplace-layer")].filter(e => /[\u4e00-\u9fff]/.test(e.textContent)).slice(0, 3).map(e => e.textContent.slice(0, 18)),
  })));
  const d2 = diff(before, r2);
  log("2) 换成蒙古文:", JSON.stringify({ mnLayers: r2.mnLayers, lead: r2.lead, zhLayers: r2.zhLayers, zhSample: r2.zhSample, mnText: r2.mnText.slice(0, 14), d: d2 }));
  if (!r2.mnLayers || !r2.mnText) throw new Error("词库命中的蒙古文没有显示出来");
  if (!r2.lead) throw new Error("蒙文前面缺少 U+202F 前导窄空格");
  if (Math.abs(d2.scrollY) > 2 || Math.abs(d2.height) > 2 || d2.rectShift > 2) throw new Error("换成蒙古文后页面发生跳动");
  await shoot(page, "r02-原位蒙古文-页面不跳动.png");

  /* 动态新增文字块：应自动补一层覆盖，且不挤动页面 */
  const dynBefore = await page.evaluate(snapshot);
  const dynLayersBefore = await page.evaluate(() => document.querySelectorAll(".vt-inplace-layer").length);
  await page.evaluate(() => {
    const p = document.createElement("p");
    p.id = "vt-dyn";
    p.textContent = "这是后来插入的一段测试文字，用来验证动态元素也能在原位显示。";
    document.querySelector("article").appendChild(p);
  });
  await sleep(900);
  const r3 = Object.assign(await page.evaluate(snapshot), await page.evaluate(() => ({
    layers: document.querySelectorAll(".vt-inplace-layer").length,
    dynHidden: document.querySelectorAll("#vt-dyn[data-vt-inplace]").length,
  })));
  log("3) 动态新增:", JSON.stringify({ addedLayers: r3.layers - dynLayersBefore, hidden: r3.dynHidden, height: r3.h - dynBefore.h }));
  if (r3.layers <= dynLayersBefore || !r3.dynHidden) throw new Error("动态新增的文字没有被原位覆盖");
  await shoot(page, "r03-动态新增原位显示.png");

  /* 关掉扩展：覆盖层清空，原文全部恢复可见 */
  await send({
    enabled: false, mode: "inline", direction: "cjk-mixed", showMn: false,
    mnHorizontal: false, inPlace: true, keepLayout: false,
    scale: 1, lineHeight: 2, serif: true,
  });
  await page.bringToFront();
  await sleep(900);
  const r4b = await page.evaluate((zh) => ({
    layers: document.querySelectorAll(".vt-inplace-layer").length,
    hidden: document.querySelectorAll("[data-vt-inplace]").length,
    h1: document.querySelector("h1") ? document.querySelector("h1").textContent.trim() : "",
    ok: document.querySelector("h1") ? document.querySelector("h1").textContent.trim() === zh : false,
  }), ZH);
  log("4) 关闭后:", JSON.stringify(r4b));
  if (r4b.layers !== 0 || r4b.hidden !== 0) throw new Error("关闭后还残留覆盖层或透明占位");
  if (!r4b.ok) throw new Error("关闭后原文没有恢复");

  await b.close(); mock.close(); pages.close(); log("done");
})().catch(e => {
  log("ERR", e.stack || e.message);
  (async () => { try { if (browserRef) await browserRef.close(); } catch (x) {} })();
  mock.close(); pages.close();
});

/* 第二十一轮：页面显示蒙古文（把竖起来的汉字替换成蒙古文） */
const path = require("path"), fs = require("fs"), http = require("http"), puppeteer = require("puppeteer");
const EXT = path.resolve(__dirname, "..", "..", "extension");
const EDGE = process.env.CHROME_PATH || "C://Program Files (x86)//Microsoft//Edge//Application//msedge.exe";
const SHOTS = path.join(__dirname, "output", "e2e"); fs.mkdirSync(SHOTS, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => process.stdout.write("[v21] " + a.join(" ") + "\n");
const MOCK_PORT = 8162, PAGE_PORT = 8161, MOCK = `http://127.0.0.1:${MOCK_PORT}`;
const MN = "ᠮᠣᠩᠭᠣᠯ ᠪᠢᠴᠢᠭ";
const MN2 = "ᠰᠢᠪᠡᠭᠡᠯᠡᠬᠦ";
const requests = [];
let browserRef = null;

const mock = http.createServer((req, res) => {
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "*",
    "Access-Control-Allow-Methods": "POST,GET,OPTIONS",
    "Content-Type": "application/json; charset=utf-8",
  };
  if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
  if (req.url === "/__log") { res.writeHead(200, cors); return res.end(JSON.stringify(requests)); }
  let body = "";
  req.on("data", d => (body += d));
  req.on("end", () => {
    let payload = {};
    try { payload = JSON.parse(body || "{}"); } catch (e) {}
    requests.push({ url: req.url, input: payload.inputStr || "", token: (req.headers["x-token"] || "").slice(0, 16) });
    if (req.url === "/prod-api/member/member/translate") {
      res.writeHead(200, cors);
      return res.end(JSON.stringify({ code: 200, msg: "success", data: MN + " · " + (payload.inputStr || "") }));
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
  try {
    await Promise.race([p.screenshot({ path: path.join(SHOTS, name) }), sleep(8000).then(() => { throw new Error("timeout"); })]);
    log("shot", name, "ok");
  } catch (e) { log("shot", name, "skip", e.message); }
}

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
  const id = sw.url().split("/")[2]; log("ext", id, "| mock", MOCK);

  const ext = await b.newPage();
  await ext.goto(`chrome-extension://${id}/popup.html`, { waitUntil: "load" });
  await ext.evaluate(() => { chrome.storage.local.clear(); chrome.storage.sync.clear(); });
  const t0 = Date.now();
  await ext.evaluate(({ mockUrl, mn, mn2, t0 }) => {
    chrome.storage.local.set({
      "vt:site:localhost": { enabled: false, mode: "inline", direction: "cjk-mixed", inPlace: false, showMn: false, scale: 1, lineHeight: 2, serif: true },
      "vt:glossary": { version: 1, updatedAt: t0, entries: [
        { id: "a", zh: "弹幕列表", mn, source: "machine", updatedAt: t0 },
        { id: "b", zh: "正片", mn: mn2, source: "machine", updatedAt: t0 },
        { id: "c", zh: "TV版", mn: "", source: "extract", updatedAt: t0 },
      ] },
      "vt:nmg.api": { token: "", endpoint: mockUrl, source: "cookie", at: t0, verified: false, verifyMsg: "", loginTabAt: 0 },
    });
    return chrome.cookies.set({ url: mockUrl + "/", name: "Admin-Token", value: "cookie-token-4567" });
  }, { mockUrl: MOCK, mn: MN, mn2: MN2, t0 });
  await sleep(400);

  const page = await b.newPage();
  page.setDefaultTimeout(15000);
  await page.goto(`http://localhost:${PAGE_PORT}/test/ui-demo.html`, { waitUntil: "load" });
  await sleep(900);
  await page.bringToFront();
  await ext.reload({ waitUntil: "load" });
  await sleep(600);

  const bg = m => ext.evaluate(x => new Promise(r => chrome.runtime.sendMessage(x, y => r(y || null))), m);
  const glossary = () => ext.evaluate(() => new Promise(r => chrome.storage.local.get(["vt:glossary"], x => r((x["vt:glossary"] || { entries: [] }).entries))));

  /* --- 1. popup 一键开启页面蒙古文 --- */
  await ext.evaluate(() => document.getElementById("mnToggle").click());
  await sleep(2600);
  let r1 = await page.evaluate(() => ({
    marked: document.querySelectorAll(".vt-inline.vt-mn-text").length,
    inline: document.querySelectorAll(".vt-inline").length,
    originalLeft: document.body.innerText.includes("弹幕列表"),
    sample: [...document.querySelectorAll(".vt-inline.vt-mn-text")].slice(0, 4).map(e => e.textContent),
    mode: [...document.querySelectorAll(".vt-inline.vt-mn-text")][0]
      ? getComputedStyle([...document.querySelectorAll(".vt-inline.vt-mn-text")][0]).writingMode : "",
  }));
  log("1) 开启后:", JSON.stringify(r1));
  log("   API 状态:", (await bg({ type: "NMG_STATUS" })).connected ? "已接入" : "未接入");
  const gl1 = await glossary();
  log("   词库:", JSON.stringify(gl1.map(e => [e.zh, e.mn ? "有译文" : "待译", e.source])));
  await shoot(page, "r01-页面汉字替换成蒙古文.png");
  try { await ext.bringToFront(); await shoot(ext, "r02-popup-开关.png"); } catch (e) {}

  /* --- 2. 关掉开关，必须原样还回汉字 --- */
  await page.bringToFront();
  await ext.evaluate(() => document.getElementById("mnToggle").click());
  await sleep(600);
  r1 = await page.evaluate(() => ({
    marked: document.querySelectorAll(".vt-mn-text").length,
    originalBack: document.body.innerText.includes("弹幕列表") && document.body.innerText.includes("正片"),
    inline: document.querySelectorAll(".vt-inline").length,
  }));
  log("2) 关闭后:", JSON.stringify(r1));

  /* --- 3. 再开 + 动态插入新文字块，也要换成蒙古文 --- */
  await ext.evaluate(() => document.getElementById("mnToggle").click());
  await sleep(1200);
  await page.evaluate(() => {
    const d = document.createElement("div");
    d.id = "vt-dyn-check";
    d.textContent = "弹幕列表";
    d.style.cssText = "width:200px;height:80px;padding:6px";
    document.body.appendChild(d);
  });
  await sleep(1200);
  log("3) 动态新块:", JSON.stringify(await page.evaluate(() => {
    const e = document.getElementById("vt-dyn-check");
    return { text: e.textContent, replaced: e.classList.contains("vt-mn-text"), vertical: e.classList.contains("vt-inline") };
  })));

  /* --- 4. 阅读浮层：自动整篇替换，不用点「译成蒙古文」 --- */
  const edit = s => ext.evaluate(async ({ state }) => {
    const ts = await chrome.tabs.query({});
    await Promise.all(ts.map(t => chrome.tabs.sendMessage(t.id, { type: "VT_SET", state }).catch(() => {})));
  }, { state: s });
  await page.goto(`http://localhost:${PAGE_PORT}/test/article-demo.html`, { waitUntil: "load" });
  await sleep(700);
  await edit({ enabled: true, mode: "auto", direction: "mongolian", inPlace: false, showMn: true, scale: 1, lineHeight: 2, serif: true });
  await sleep(3200);
  log("   方向变量:", JSON.stringify(await page.evaluate(() => ({
    wm: getComputedStyle(document.querySelector(".vt-reader-body")).writingMode,
    root: getComputedStyle(document.documentElement).getPropertyValue("--vt-writing-mode"),
    scrollLeft: document.querySelector(".vt-reader").scrollLeft,
  }))));
  log("4) 阅读浮层:", JSON.stringify(await page.evaluate(() => {
    const body = document.querySelector(".vt-reader-body");
    if (!body) return { reader: false };
    const ps = [...body.querySelectorAll("p")];
    return {
      reader: true,
      blocks: ps.length,
      withSrc: ps.filter(p => p.dataset.vtSrc).length,
      mn: ps.filter(p => p.textContent.includes("ᠮᠣᠩᠭᠣᠯ")).length,
      sample: ps.slice(0, 2).map(p => p.textContent.slice(0, 40)),
    };
  })));
  await shoot(page, "r03-阅读浮层自动蒙文.png");

  /* --- 5. 文字列表：自动显示译文 --- */
  await edit({ enabled: true, mode: "list", direction: "mongolian", inPlace: false, showMn: true, scale: 1, lineHeight: 2, serif: true });
  await sleep(1400);
  log("5) 文字列表:", JSON.stringify(await page.evaluate(() => ({
    list: !!document.querySelector(".vt-list"),
    shown: document.querySelector(".vt-list")?.classList.contains("show-mn"),
    cols: document.querySelectorAll(".vt-list-mn").length,
    withMn: [...document.querySelectorAll(".vt-list-mn")].filter(e => e.textContent.trim()).length,
  }))));
  await shoot(page, "r04-文字列表带译文.png");

  /* --- 6. mock 请求：确有待译条目走了 API --- */
  const rl = await (await fetch(`http://127.0.0.1:${MOCK_PORT}/__log`)).json();
  log("6) mock 请求数:", rl.length, "翻译输入:", JSON.stringify(rl.filter(x => x.url.includes("/translate")).map(x => x.input).slice(0, 8)));
  log("   token:", rl[0] ? rl[0].token : "none");

  await b.close(); mock.close(); pages.close(); log("done");
})().catch(e => {
  log("ERR", e.stack || e.message);
  (async () => { try { if (browserRef) await browserRef.close(); } catch (x) {} })();
  mock.close(); pages.close();
});

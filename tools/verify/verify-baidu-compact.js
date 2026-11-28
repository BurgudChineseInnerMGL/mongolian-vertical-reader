/* v4.7.1：百度首页 / 搜索结果页紧凑布局 + placeholder 蒙古文替换 */
const path = require("path"), fs = require("fs"), http = require("http"), puppeteer = require("puppeteer");
const EXT = path.resolve(__dirname, "..", "..", "extension");
const EDGE = process.env.CHROME_PATH || "C://Program Files (x86)//Microsoft//Edge//Application//msedge.exe";
const SHOTS = path.join(__dirname, "output", "e23"); fs.mkdirSync(SHOTS, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => process.stdout.write("[v23] " + a.join(" ") + "\n");
const MOCK_PORT = 8166, PAGE_PORT = 8165, MOCK = `http://127.0.0.1:${MOCK_PORT}`;
const MN = "ᠮᠣᠩᠭᠣᠯ ᠪᠢᠴᠢᠭ";
let browserRef = null;

const mock = http.createServer((req, res) => {
  const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "POST,GET,OPTIONS", "Content-Type": "application/json; charset=utf-8" };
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
  let rel = decodeURIComponent(q.url.split("?")[0]);
  if (rel === "/") rel = "/test/baidu-home-demo.html";
  const p = path.join(EXT, rel);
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
  await ext.evaluate(() => new Promise(r => chrome.storage.local.clear(() => chrome.storage.sync.clear(() => r()))));
  const t0 = Date.now();
  await ext.evaluate(async ({ mockUrl, t0 }) => {
    await chrome.storage.local.set({
      "vt:site:localhost": { enabled: true, mode: "inline", direction: "mongolian", inPlace: false, showMn: true, keepLayout: true, scale: 1, lineHeight: 2, serif: true },
      "vt:glossary": { version: 1, updatedAt: t0, entries: [] },
      "vt:nmg.api": { token: "", endpoint: mockUrl, source: "cookie", at: t0, verified: false, verifyMsg: "", loginTabAt: 0 },
    });
    await chrome.cookies.set({ url: mockUrl + "/", name: "Admin-Token", value: "cookie-token-baidu" });
  }, { mockUrl: MOCK, t0 });
  await sleep(400);

  const page = await b.newPage();
  page.setDefaultTimeout(20000);

  /* --- 1. 百度首页：根路径应强制紧凑，placeholder 也要换蒙文 --- */
  await page.goto(`http://localhost:${PAGE_PORT}/`, { waitUntil: "load" });
  await sleep(4200);
  const r1 = await page.evaluate(() => {
    const block = document.querySelector(".vt-inline.vt-compact");
    const words = [...document.querySelectorAll(".vt-mn-word")];
    return {
      h: document.body.scrollHeight,
      compact: document.querySelectorAll(".vt-inline.vt-compact").length,
      vertical: document.querySelectorAll(".vt-inline:not(.vt-compact)").length,
      blockMode: block ? getComputedStyle(block).writingMode : "",
      wordMode: words[0] ? getComputedStyle(words[0]).writingMode : "",
      wordNoWrap: words[0] ? getComputedStyle(words[0]).whiteSpace : "",
      words: words.length,
      leadNbsp: words.filter(e => e.textContent.startsWith("\u202f")).length,
      placeholder: document.getElementById("kw").placeholder,
      chineseLeft: document.body.innerText.includes("黄奕发AI版人生剧本"),
      lockedH: [...document.querySelectorAll(".vt-inline.vt-compact")].filter(e => e.style.getPropertyValue("--vt-h")).length,
    };
  });
  log("1) 百度首页:", JSON.stringify(r1));
  if (r1.compact < 10) throw new Error("首页没有进入紧凑模式");
  if (r1.vertical !== 0 || r1.blockMode !== "horizontal-tb") throw new Error("原网页元素被改成了竖排");
  if (r1.wordMode !== "vertical-lr" || r1.wordNoWrap !== "nowrap") throw new Error("蒙古文词没有竖排或词内会折断");
  if (r1.lockedH !== 0) throw new Error("紧凑块仍锁死高度");
  if (r1.placeholder.replace(/\u202f/g, "") !== MN) throw new Error("placeholder 没有换成带窄空格的蒙古文");
  if (r1.words > 0 && r1.leadNbsp !== r1.words) throw new Error("蒙古文词前面缺少窄空格 U+202F");
  await shoot(page, "r01-百度首页紧凑布局.png");

  /* --- 2. 搜索结果页：带 wd 参数应强制紧凑 --- */
  await page.goto(`http://localhost:${PAGE_PORT}/test/baidu-demo.html?wd=111`, { waitUntil: "load" });
  await sleep(4200);
  const r2 = await page.evaluate(() => {
    const btn = document.querySelector(".s_btn");
    const w = btn ? btn.querySelector(".vt-mn-word") : null;
    return {
      compact: document.querySelectorAll(".vt-inline.vt-compact").length,
      vertical: document.querySelectorAll(".vt-inline:not(.vt-compact)").length,
      button: btn ? btn.textContent : "",
      buttonMode: btn ? getComputedStyle(btn).writingMode : "",
      buttonWordMode: w ? getComputedStyle(w).writingMode : "",
      h: document.body.scrollHeight,
    };
  });
  log("2) 搜索结果页:", JSON.stringify(r2));
  if (r2.compact < 10 || r2.vertical !== 0) throw new Error("搜索结果页没有进入紧凑模式");
  if (r2.buttonMode !== "horizontal-tb" || r2.buttonWordMode !== "vertical-lr") throw new Error("搜索按钮的蒙古文没有竖排");
  await shoot(page, "r02-搜索结果页紧凑布局.png");

  /* --- 3. 关掉页面显示蒙古文：占位文字与正文都应还原 --- */
  await page.bringToFront();
  await ext.reload({ waitUntil: "load" });
  await sleep(500);
  await ext.evaluate(() => document.getElementById("mnToggle").click());
  await page.bringToFront();
  await sleep(1800);
  const r3 = await page.evaluate(() => ({
    inputValue: document.querySelector(".s_ipt_wr input")?.value || "",
    chinese: document.body.innerText.includes("百度知道"),
    marked: document.querySelectorAll(".vt-mn-text,[data-vt-mn-ph]").length,
  }));
  log("3) 关闭显示蒙古文:", JSON.stringify(r3));
  if (r3.marked !== 0 || !r3.chinese) throw new Error("关闭后没有还原原文");

  await b.close(); mock.close(); pages.close(); log("done");
})().catch(e => {
  log("ERR", e.stack || e.message);
  (async () => { try { if (browserRef) await browserRef.close(); } catch (x) {} })();
  mock.close(); pages.close();
});

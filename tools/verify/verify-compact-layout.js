/* v4.7：卡片页保留原布局（只替换文字），文章页仍竖排 */
const path = require("path"), fs = require("fs"), http = require("http"), puppeteer = require("puppeteer");
const EXT = path.resolve(__dirname, "..", "..", "extension");
const EDGE = process.env.CHROME_PATH || "C://Program Files (x86)//Microsoft//Edge//Application//msedge.exe";
const SHOTS = path.join(__dirname, "output", "e22"); fs.mkdirSync(SHOTS, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => process.stdout.write("[v22] " + a.join(" ") + "\n");
const MOCK_PORT = 8164, PAGE_PORT = 8163, MOCK = `http://127.0.0.1:${MOCK_PORT}`;
const MN = "ᠮᠣᠩᠭᠣᠯ ᠪᠢᠴᠢᠭ";
let browserRef = null;

const mock = http.createServer((req, res) => {
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "*",
    "Access-Control-Allow-Methods": "POST,GET,OPTIONS",
    "Content-Type": "application/json; charset=utf-8",
  };
  if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
  let body = "";
  req.on("data", d => (body += d));
  req.on("end", () => {
    let payload = {};
    try { payload = JSON.parse(body || "{}"); } catch (e) {}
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
  await ext.evaluate(async ({ mockUrl, mn, t0 }) => {
    await chrome.storage.local.set({
      "vt:site:localhost": { enabled: true, mode: "inline", direction: "mongolian", inPlace: false, showMn: true, keepLayout: true, scale: 1, lineHeight: 2, serif: true },
      "vt:glossary": { version: 1, updatedAt: t0, entries: [] },
      "vt:nmg.api": { token: "", endpoint: mockUrl, source: "cookie", at: t0, verified: false, verifyMsg: "", loginTabAt: 0 },
    });
    await chrome.cookies.set({ url: mockUrl + "/", name: "Admin-Token", value: "cookie-token-7890" });
    return chrome.storage.local.get(["vt:site:localhost"]);
  }, { mockUrl: MOCK, mn: MN, t0 });
  await sleep(400);

  const page = await b.newPage();
  page.on("pageerror", e => log("PAGEERR", e.message));
  page.on("console", m => { if (m.text().startsWith("VTDBG") || m.type() === "error") log("CONSOLE", m.text()); });
  page.setDefaultTimeout(20000);
  await page.goto(`http://localhost:${PAGE_PORT}/test/bili-home-demo.html`, { waitUntil: "load" });
  await sleep(800);
  const before = await page.evaluate(() => ({ h: document.body.scrollHeight, w: document.body.scrollWidth }));
  log("0) 原始页面:", JSON.stringify(before));

  await page.bringToFront();
  await ext.reload({ waitUntil: "load" });
  await sleep(5200);

  const r1 = await page.evaluate(() => {
    const marked = [...document.querySelectorAll(".vt-inline.vt-compact.vt-mn-text")];
    const words = [...document.querySelectorAll(".vt-mn-word")];
    const w0 = words[0] ? getComputedStyle(words[0]) : null;
    return {
      h: document.body.scrollHeight,
      w: document.body.scrollWidth,
      compact: marked.length,
      inline: document.querySelectorAll(".vt-inline").length,
      verticalInline: document.querySelectorAll(".vt-inline:not(.vt-compact)").length,
      blockMode: marked[0] ? getComputedStyle(marked[0]).writingMode : "",
      wordMode: w0 ? w0.writingMode : "",
      wordNoWrap: w0 ? w0.whiteSpace : "",
      wordBreak: w0 ? w0.wordBreak : "",
      words: words.length,
      leadNbsp: words.filter(e => e.textContent.startsWith("\u202f")).length,
      clipped: marked.filter(e => getComputedStyle(e).overflow !== "visible").length,
      lockedH: marked.filter(e => e.style.getPropertyValue("--vt-h")).length,
      boxed: marked.filter(e => e.style.getPropertyValue("--vt-w")).length,
      chineseLeft: document.body.innerText.includes("用一个视频讲清楚蒙古文竖排"),
      sample: marked.slice(0, 3).map(e => e.textContent),
    };
  });
  log("1) 紧凑布局开启:", JSON.stringify(r1));
  log("   高度变化:", ((r1.h - before.h) / before.h * 100).toFixed(1) + "%");
  if (r1.compact < 20) throw new Error("紧凑模式没有覆盖卡片文字");
  if (r1.blockMode !== "horizontal-tb") throw new Error("原网页元素被改成了竖排，会影响封面/懒加载");
  if (r1.wordMode !== "vertical-lr") throw new Error("蒙古文词没有竖排");
  if (r1.wordNoWrap !== "nowrap" || r1.wordBreak !== "keep-all") throw new Error("蒙古文词内仍可能被折断");
  if (r1.words < r1.compact) throw new Error("没有生成词级竖列");
  if (r1.leadNbsp !== r1.words) throw new Error("蒙古文词前面缺少窄空格 U+202F");
  if (r1.clipped !== 0 || r1.lockedH !== 0) throw new Error("紧凑块仍在裁切或锁死高度");
  if (r1.w > before.w + 2) throw new Error("页面出现横向溢出");
  if (Math.abs(r1.h - before.h) / before.h > 0.75) throw new Error("卡片页被撑高过多（UI 自适应失控）");
  await shoot(page, "r01-卡片页保留原布局.png");
  try { await ext.bringToFront(); await shoot(ext, "r02-popup-保留原布局开关.png"); } catch (e) {}

  /* 关掉「保留原布局」：应该恢复所有文字竖排 */
  await ext.evaluate(() => document.getElementById("layoutToggle").click());
  await page.bringToFront(); // 后台标签的 requestAnimationFrame 会被浏览器节流
  await sleep(2200);
  const r2 = await page.evaluate(() => {
    const m = [...document.querySelectorAll(".vt-inline.vt-mn-text")];
    return {
      compact: document.querySelectorAll(".vt-compact").length,
      vertical: m.filter(e => getComputedStyle(e).writingMode === "vertical-lr").length,
      inline: document.querySelectorAll(".vt-inline").length,
      h: document.body.scrollHeight,
    };
  });
  log("2) 关闭保留原布局:", JSON.stringify(r2));
  if (r2.compact !== 0) throw new Error("关闭开关后仍有紧凑标记");
  if (r2.vertical < 10) throw new Error("关闭开关后没有恢复竖排");
  await shoot(page, "r03-关闭后恢复竖排.png");

  /* 文章页仍应使用阅读浮层 + 左起竖排 */
  const edit = s => ext.evaluate(async ({ state }) => {
    const ts = await chrome.tabs.query({});
    await Promise.all(ts.map(t => chrome.tabs.sendMessage(t.id, { type: "VT_SET", state }).catch(() => {})));
  }, { state: s });
  await page.goto(`http://localhost:${PAGE_PORT}/test/article-demo.html`, { waitUntil: "load" });
  await sleep(600);
  await edit({ enabled: true, mode: "auto", direction: "mongolian", inPlace: false, showMn: true, keepLayout: true, scale: 1, lineHeight: 2, serif: true });
  await sleep(3200);
  const r3 = await page.evaluate(() => {
    const body = document.querySelector(".vt-reader-body");
    if (!body) return { reader: false };
    const ps = [...body.querySelectorAll("p")];
    return {
      reader: true,
      blocks: ps.length,
      mn: ps.filter(p => p.textContent.includes("ᠮᠣᠩᠭᠣᠯ")).length,
      writingMode: getComputedStyle(body).writingMode,
      compact: document.querySelectorAll(".vt-compact").length,
    };
  });
  log("3) 文章页:", JSON.stringify(r3));
  if (!r3.reader || r3.compact !== 0 || r3.writingMode !== "vertical-lr") throw new Error("文章页没有保持竖排");

  await b.close(); mock.close(); pages.close(); log("done");
})().catch(e => {
  log("ERR", e.stack || e.message);
  (async () => { try { if (browserRef) await browserRef.close(); } catch (x) {} })();
  mock.close(); pages.close();
});

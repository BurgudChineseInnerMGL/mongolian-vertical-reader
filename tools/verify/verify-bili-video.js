/* v4.7.2：B 站播放页保留原布局，播放器 / 弹幕 / 控制条不参与替换 */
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
  await ext.evaluate(async ({ mockUrl, t0 }) => {
    await chrome.storage.local.set({
      "vt:site:localhost": { enabled: true, mode: "inline", direction: "mongolian", inPlace: false, showMn: true, keepLayout: true, scale: 1, lineHeight: 2, serif: true },
      "vt:glossary": { version: 1, updatedAt: t0, entries: [] },
      "vt:nmg.api": { token: "", endpoint: mockUrl, source: "cookie", at: t0, verified: false, verifyMsg: "", loginTabAt: 0 },
    });
    await chrome.cookies.set({ url: mockUrl + "/", name: "Admin-Token", value: "cookie-token-7890" });
  }, { mockUrl: MOCK, t0 });
  await sleep(400);

  const page = await b.newPage();
  page.on("pageerror", e => log("PAGEERR", e.message));
  page.on("console", m => { if (m.type() === "error") log("CONSOLE", m.text()); });
  page.setDefaultTimeout(20000);
  await page.goto(`http://localhost:${PAGE_PORT}/test/bili-video-demo.html`, { waitUntil: "load" });
  await sleep(800);
  const before = await page.evaluate(() => {
    const r = document.querySelector(".bpx-player").getBoundingClientRect();
    return {
      h: document.body.scrollHeight,
      w: document.body.scrollWidth,
      player: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
    };
  });
  log("0) 原始页面:", JSON.stringify(before));

  await page.bringToFront();
  await ext.reload({ waitUntil: "load" });
  await sleep(6500);
  await page.bringToFront();
  await sleep(600);

  const r1 = await page.evaluate(() => {
    const getRect = sel => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    };
    const marked = [...document.querySelectorAll(".vt-inline.vt-compact")];
    const words = [...document.querySelectorAll(".vt-mn-word")];
    const dm = [...document.querySelectorAll(".danmaku-item")];
    const title = document.querySelector(".video-info h1");
    const links = [...document.querySelectorAll(".bili-header a")];
    const nav = links[1];
    return {
      h: document.body.scrollHeight,
      w: document.body.scrollWidth,
      player: getRect(".bpx-player"),
      compact: marked.length,
      verticalInline: document.querySelectorAll(".vt-inline:not(.vt-compact)").length,
      boxed: marked.filter(e => e.style.getPropertyValue("--vt-w") && !e.style.getPropertyValue("--vt-h")).length,
      blockMode: marked[0] ? getComputedStyle(marked[0]).writingMode : "",
      wordMode: words[0] ? getComputedStyle(words[0]).writingMode : "",
      words: words.length,
      leadingNbsp: words.filter(e => e.textContent.startsWith("\u202f")).length,
      sample: marked.slice(0, 3).map(e => e.textContent),
      titleMn: !!(title && title.dataset.vtMnDone === "1" && !title.textContent.includes("致敬")),
      navMn: !!(nav && nav.dataset.vtMnDone === "1" && !nav.textContent.includes("首页")),
      danmakuMarked: dm.filter(e => e.closest(".vt-inline")).length,
      danmakuText: dm.map(e => e.textContent).join("|"),
      navFixedMarked: !!(nav && nav.classList.contains("vt-compact-fixed")),
    };
  });
  log("1) 播放页紧凑模式:", JSON.stringify(r1));

  if (r1.compact < 15) throw new Error("紧凑模式没有覆盖标题和推荐卡片文字");
  if (r1.verticalInline !== 0) throw new Error("有文字块脱离了紧凑模式");
  if (r1.blockMode !== "horizontal-tb") throw new Error("原网页元素被改成竖排，播放器外壳会受影响");
  if (r1.wordMode !== "vertical-lr") throw new Error("蒙古文词没有竖排");
  if (r1.boxed !== r1.compact) throw new Error("紧凑块没有保留原宽度或仍锁死高度");
  if (r1.words > 0 && r1.leadingNbsp !== r1.words) throw new Error("蒙古文词前面缺少窄空格 U+202F");
  // 推荐标题换成竖排词列后会适度长高（用户明确要求「适当调整 UI 大小」保证蒙文完整），
  // 真正要守住的是播放器本身的位置/尺寸，下面单独断言；整体页面高度只设一个宽松上限。
  if (Math.abs(r1.h - before.h) / before.h > 1.5) throw new Error("播放页被异常撑高");
  if (Math.abs(r1.player.y - before.player.y) > 2 || Math.abs(r1.player.h - before.player.h) > 2) {
    throw new Error("播放器位置或高度被改变");
  }
  if (!r1.titleMn || !r1.navMn) throw new Error("标题或固定导航没有换成蒙古文");
  if (!r1.navFixedMarked) throw new Error("固定导航没有进入紧凑替换");
  if (r1.danmakuMarked !== 0 || !r1.danmakuText.includes("致敬守护者")) {
    throw new Error("弹幕被误替换");
  }
  await shoot(page, "r01-播放页保留原布局.png");

  /* 关掉「保留原布局」后应恢复竖排，但播放器/弹幕仍受保护 */
  await ext.evaluate(() => document.getElementById("layoutToggle").click());
  await page.bringToFront();
  await sleep(2600);
  const r2 = await page.evaluate(() => ({
    compact: document.querySelectorAll(".vt-compact").length,
    vertical: [...document.querySelectorAll(".vt-inline.vt-mn-text")].filter(e => getComputedStyle(e).writingMode === "vertical-lr").length,
    danmakuMarked: [...document.querySelectorAll(".danmaku-item")].filter(e => e.closest(".vt-inline")).length,
    playerMarked: !!document.querySelector(".bpx-player.vt-inline"),
  }));
  log("2) 关闭保留原布局:", JSON.stringify(r2));
  if (r2.compact !== 0) throw new Error("关闭开关后仍有紧凑标记");
  if (r2.vertical < 10) throw new Error("关闭开关后没有恢复竖排");
  if (r2.danmakuMarked || r2.playerMarked) throw new Error("关闭开关后播放器/弹幕被竖排");
  await shoot(page, "r02-关闭后恢复竖排.png");

  await b.close(); mock.close(); pages.close(); log("done");
})().catch(e => {
  log("ERR", e.stack || e.message);
  (async () => { try { if (browserRef) await browserRef.close(); } catch (x) {} })();
  mock.close(); pages.close();
});

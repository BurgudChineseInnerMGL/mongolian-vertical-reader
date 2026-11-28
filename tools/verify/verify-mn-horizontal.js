/* v4.8.0：新增「蒙古文横向显示」开关 —— 默认竖排不变，开启后所有蒙文显示点横排 */
const path = require("path"), fs = require("fs"), http = require("http"), puppeteer = require("puppeteer");
const EXT = path.resolve(__dirname, "..", "..", "extension");
const EDGE = process.env.CHROME_PATH || "C://Program Files (x86)//Microsoft//Edge//Application//msedge.exe";
const SHOTS = path.join(__dirname, "output", "e25"); fs.mkdirSync(SHOTS, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => process.stdout.write("[v25] " + a.join(" ") + "\n");
const MOCK_PORT = 8181, PAGE_PORT = 8180, MOCK = `http://127.0.0.1:${MOCK_PORT}`;
const MN = "ᠮᠣᠩᠭᠣᠯ ᠪᠢᠴᠢᠭ ᠰᠢᠪᠡᠭᠡᠯᠡᠬᠦ";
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
    if (req.url === "/prod-api/member/member/translate") {
      res.writeHead(200, cors);
      return res.end(JSON.stringify({ code: 200, msg: "success", data: body.includes("传统蒙古文") ? "ᠥᠯᠡ ᠪᠦᠬᠡᠢ ᠮᠣᠩᠭᠣᠯ ᠪᠢᠴᠢᠭ ᠬᠡᠷᠡᠭᠯᠡᠨ᠎ᠡ" : MN }));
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
    await Promise.race([p.screenshot({ path: path.join(SHOTS, name), fullPage: false }), sleep(8000).then(() => { throw new Error("timeout"); })]);
    log("shot", name, "ok");
  } catch (e) { log("shot", name, "skip", e.message); }
}

const setState = (ext, state) => ext.evaluate(async (s) => {
  const ts = await chrome.tabs.query({});
  await Promise.all(ts.filter(t => (t.url || "").includes("mn-word-demo")).map(t => chrome.tabs.sendMessage(t.id, { type: "VT_SET", state: s }).catch(() => {})));
}, state);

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
      "vt:glossary": { version: 1, updatedAt: t0, entries: [] },
      "vt:nmg.api": { token: "", endpoint: mockUrl, source: "cookie", at: t0, verified: false, verifyMsg: "", loginTabAt: 0 },
    });
    await chrome.cookies.set({ url: mockUrl + "/", name: "Admin-Token", value: "cookie-token-4800" });
  }, { mockUrl: MOCK, t0 });
  await sleep(400);

  const page = await b.newPage();
  page.on("pageerror", e => log("PAGEERR", e.message));
  page.setDefaultTimeout(20000);
  await page.goto(`http://localhost:${PAGE_PORT}/test/mn-word-demo.html`, { waitUntil: "load" });
  await sleep(900);

  const snap = () => page.evaluate(() => {
    const words = [...document.querySelectorAll(".vt-mn-word")];
    const cs = e => getComputedStyle(e);
    return {
      rootClass: document.documentElement.classList.contains("vt-mn-h"),
      words: words.length,
      wordVertical: words.filter(e => cs(e).writingMode === "vertical-lr").length,
      wordHorizontal: words.filter(e => cs(e).writingMode === "horizontal-tb").length,
      wordLead: words.filter(e => e.textContent.startsWith("\u202f")).length,
      wordClipped: words.filter(e => e.scrollHeight > e.clientHeight + 2 || e.scrollWidth > e.clientWidth + 2).length,
      wordFont: words[0] ? parseFloat(cs(words[0]).fontSize) : 0,
      wordsMinH: [...document.querySelectorAll(".vt-mn-words")].filter(e => parseFloat(cs(e).minHeight) > 0).length,
      chineseLeft: document.body.innerText.includes("用一个视频讲清楚"),
      imgsLoaded: [...document.querySelectorAll("img.cover")].filter(i => i.complete && i.naturalWidth > 0).length,
      w: document.body.scrollWidth,
    };
  });

  const base = { enabled: true, mode: "inline", direction: "mongolian", inPlace: false, showMn: true, keepLayout: true, scale: 1, lineHeight: 2, serif: true };

  /* 1) 默认（mnHorizontal 关）：全部竖排，和 v4.7.4 行为一致 */
  await page.bringToFront();
  await setState(ext, { ...base, mnHorizontal: false });
  await sleep(5200);
  const r1 = await snap();
  log("1) 默认竖排:", JSON.stringify(r1));
  if (r1.rootClass) throw new Error("默认不该打开横向 class");
  if (r1.words < 20) throw new Error("没有生成词列");
  if (r1.wordVertical !== r1.words) throw new Error("默认模式下词列没有全部竖排");
  if (r1.wordLead !== r1.words) throw new Error("默认模式下词前缺窄空格");
  if (r1.chineseLeft) throw new Error("页面残留中文");
  await shoot(page, "r01-默认竖排.png");

  /* 2) 打开横向开关：词列全部横排、不再竖排撑高、内容不裁切、封面仍在 */
  await setState(ext, { ...base, mnHorizontal: true });
  await sleep(5200);
  const r2 = await snap();
  log("2) 横向显示:", JSON.stringify(r2));
  if (!r2.rootClass) throw new Error("横向开关没有写入根 class");
  if (r2.wordHorizontal !== r2.words) throw new Error("词列没有全部横排");
  if (r2.wordVertical !== 0) throw new Error("仍有竖排的蒙古文词");
  if (r2.wordsMinH !== 0) throw new Error("横排后仍保留竖排撑高");
  if (r2.wordClipped !== 0) throw new Error("横排后蒙古文被裁切");
  if (r2.wordLead !== r2.words) throw new Error("横排后词前窄空格丢失");
  if (r2.chineseLeft) throw new Error("横排后页面残留中文");
  if (r2.imgsLoaded !== r1.imgsLoaded) throw new Error("横排后封面加载被破坏");
  if (r2.w > r1.w + 2) throw new Error("横排后出现横向溢出");
  await shoot(page, "r02-横向显示.png");

  /* 3) 阅读浮层里的蒙文也要横排：单独打开有长正文的文章测试页 */
  const art = await b.newPage();
  art.on("pageerror", e => log("ART PAGEERR", e.message));
  await art.goto(`http://localhost:${PAGE_PORT}/test/article-demo.html`, { waitUntil: "load" });
  await sleep(900);
  await art.bringToFront();
  await ext.evaluate(async (s) => {
    const ts = await chrome.tabs.query({});
    await Promise.all(ts.filter(t => (t.url || "").includes("article-demo")).map(t => chrome.tabs.sendMessage(t.id, { type: "VT_SET", state: s }).catch(() => {})));
  }, { ...base, mode: "auto", mnHorizontal: true });
  await sleep(3600);
  const r3 = await art.evaluate(() => {
    const reader = document.querySelector(".vt-reader");
    const body = document.querySelector(".vt-reader-body");
    const cs = e => e ? getComputedStyle(e) : null;
    return {
      reader: !!reader,
      bodyMode: body ? cs(body).writingMode : "",
      bodyWidth: body ? Math.round(body.getBoundingClientRect().width) : 0,
      pMode: body && body.querySelector("p") ? cs(body.querySelector("p")).writingMode : "",
      rootClass: document.documentElement.classList.contains("vt-mn-h"),
    };
  });
  log("3) 阅读浮层横排:", JSON.stringify(r3));
  if (!r3.reader) throw new Error("文章页没有打开阅读浮层");
  if (!r3.rootClass) throw new Error("文章页横向 class 没生效");
  if (r3.bodyMode !== "horizontal-tb" || r3.pMode !== "horizontal-tb") throw new Error("阅读浮层蒙文没有横排");
  await shoot(art, "r03-阅读浮层横排.png");

  /* 4) 关掉横向开关：回到竖排，验证可逆（先切回页面并重新发送完整状态） */
  await page.bringToFront();
  await sleep(600);
  await setState(ext, { ...base, mnHorizontal: false });
  await sleep(6000);
  const r4 = await snap();
  log("4) 关闭横向恢复竖排:", JSON.stringify(r4));
  if (r4.rootClass) throw new Error("关闭后根 class 没清除");
  if (r4.words < 20) throw new Error("关闭横向后词列没有重新生成");
  if (r4.wordVertical !== r4.words) throw new Error("关闭横向后没有恢复竖排");
  if (r4.wordClipped !== 0) throw new Error("恢复竖排后有词被裁切");
  await shoot(page, "r04-恢复竖排.png");

  await b.close(); mock.close(); pages.close(); log("done");
})().catch(e => {
  log("ERR", e.stack || e.message);
  (async () => { try { if (browserRef) await browserRef.close(); } catch (x) {} })();
  mock.close(); pages.close();
  process.exitCode = 1;
});

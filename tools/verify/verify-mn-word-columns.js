/* v4.7.4：词级竖列 —— 原网页元素不竖排/不裁切，蒙古文只在空格处分词、词内不断开 */
const path = require("path"), fs = require("fs"), http = require("http"), puppeteer = require("puppeteer");
const EXT = path.resolve(__dirname, "..", "..", "extension");
const EDGE = process.env.CHROME_PATH || "C://Program Files (x86)//Microsoft//Edge//Application//msedge.exe";
const SHOTS = path.join(__dirname, "output", "e24"); fs.mkdirSync(SHOTS, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => process.stdout.write("[v24] " + a.join(" ") + "\n");
const MOCK_PORT = 8171, PAGE_PORT = 8170, MOCK = `http://127.0.0.1:${MOCK_PORT}`;
// 三个词：最后一个较长，用来验证「词内绝不被折断」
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
      "vt:site:localhost": { enabled: false, mode: "inline", direction: "mongolian", inPlace: false, showMn: true, keepLayout: true, scale: 1, lineHeight: 2, serif: true },
      "vt:glossary": { version: 1, updatedAt: t0, entries: [] },
      "vt:nmg.api": { token: "", endpoint: mockUrl, source: "cookie", at: t0, verified: false, verifyMsg: "", loginTabAt: 0 },
    });
    await chrome.cookies.set({ url: mockUrl + "/", name: "Admin-Token", value: "cookie-token-4720" });
  }, { mockUrl: MOCK, t0 });
  await sleep(400);

  const page = await b.newPage();
  page.on("pageerror", e => log("PAGEERR", e.message));
  page.setDefaultTimeout(20000);
  await page.goto(`http://localhost:${PAGE_PORT}/test/mn-word-demo.html`, { waitUntil: "load" });
  await sleep(900);

  const snap = () => page.evaluate(() => {
    const imgs = [...document.querySelectorAll("img.cover")];
    const r0 = imgs[0] ? imgs[0].getBoundingClientRect() : null;
    const marked = [...document.querySelectorAll(".vt-inline.vt-compact.vt-mn-text")];
    const words = [...document.querySelectorAll(".vt-mn-word")];
    const cs = e => getComputedStyle(e);
    return {
      h: document.body.scrollHeight,
      w: document.body.scrollWidth,
      imgs: imgs.length,
      imgsLoaded: imgs.filter(i => i.complete && i.naturalWidth > 0 && i.getBoundingClientRect().width > 0).length,
      firstCover: r0 ? { x: Math.round(r0.x), y: Math.round(r0.y), w: Math.round(r0.width), h: Math.round(r0.height) } : null,
      blocks: marked.length,
      blockHorizontal: marked.filter(e => cs(e).writingMode === "horizontal-tb").length,
      blockClipped: marked.filter(e => cs(e).overflow !== "visible").length,
      blockLockedH: marked.filter(e => e.style.getPropertyValue("--vt-h")).length,
      verticalBlocks: document.querySelectorAll(".vt-inline:not(.vt-compact)").length,
      words: words.length,
      wordVertical: words.filter(e => cs(e).writingMode === "vertical-lr").length,
      wordNoWrap: words.filter(e => cs(e).whiteSpace === "nowrap" && cs(e).wordBreak === "keep-all").length,
      wordLead: words.filter(e => e.textContent.startsWith("\u202f")).length,
      wordInnerSpace: words.filter(e => /\s/u.test(e.textContent.slice(1).replace(/\u202f/g, ""))).length,
      wordWrapped: words.filter(e => e.clientWidth > parseFloat(cs(e).fontSize) * 2 + 2).length,
      wordClipped: words.filter(e => e.scrollHeight > e.clientHeight + 2 || e.scrollWidth > e.clientWidth + 2).length,
      wordFont: words[0] ? parseFloat(cs(words[0]).fontSize) : 0,
      placeholder: document.getElementById("kw").placeholder,
      chineseLeft: document.body.innerText.includes("用一个视频讲清楚"),
      wordSample: words.slice(0, 3).map(e => e.textContent),
      minHeights: marked.slice(0, 3).map(e => e.style.getPropertyValue("--vt-compact-min-h")),
    };
  });

  const before = await snap();
  log("0) 原始页面:", JSON.stringify(before));
  if (before.imgsLoaded !== before.imgs) throw new Error("原始页面封面图没有全部加载");
  if (before.blocks !== 0) throw new Error("开关未开启却已处理文字");

  await page.bringToFront();
  await setState(ext, { enabled: true, mode: "inline", direction: "mongolian", inPlace: false, showMn: true, keepLayout: true, scale: 1, lineHeight: 2, serif: true });
  await sleep(5200);
  const r1 = await snap();
  log("1) 开启后:", JSON.stringify(r1));
  if (r1.blocks < 20) throw new Error("紧凑模式没有覆盖文字块");
  if (r1.verticalBlocks !== 0) throw new Error("有文字块脱离紧凑模式");
  if (r1.blockHorizontal !== r1.blocks) throw new Error("原网页元素被改成了竖排，会影响封面加载");
  if (r1.blockClipped !== 0 || r1.blockLockedH !== 0) throw new Error("文字块仍被裁切或锁死高度");
  if (r1.imgsLoaded !== before.imgsLoaded) throw new Error("开启后封面图加载被破坏");
  if (r1.firstCover.w !== before.firstCover.w || r1.firstCover.x !== before.firstCover.x) throw new Error("封面尺寸/位置被改变");
  if (r1.words < r1.blocks) throw new Error("没有生成词级竖列");
  if (r1.wordVertical !== r1.words) throw new Error("存在横躺的蒙古文");
  if (r1.wordNoWrap !== r1.words) throw new Error("词内仍可能被折断（nowrap/keep-all 未生效）");
  if (r1.wordLead !== r1.words) throw new Error("并非每个词前面都有窄空格 U+202F");
  if (r1.wordInnerSpace !== 0) throw new Error("词内混入了空格，说明在非空格处断开了");
  if (r1.wordWrapped !== 0) throw new Error("有词被折成多列（从中间断开）");
  if (r1.wordClipped !== 0) throw new Error("有词被裁切，显示不完整");
  if (!r1.placeholder.startsWith("\u202f")) throw new Error("placeholder 缺少前导窄空格");
  if (r1.chineseLeft) throw new Error("页面仍残留中文");
  if (r1.w > before.w + 2) throw new Error("页面出现横向溢出");
  if (!r1.minHeights.every(v => /px$/.test(v))) throw new Error("UI 没有按词列高度自适应放大");
  await shoot(page, "r01-词级竖列与原元素加载.png");

  /* 关掉「页面显示蒙古文」：词列容器要摘干净、原文要还回来、封面仍在 */
  await setState(ext, { enabled: true, mode: "inline", direction: "mongolian", inPlace: false, showMn: false, keepLayout: true, scale: 1, lineHeight: 2, serif: true });
  await sleep(1800);
  const r2 = await page.evaluate(() => ({
    words: document.querySelectorAll(".vt-mn-word").length,
    holders: document.querySelectorAll(".vt-mn-words").length,
    marked: document.querySelectorAll(".vt-mn-text").length,
    chineseBack: document.body.innerText.includes("用一个视频讲清楚"),
    imgsLoaded: [...document.querySelectorAll("img.cover")].filter(i => i.complete && i.naturalWidth > 0).length,
    minHeights: [...document.querySelectorAll(".vt-compact")].filter(e => e.style.getPropertyValue("--vt-compact-min-h")).length,
  }));
  log("2) 关闭显示蒙古文:", JSON.stringify(r2));
  if (r2.words || r2.holders || r2.marked || !r2.chineseBack) throw new Error("关闭后没有完整还原");
  if (r2.minHeights) throw new Error("关闭后仍残留 UI 放大样式");
  if (r2.imgsLoaded !== before.imgsLoaded) throw new Error("还原后封面丢失");
  await shoot(page, "r02-关闭后还原.png");

  /* 再开一次，确认不会把蒙文当成中文重复翻译 */
  await setState(ext, { enabled: true, mode: "inline", direction: "mongolian", inPlace: false, showMn: true, keepLayout: true, scale: 1, lineHeight: 2, serif: true });
  await sleep(4200);
  const r3 = await snap();
  log("3) 再次开启:", JSON.stringify(r3));
  if (r3.words < r1.words * 0.8) throw new Error("二次开启后词列没有恢复");
  if (!r3.placeholder.startsWith("\u202f")) throw new Error("二次开启后 placeholder 没换蒙文");
  if (r3.imgsLoaded !== before.imgsLoaded) throw new Error("二次开启后封面丢失");
  await shoot(page, "r03-二次开启.png");

  /* 蒙文列高：小 / 大 两档都要真的改变字号，且仍然不折断、不破坏图片 */
  const base = { enabled: true, mode: "inline", direction: "mongolian", inPlace: false, showMn: true, keepLayout: true, scale: 1, lineHeight: 2, serif: true };
  await setState(ext, { ...base, mnSize: "small" });
  await sleep(4200);
  const r4 = await snap();
  log("4) 紧凑档:", JSON.stringify({ wordFont: r4.wordFont, words: r4.words, imgsLoaded: r4.imgsLoaded, clipped: r4.wordClipped }));
  if (!(r4.wordFont < r3.wordFont)) throw new Error("紧凑档没有缩小蒙文字号");
  if (r4.wordWrapped || r4.wordClipped || r4.imgsLoaded !== before.imgsLoaded) throw new Error("紧凑档出现折断/裁切/封面丢失");
  await shoot(page, "r04-紧凑档.png");

  await setState(ext, { ...base, mnSize: "large" });
  await sleep(4200);
  const r5 = await snap();
  log("5) 宽松档:", JSON.stringify({ wordFont: r5.wordFont, words: r5.words, imgsLoaded: r5.imgsLoaded, clipped: r5.wordClipped }));
  if (!(r5.wordFont > r3.wordFont)) throw new Error("宽松档没有放大蒙文字号");
  if (r5.wordWrapped || r5.wordClipped || r5.imgsLoaded !== before.imgsLoaded) throw new Error("宽松档出现折断/裁切/封面丢失");
  await shoot(page, "r05-宽松档.png");

  await b.close(); mock.close(); pages.close(); log("done");
})().catch(e => {
  log("ERR", e.stack || e.message);
  (async () => { try { if (browserRef) await browserRef.close(); } catch (x) {} })();
  mock.close(); pages.close();
  process.exitCode = 1;
});

/* v4.9.0：统一词库 —— 翻译前查词库、译后回写、历史词库合并、重复与冲突裁决 */
const path = require("path"), fs = require("fs"), http = require("http"), puppeteer = require("puppeteer");
const EXT = path.resolve(__dirname, "..", "..", "extension");
const EDGE = process.env.CHROME_PATH || "C://Program Files (x86)//Microsoft//Edge//Application//msedge.exe";
const SHOTS = path.join(__dirname, "output", "e26"); fs.mkdirSync(SHOTS, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => process.stdout.write("[v26] " + a.join(" ") + "\n");
const MOCK_PORT = 8173, PAGE_PORT = 8172, MOCK = `http://127.0.0.1:${MOCK_PORT}`;

const MN_CACHED = "ᠬᠡᠷᠡᠭᠯᠡᠬᠦ";
const MN_MANUAL = "ᠮᠡᠳᠡᠬᠦ ᠪᠢᠴᠢᠭ";
const MN_CONFLICT = "ᠮᠠᠰᠢᠨ ᠪᠢᠴᠢᠭ";
const MN_EMPTY = "ᠪᠢᠴᠢᠭ ᠮᠥᠨ";
const MN_LEGACY = "ᠵᠢᠨᠵᠢᠯᠡᠬᠦ";
const MN_NEW = "ᠰᠢᠨᠵᠢᠯᠡᠬᠦ";
const REPLY = {
  "冬季森林里的那一刻": MN_CACHED,
  "我终于把它修好了": MN_CONFLICT,
  "今天也要好好吃饭": MN_NEW,
  "旧版词条": MN_LEGACY,
  "只有原文": MN_EMPTY,
};
const calls = {};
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
      let text = "";
      try { text = JSON.parse(body).inputStr || ""; } catch (e) {}
      calls[text] = (calls[text] || 0) + 1;
      res.writeHead(200, cors);
      return res.end(JSON.stringify({ code: 200, msg: "success", data: REPLY[text] || MN_NEW }));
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

(async () => {
  await new Promise(r => mock.listen(MOCK_PORT, "127.0.0.1", r));
  await new Promise(r => pages.listen(PAGE_PORT, r));
  const b = await puppeteer.launch({
    executablePath: EDGE, headless: "new",
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, "--no-first-run", "--no-sandbox"],
    defaultViewport: { width: 1200, height: 820 },
  });
  browserRef = b;
  let sw = null;
  for (let i = 0; i < 40 && !sw; i++) { sw = b.targets().find(t => t.type() === "service_worker"); if (!sw) await sleep(250); }
  const id = sw.url().split("/")[2]; log("ext", id, "| mock", MOCK);

  const ext = await b.newPage();
  await ext.goto(`chrome-extension://${id}/popup.html`, { waitUntil: "load" });
  await ext.evaluate(() => new Promise(r => chrome.storage.local.clear(() => chrome.storage.sync.clear(() => r()))));
  const t0 = Date.now();
  await ext.evaluate(async ({ mockUrl, t0 }) => {
    await chrome.storage.local.set({
      "vt:site:localhost": { enabled: false, mode: "inline", direction: "mongolian", inPlace: false, showMn: false, keepLayout: true, mnSize: "normal" },
      "vt:nmg.api": { token: "test-token", endpoint: mockUrl, source: "cookie", at: t0, verified: true, verifyMsg: "", loginTabAt: 0 },
      "vt:glossary": {
        version: 1, updatedAt: t0,
        entries: [
          { id: "a1", zh: "冬季森林里的那一刻", mn: "ᠬᠡᠷᠡᠭᠯᠡᠬᠦ", source: "manual", updatedAt: 100 },
          { id: "a2", zh: "我终于把它修好了", mn: "ᠮᠡᠳᠡᠬᠦ ᠪᠢᠴᠢᠭ", source: "manual", updatedAt: 100 },
          { id: "a3", zh: "我终于把它修好了 ", mn: "ᠮᠠᠰᠢᠨ ᠪᠢᠴᠢᠭ", source: "machine", updatedAt: 999 },
          { id: "a4", zh: "只有原文", mn: "", source: "extract", updatedAt: 100 },
          { id: "a5", zh: "只有原文", mn: "ᠪᠢᠴᠢᠭ ᠮᠥᠨ", source: "machine", updatedAt: 200 },
        ],
      },
      // 历史遗留词库：一个映射表、一个 entries 数组，都应并入统一词库
      "vt:dict": { "旧版词条": "ᠵᠢᠨᠵᠢᠯᠡᠬᠦ" },
      "vt:localGlossary": { version: 1, entries: [{ zh: "旧版词条", mn: "ᠬᠠᠭᠤᠴᠢᠨ", source: "import", updatedAt: 50 }] },
    });
  }, { mockUrl: MOCK, t0 });

  /* 1) 合并历史词库 + 去重 + 冲突裁决 */
  const mig = await ext.evaluate(() => new Promise(resolve =>
    chrome.runtime.sendMessage({ type: "VT_MIGRATE_GLOSSARY" }, resolve)));
  log("1) 词库合并:", JSON.stringify(mig));
  if (!mig.ok) throw new Error("迁移失败");
  if (!mig.removed.includes("vt:dict") || !mig.removed.includes("vt:localGlossary")) throw new Error("历史词库键没有删除");
  if (mig.after >= mig.before + 2) throw new Error("重复词条没有被合并");

  const merged = await ext.evaluate(() => new Promise(resolve =>
    chrome.storage.local.get(["vt:glossary", "vt:dict", "vt:localGlossary"], resolve)));
  const rows = merged["vt:glossary"].entries;
  const find = zh => rows.filter(e => e.zh.trim() === zh);
  const m1 = find("我终于把它修好了"), m2 = find("只有原文"), m3 = find("旧版词条");
  log("   合并后词条:", JSON.stringify(rows.map(e => [e.zh, e.mn, e.source])));
  if (m1.length !== 1 || m1[0].mn !== MN_MANUAL) throw new Error("人工译文被机器译文覆盖，或重复词条未合并");
  if (m2.length !== 1 || m2[0].mn !== MN_EMPTY) throw new Error("空译文覆盖了已有译文");
  if (m3.length !== 1 || m3[0].mn !== MN_LEGACY) throw new Error("历史词库没有并入统一词库");
  if (merged["vt:dict"] || merged["vt:localGlossary"]) throw new Error("旧词库键仍存在");

  /* 2) 打开页面：词库命中的不发请求，未命中的调接口并回写 */
  const page = await b.newPage();
  page.on("pageerror", e => log("PAGEERR", e.message));
  await page.goto(`http://localhost:${PAGE_PORT}/test/glossary-flow-demo.html`, { waitUntil: "load" });
  await sleep(700);
  await ext.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    await Promise.all(tabs.filter(t => (t.url || "").includes("glossary-flow-demo")).map(t =>
      chrome.tabs.sendMessage(t.id, { type: "VT_SET", state: {
        enabled: true, mode: "inline", direction: "mongolian", inPlace: false, showMn: true,
        keepLayout: true, mnSize: "normal", mnHorizontal: false,
      }}).catch(() => {})));
  });
  await sleep(4200);

  const dom = await page.evaluate(() => ({
    terms: [...document.querySelectorAll(".term")].map(e => e.textContent),
    chineseLeft: document.body.innerText.includes("冬季森林里的那一刻"),
  }));
  log("2) 页面文字:", JSON.stringify(dom.terms));
  log("   接口调用:", JSON.stringify(calls));
  if (calls["冬季森林里的那一刻"]) throw new Error("词库已命中却仍调用了翻译接口");
  if (calls["旧版词条"]) throw new Error("历史词库迁移来的词条没有复用");
  if (calls["我终于把它修好了"]) throw new Error("重复词条命中后仍调用了接口");
  if (!calls["今天也要好好吃饭"]) throw new Error("词库未命中时没有调用翻译接口");
  if (!dom.terms.some(t => t.includes(MN_CACHED))) throw new Error("词库译文没有显示在页面上");
  if (!dom.terms.some(t => t.includes(MN_LEGACY))) throw new Error("历史词库译文没有显示在页面上");
  if (!dom.terms.some(t => t.includes(MN_NEW))) throw new Error("新译文没有显示在页面上");

  const after = await ext.evaluate(() => new Promise(resolve => chrome.storage.local.get(["vt:glossary"], resolve)));
  const fresh = after["vt:glossary"].entries.find(e => e.zh.trim() === "今天也要好好吃饭");
  log("3) 新入库:", JSON.stringify(fresh));
  if (!fresh || !fresh.mn.includes(MN_NEW) || fresh.source !== "machine") throw new Error("新译文没有回写进统一词库");

  // 4) 二次加载：全部命中词库，不再发任何请求
  for (const k of Object.keys(calls)) delete calls[k];
  await page.reload({ waitUntil: "load" });
  await sleep(3800);
  const again = await page.evaluate(() => [...document.querySelectorAll(".term")].map(e => e.textContent));
  log("4) 二次加载调用:", JSON.stringify(calls), "| 文字:", JSON.stringify(again));
  if (Object.keys(calls).length) throw new Error("二次加载仍有翻译请求，词库复用失败");
  if (!again.some(t => t.includes(MN_NEW))) throw new Error("二次加载没有用上已入库的译文");

  try { await Promise.race([page.screenshot({ path: path.join(SHOTS, "r01-词库复用与回写.png") }), sleep(8000).then(() => { throw new Error("shot timeout"); })]); log("shot ok"); } catch (e) { log("shot skip", e.message); }

  await b.close();
  mock.close(); pages.close();
  log("done");
})().catch(async (e) => {
  log("ERR", e && e.stack || e);
  try { if (browserRef) await browserRef.close(); } catch (_) {}
  mock.close(); pages.close();
  process.exitCode = 1;
});

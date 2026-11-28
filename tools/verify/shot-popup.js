/* v4.6 popup 视觉快照：突出「页面显示蒙古文」开关 */
const path = require("path");
const fs = require("fs");
const puppeteer = require("puppeteer");
const EDGE = process.env.CHROME_PATH || "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const EXT = path.resolve(__dirname, "..", "..", "extension");
const OUT = path.resolve(__dirname, "output", "popup.png");
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const b = await puppeteer.launch({ executablePath: EDGE, headless: "new" });
  const p = await b.newPage();
  await p.setViewport({ width: 360, height: 960, deviceScaleFactor: 2 });
  const errs = [];
  p.on("pageerror", e => errs.push(e.message));
  await p.evaluateOnNewDocument(() => {
    const entries = Array.from({ length: 26 }, (_, i) => ({
      id: "e" + i, zh: "词条" + (i + 1), mn: i < 4 ? "ᠮᠣᠩᠭᠣᠯ" : "", updatedAt: Date.now(),
    }));
    window.chrome = {
      tabs: {
        query: async () => [{ id: 1 }],
        sendMessage: async () => ({
          ok: true, host: "www.bilibili.com",
          state: { enabled: true, mode: "auto", direction: "mongolian", inPlace: false, showMn: true, scale: 1, lineHeight: 2, serif: true },
        }),
      },
      runtime: {
        sendMessage: (msg, cb) => {
          const res = msg && msg.type === "NMG_STATUS"
            ? { ok: true, connected: true, verified: true, masked: "••••8899", source: "cookie",
                endpoint: "https://ai.nmgoyun.com", at: Date.now(), verifyMsg: "接口实测通过" }
            : { ok: true };
          if (typeof cb === "function") return cb(res);
          return Promise.resolve(res);
        },
        onMessage: { addListener: () => {} },
      },
      storage: {
        local: {
          get: (keys, cb) => cb({ "vt:glossary": { version: 1, entries }, "vt:prefs": { selectionTranslate: true } }),
          set: () => {},
        },
        onChanged: { addListener: () => {} },
      },
    };
  });
  await p.goto("file:///" + path.join(EXT, "popup.html").replace(/\\/g, "/"), { waitUntil: "load" });
  await sleep(700);
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  await p.screenshot({ path: OUT });
  console.log("popup errors:", errs);
  await b.close();
})().catch(e => console.log("ERR", e.message));

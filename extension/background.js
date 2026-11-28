/* 竖排阅读 · service worker
   1) 角标 + 快捷键
   2) 一键接入 API：自动读取/保存登录凭证、实测接口、Cookie 变化自动接入
   3) 奥云 AI 翻译通道 + 词库同步
*/

const NMG_HOST = "https://ai.nmgoyun.com";
const NMG_APP_KEY = "0076debe40f74eae84c9dff4dd9babee";
const NMG_TOKEN_COOKIE = "Admin-Token";

/* ---------------------------- MD5 ---------------------------- */
/* 接口签名用：sign = md5("appKey=xxx&nonce=xxx&timestamp=xxx") */

const MD5 = (() => {
  const S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4,
    11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6,
    10, 15, 21,
  ];
  const K = new Uint32Array(64);
  for (let i = 0; i < 64; i++) {
    K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296);
  }

  const add = (a, b) => (a + b) >>> 0;
  const rotl = (x, c) => ((x << c) | (x >>> (32 - c))) >>> 0;

  function toUtf8Bytes(str) {
    const out = [];
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0xd800 || c >= 0xe000) {
        out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      } else {
        i++;
        const cc = 0x10000 + (((c & 0x3ff) << 10) | (str.charCodeAt(i) & 0x3ff));
        out.push(
          0xf0 | (cc >> 18),
          0x80 | ((cc >> 12) & 63),
          0x80 | ((cc >> 6) & 63),
          0x80 | (cc & 63)
        );
      }
    }
    return out;
  }

  // MD5 的摘要按小端字节序拼接，这里必须逐字节输出，不能直接转十六进制
  const hex = (n) => {
    let out = "";
    for (let i = 0; i < 4; i++) {
      out += ((n >>> (8 * i)) & 0xff).toString(16).padStart(2, "0");
    }
    return out;
  };

  return function md5(str) {
    const bytes = toUtf8Bytes(String(str));
    const bitLen = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    for (let i = 0; i < 8; i++) bytes.push((bitLen / Math.pow(2, 8 * i)) & 0xff);

    let a0 = 0x67452301;
    let b0 = 0xefcdab89;
    let c0 = 0x98badcfe;
    let d0 = 0x10325476;

    const M = new Uint32Array(16);
    for (let off = 0; off < bytes.length; off += 64) {
      for (let i = 0; i < 16; i++) {
        M[i] =
          bytes[off + i * 4] |
          (bytes[off + i * 4 + 1] << 8) |
          (bytes[off + i * 4 + 2] << 16) |
          (bytes[off + i * 4 + 3] << 24);
      }
      let A = a0;
      let B = b0;
      let C = c0;
      let D = d0;
      for (let i = 0; i < 64; i++) {
        let F;
        let g;
        if (i < 16) {
          F = (B & C) | (~B & D);
          g = i;
        } else if (i < 32) {
          F = (D & B) | (~D & C);
          g = (5 * i + 1) % 16;
        } else if (i < 48) {
          F = B ^ C ^ D;
          g = (3 * i + 5) % 16;
        } else {
          F = C ^ (B | ~D);
          g = (7 * i) % 16;
        }
        F = add(add(add(F, A), K[i]), M[g]);
        A = D;
        D = C;
        C = B;
        B = add(B, rotl(F, S[i]));
      }
      a0 = add(a0, A);
      b0 = add(b0, B);
      c0 = add(c0, C);
      d0 = add(d0, D);
    }
    return hex(a0) + hex(b0) + hex(c0) + hex(d0);
  };
})();

/* ------------------- 一键接入 API（凭证管理） ------------------- */
/* 目标：用户不用自己去网站设置、不用手动复制 Cookie。点一下「一键接入 API」，
   扩展自己读已登录凭证 → 保存 → 实测接口 → 全局可用；没登录就打开登录页，
   登录写入 Cookie 的瞬间由 cookies.onChanged 自动完成接入。 */

const API_KEY = "vt:nmg.api";
const DEFAULT_API = () => ({
  token: "",
  endpoint: NMG_HOST,
  source: "",
  at: 0,
  verified: false,
  verifyMsg: "",
  loginTabAt: 0,
});

function apiConfig() {
  return new Promise((resolve) => {
    chrome.storage.local.get([API_KEY], (res) => {
      const d = res && res[API_KEY];
      resolve(d && typeof d === "object" ? { ...DEFAULT_API(), ...d } : DEFAULT_API());
    });
  });
}

function saveApi(cfg) {
  return chrome.storage.local.set({ [API_KEY]: cfg });
}

function maskToken(t) {
  const s = String(t || "");
  return s.length <= 8 ? (s ? "••••" + s.slice(-2) : "") : "••••" + s.slice(-4);
}

function publicApi(cfg) {
  return {
    ok: true,
    connected: !!cfg.token,
    masked: maskToken(cfg.token),
    source: cfg.source || "",
    at: cfg.at || 0,
    verified: !!cfg.verified,
    verifyMsg: cfg.verifyMsg || "",
    endpoint: cfg.endpoint || NMG_HOST,
  };
}

async function cookieToken(endpoint) {
  try {
    const c = await chrome.cookies.get({ url: (endpoint || NMG_HOST) + "/", name: NMG_TOKEN_COOKIE });
    return (c && c.value) || "";
  } catch (e) {
    return "";
  }
}

function openLogin(endpoint) {
  try {
    chrome.tabs.create({ url: (endpoint || NMG_HOST) + "/#/AI/translate" });
  } catch (e) {}
}

function broadcastApi(msg) {
  try {
    chrome.runtime.sendMessage(msg).catch(() => {});
  } catch (e) {}
  try {
    chrome.tabs.query({}, (tabs) => {
      (tabs || []).forEach((t) => {
        if (typeof t.id === "number") chrome.tabs.sendMessage(t.id, msg).catch(() => {});
      });
    });
  } catch (e) {}
}

/* ------------------------ 请求与签名 ------------------------ */

function nmgSign(nonce, ts) {
  return MD5("appKey=" + NMG_APP_KEY + "&nonce=" + nonce + "&timestamp=" + ts);
}

async function nmgPost(path, payload, token, endpoint) {
  const ts = Date.now();
  const nonce = Math.random().toString(36).slice(2, 10) + ts.toString(36).slice(-6);
  const base = endpoint || NMG_HOST;
  const res = await fetch(base.replace(/\/$/, "") + "/prod-api" + path, {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      "X-Token": token,
      Authorization: "Bearer " + token,
      timestamp: String(ts),
      nonce,
      sign: nmgSign(nonce, ts),
    },
    body: JSON.stringify(payload),
  });
  const raw = await res.text();
  let json = null;
  try {
    json = JSON.parse(raw);
  } catch (e) {
    return { ok: false, code: "BAD_RESPONSE", msg: raw.slice(0, 200) };
  }
  if (json.code === 200) return { ok: true, data: json.data };
  return { ok: false, code: json.code, msg: json.msg || "接口返回异常" };
}

/* 实测：发一个最小翻译请求，确认签名 / 凭证 / 网络整条链路通不通 */
async function probeApi(cfg) {
  try {
    const r = await nmgPost(
      "/member/member/translate",
      { inputStr: "测试", from: "zh_cn", to: "mon" },
      cfg.token,
      cfg.endpoint
    );
    if (r.ok) return { verified: true, reachable: true, msg: "接口实测通过" };
    const c = String(r.code);
    if (c === "401" || c === "403" || /认证|登录|token/i.test(String(r.msg))) {
      return { verified: false, reachable: true, msg: "凭证无效或已过期：" + r.msg };
    }
    return { verified: false, reachable: true, msg: "通道可达，接口返回：" + r.msg };
  } catch (e) {
    return { verified: false, reachable: false, msg: e.message || "请求失败" };
  }
}

/* 一键接入：凭证优先级 = 手动传入 > 已保存 > 浏览器 Cookie */
async function connectApi(opts = {}) {
  const old = await apiConfig();
  const endpoint = String(opts.endpoint || old.endpoint || NMG_HOST).replace(/\/$/, "");
  let token = opts.token || old.token || (await cookieToken(endpoint));
  let source = opts.token ? "manual" : old.source || "cookie";

  if (!token) {
    // 没凭证：打开登录页，并记下时间避免反复弹标签
    if (opts.openLogin !== false && Date.now() - (old.loginTabAt || 0) > 60000) {
      openLogin(endpoint);
      old.loginTabAt = Date.now();
      old.endpoint = endpoint;
      await saveApi(old);
    }
    return {
      ok: false,
      connected: false,
      code: "NEED_LOGIN",
      msg: "还没有登录凭证，已打开登录页；登录完成后会自动接入",
      endpoint,
    };
  }

  const probe = opts.skipProbe ? null : await probeApi({ token, endpoint });
  const cfg = {
    token,
    endpoint,
    source,
    at: Date.now(),
    verified: probe ? !!probe.verified : !!old.verified,
    verifyMsg: probe ? probe.msg || "" : old.verifyMsg || "",
    loginTabAt: old.loginTabAt || 0,
  };
  await saveApi(cfg);
  const out = { ...publicApi(cfg), probe, msg: probe ? probe.msg : "凭证已接入" };
  broadcastApi({ type: "VT_API_CONNECTED", api: publicApi(cfg) });
  return out;
}

function apiStatus() {
  return apiConfig().then(publicApi);
}

async function testApi() {
  const cfg = await apiConfig();
  if (!cfg.token) return { ok: false, code: "NEED_LOGIN", msg: "还没接入，先点「一键接入 API」" };
  const probe = await probeApi(cfg);
  cfg.verified = !!probe.verified;
  cfg.verifyMsg = probe.msg || "";
  await saveApi(cfg);
  broadcastApi({ type: "VT_API_CONNECTED", api: publicApi(cfg) });
  return { ...publicApi(cfg), probe, msg: probe.msg };
}

async function disconnectApi() {
  await saveApi(DEFAULT_API());
  broadcastApi({ type: "VT_API_CONNECTED", api: { connected: false } });
  return { ok: true, connected: false };
}

/* 登录写 Cookie 的瞬间自动接入，用户不用回来再点一次 */
chrome.cookies.onChanged.addListener(async (change) => {
  try {
    if (change.removed) return;
    const c = change.cookie;
    if (!c || c.name !== NMG_TOKEN_COOKIE || !c.value) return;
    if (!/nmgoyun\.com/.test(c.domain || "")) return;
    await connectApi({ token: c.value, skipProbe: false, openLogin: false });
  } catch (e) {}
});

/* ---------------------------- 翻译 ---------------------------- */

async function handleTranslate(msg) {
  const cfg = await apiConfig();
  const token = cfg.token || (await cookieToken(cfg.endpoint));
  if (!token) {
    return {
      ok: false,
      code: "NO_TOKEN",
      needConnect: true,
      msg: "API 还没接入，点「一键接入 API」即可自动完成",
    };
  }
  const text = String(msg.text || "").trim();
  if (!text) return { ok: false, code: "EMPTY", msg: "内容为空" };

  try {
    if (msg.api === "dict") {
      const r = await nmgPost("/member/member/dict", { type: 1, inputStr: text }, token, cfg.endpoint);
      if (!r.ok) return r;
      const list = (r.data && r.data.toInput) || [];
      return { ok: true, text: list.join("，"), list };
    }
    const r = await nmgPost(
      "/member/member/translate",
      { inputStr: text, from: msg.from || "zh_cn", to: msg.to || "mon" },
      token,
      cfg.endpoint
    );
    if (!r.ok) return r;
    return { ok: true, text: String(r.data == null ? "" : r.data) };
  } catch (e) {
    return { ok: false, code: "NETWORK", msg: e.message || "请求失败" };
  }
}


/* ------------------------ 词库同步（chrome.storage.sync） ------------------------ */
/* storage.sync 有配额：总 100KB、单项 8KB，所以把词库切成 6.5KB 一块存 */

const GLOSSARY_KEY = "vt:glossary";
const SYNC_META_KEY = "vt:glossary.sync";
const SYNC_CHUNK_PREFIX = "vt:glossary.sync.";
const SYNC_CHUNK_CHARS = 6500;

function normKey(t) {
  return String(t || "")
    .replace(/[\s\u3000]+/g, "")
    .replace(/[，。、；：！？,.;:!?「」『』（）()\[\]【】"'"'…—\-]/g, "")
    .toLowerCase();
}

/* ---------- 统一词库：去重 + 译文冲突裁决（与 content.js 同策略） ----------
   人工录入 > 文件导入 > 机器翻译 > 页面提取；空译文不覆盖已有译文；
   同优先级才比较 updatedAt。 */
const VT_SOURCE_RANK = { manual: 4, user: 4, import: 3, machine: 2, extract: 1 };
function vtRank(source) {
  return VT_SOURCE_RANK[String(source || "").toLowerCase()] || 1;
}
function vtPrefer(cur, inc) {
  if (!cur) return inc || null;
  if (!inc) return cur;
  const a = String(cur.mn || "").trim();
  const b = String(inc.mn || "").trim();
  if (!a && !b) return cur;
  if (!a) return { ...inc, id: cur.id || inc.id };
  if (!b) return cur;
  if (a === b) return cur;
  const ra = vtRank(cur.source);
  const rb = vtRank(inc.source);
  const win = rb > ra || (rb === ra && (inc.updatedAt || 0) > (cur.updatedAt || 0)) ? inc : cur;
  return {
    ...win,
    id: cur.id || win.id,
    updatedAt: Math.max(cur.updatedAt || 0, inc.updatedAt || 0),
  };
}
function vtNormalize(entries) {
  const out = [];
  const byKey = new Map();
  for (const raw of entries || []) {
    if (!raw) continue;
    const k = normKey(raw.zh);
    if (!k) continue;
    const at = byKey.get(k);
    if (at === undefined) {
      out.push(raw);
      byKey.set(k, out.length - 1);
    } else out[at] = vtPrefer(out[at], raw);
  }
  return out;
}

/* ---------- 历史词库并入统一大词库 ---------- */
const LEGACY_GLOSSARY_KEYS = [
  "vt:dict", "vt:dictionary", "vt:terms", "vt:words",
  "vt:localGlossary", "vt:globalGlossary", "vt:mnGlossary",
  "vt:glossary.local", "vt:glossary.global", "vt:glossary.mn",
  "vt:dict-local", "vt:dict-global", "vt:dict-mn",
  "vt:local-dict", "vt:global-dict", "vt:mn-dict",
];
function legacyRows(v) {
  if (!v || typeof v !== "object") return [];
  const list = Array.isArray(v) ? v : Array.isArray(v.entries) ? v.entries : null;
  if (list) {
    return list
      .filter((e) => e && typeof e === "object")
      .map((e) => ({
        zh: String(e.zh ?? e.text ?? e.cn ?? e.原文 ?? e.中文 ?? "").trim(),
        mn: String(e.mn ?? e.mongolian ?? e.译文 ?? e.蒙文 ?? "").trim(),
        source: String(e.source || e.from || "import").trim(),
        updatedAt: Number(e.updatedAt) || Date.now(),
      }))
      .filter((e) => /[\u4e00-\u9fff\u1800-\u18af]/.test(e.zh));
  }
  const keys = Object.keys(v).filter((k) => typeof v[k] === "string");
  if (!keys.some((k) => /[\u4e00-\u9fff\u1800-\u18af]/.test(k))) return [];
  return keys.map((k) => ({ zh: k, mn: v[k], source: "import", updatedAt: Date.now() }));
}
function looksLikeGlossary(v, key) {
  if (!v || typeof v !== "object") return false;
  if (LEGACY_GLOSSARY_KEYS.indexOf(key) >= 0) return true;
  const rows = legacyRows(v);
  return rows.length > 0 && rows.length <= 5000;
}
async function migrateGlossaries() {
  const all = (await chrome.storage.local.get(null)) || {};
  const d = all[GLOSSARY_KEY];
  const base = { version: 1, updatedAt: (d && d.updatedAt) || 0, entries: vtNormalize(d && d.entries) };
  let entries = base.entries.slice();
  const legacy = [];
  for (const k of Object.keys(all)) {
    if (k === GLOSSARY_KEY || k.indexOf("vt:glossary.sync") === 0 || k.indexOf("vt:site:") === 0) continue;
    if (!looksLikeGlossary(all[k], k)) continue;
    const rows = legacyRows(all[k]);
    if (!rows.length) continue;
    entries = entries.concat(rows);
    legacy.push(k);
  }
  const merged = vtNormalize(entries);
  const changed = !!legacy.length || merged.length !== base.entries.length;
  if (changed) {
    if (legacy.length) await chrome.storage.local.remove(legacy);
    await chrome.storage.local.set({
      [GLOSSARY_KEY]: { version: 1, updatedAt: Date.now(), entries: merged },
    });
    broadcast({ type: "VT_GLOSSARY_CHANGED" });
  }
  return {
    ok: true,
    migrated: legacy.length,
    removed: legacy,
    before: base.entries.length,
    after: merged.length,
    changed,
  };
}

function localGlossary() {
  return new Promise((resolve) => {
    chrome.storage.local.get([GLOSSARY_KEY], (res) => {
      const d = res[GLOSSARY_KEY];
      resolve({
        version: 1,
        updatedAt: (d && d.updatedAt) || 0,
        entries: vtNormalize(d && d.entries),
      });
    });
  });
}

function syncGlossary() {
  return new Promise(async (resolve) => {
    try {
      const local = await localGlossary();

      // 1) 拉远端
      const meta = (await chrome.storage.sync.get([SYNC_META_KEY]))[SYNC_META_KEY];
      let remote = [];
      if (meta && meta.chunks > 0) {
        const keys = [];
        for (let i = 0; i < meta.chunks; i++) keys.push(SYNC_CHUNK_PREFIX + i);
        const got = await chrome.storage.sync.get(keys);
        for (const k of keys) {
          if (Array.isArray(got[k])) remote = remote.concat(got[k]);
        }
      }

      // 2) 合并：同一段原文去重，译文冲突按来源优先级裁决（人工不会被机器覆盖）
      const map = new Map();
      const put = (e) => {
        if (!e || !normKey(e.zh)) return;
        const k = normKey(e.zh);
        const cur = map.get(k);
        map.set(k, cur ? vtPrefer(cur, e) : e);
      };
      remote.forEach(put);
      local.entries.forEach(put);

      const merged = [...map.values()].sort(
        (a, b) => (a.updatedAt || 0) - (b.updatedAt || 0)
      );
      const data = { version: 1, updatedAt: Date.now(), entries: merged };

      // 3) 写回本地
      await chrome.storage.local.set({ [GLOSSARY_KEY]: data });

      // 4) 推回远端（分块）
      const chunks = [];
      let cur = [];
      let curLen = 0;
      for (const e of merged) {
        const size = JSON.stringify(e).length;
        if (curLen + size > SYNC_CHUNK_CHARS && cur.length) {
          chunks.push(cur);
          cur = [];
          curLen = 0;
        }
        cur.push(e);
        curLen += size;
      }
      if (cur.length) chunks.push(cur);

      const payload = {};
      chunks.forEach((c, i) => {
        payload[SYNC_CHUNK_PREFIX + i] = c;
      });
      payload[SYNC_META_KEY] = {
        chunks: chunks.length,
        count: merged.length,
        updatedAt: Date.now(),
      };

      const oldChunks = (meta && meta.chunks) || 0;
      if (oldChunks > chunks.length) {
        const rm = [];
        for (let i = chunks.length; i < oldChunks; i++) rm.push(SYNC_CHUNK_PREFIX + i);
        await chrome.storage.sync.remove(rm);
      }

      try {
        await chrome.storage.sync.set(payload);
      } catch (e) {
        const msg = String(e && e.message);
        resolve({
          ok: false,
          code: /QUOTA|MAX_ITEMS/i.test(msg) ? "QUOTA" : "SYNC_ERR",
          msg:
            /QUOTA|MAX_ITEMS/i.test(msg)
              ? "云端配额满了（storage.sync 上限 100KB），先导出 JSON 备份，再清理一些词条"
              : msg,
          count: merged.length,
          pulled: remote.length,
        });
        return;
      }

      resolve({
        ok: true,
        count: merged.length,
        pulled: remote.length,
        localCount: local.entries.length,
        chunks: chunks.length,
        at: Date.now(),
      });
    } catch (e) {
      resolve({ ok: false, code: "SYNC_ERR", msg: e.message || "同步失败" });
    }
  });
}

async function syncStatus() {
  const meta = (await chrome.storage.sync.get([SYNC_META_KEY]))[SYNC_META_KEY];
  return {
    ok: true,
    cloud: meta ? { count: meta.count, at: meta.updatedAt, chunks: meta.chunks } : null,
    quota: chrome.storage.sync.QUOTA_BYTES || 102400,
  };
}

/* --------------------- 词库文件：导出 / 导入 --------------------- */
/* 统一的解析与合并放在后台，popup 与词库面板共用同一套规则。
   支持三种文件：JSON（带元信息的对象 / 纯数组 / 「中文→蒙文」映射）、CSV、TXT。 */

const IO_MAX_CHARS = 5 * 1024 * 1024;
const IO_MAX_ROWS = 5000;
const MN_FIELDS = /^(mn|mong|mongolian|译文|蒙文|蒙古文译文)$/i;
const ZH_FIELDS = /^(zh|cn|text|原文|中文|汉字)$/i;

function broadcast(msg) {
  try { chrome.runtime.sendMessage(msg).catch(() => {}); } catch (e) {}
  try {
    chrome.tabs.query({}, (tabs) => {
      (tabs || []).forEach((t) => {
        if (typeof t.id === "number") chrome.tabs.sendMessage(t.id, msg).catch(() => {});
      });
    });
  } catch (e) {}
}

function cleanRows(raw) {
  return (raw || [])
    .map((r) => ({
      zh: String(r && (r.zh ?? r.text ?? r.cn ?? r.原文 ?? r.中文) || "").trim(),
      mn: String(r && (r.mn ?? r.mongolian ?? r.译文 ?? r.蒙文 ?? "") || "").trim(),
      source: String((r && (r.source || r.from)) || "import").trim(),
      updatedAt: Number(r && r.updatedAt) || Date.now(),
    }))
    .filter((r) => r.zh && normKey(r.zh));
}

function parseCSV(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; }
        else quoted = false;
      } else cell += c;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (c !== "\r") cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

function parseGlossaryText(text, name) {
  const src = String(text || "").replace(/^\uFEFF/, "");
  const fn = String(name || "").toLowerCase();
  let raw = [];

  if (fn.endsWith(".json") || /^\s*[\[{]/.test(src)) {
    let obj;
    try { obj = JSON.parse(src); } catch (e) {
      return { ok: false, msg: "JSON 解析失败：" + e.message };
    }
    if (Array.isArray(obj)) raw = obj;
    else if (obj && Array.isArray(obj.entries)) raw = obj.entries;
    else if (obj && typeof obj === "object") {
      // 兼容 { "中文": "蒙文" } 这种映射表
      const looksLikeEntry = Object.keys(obj).some((k) => ZH_FIELDS.test(k) || MN_FIELDS.test(k));
      raw = looksLikeEntry ? [obj] : Object.keys(obj).map((k) => ({ zh: k, mn: obj[k] }));
    }
  } else if (fn.endsWith(".csv") || /,/.test(src.split(/\r?\n/)[0] || "")) {
    const rows = parseCSV(src).filter((r) => r.some((c) => String(c).trim()));
    if (!rows.length) return { ok: false, msg: "CSV 里没有内容" };
    const first = rows[0].map((c) => String(c).trim());
    if (ZH_FIELDS.test(first[0]) || MN_FIELDS.test(first[1] || "")) rows.shift();
    raw = rows.map((r) => ({ zh: r[0], mn: r[1] || "", source: r[2] || "import" }));
  } else {
    // TXT：每行「原文<Tab>蒙古文」，或只有原文（作为待译条目）
    raw = src.split(/\r?\n/).map((line) => {
      const t = line.trim();
      if (!t) return null;
      const parts = t.split(/\t+|\s*\|\s*|\s*｜\s*/);
      return { zh: parts[0] || "", mn: parts.slice(1).join(" ") || "" };
    }).filter(Boolean);
  }

  const items = cleanRows(raw);
  if (!items.length) return { ok: false, msg: "文件里没找到可用的词条（至少需要「原文」一列）" };
  if (items.length > IO_MAX_ROWS) {
    return { ok: false, msg: "文件超过 " + IO_MAX_ROWS + " 条，请拆分后再导入" };
  }
  return { ok: true, items, kind: fn.endsWith(".csv") ? "csv" : fn.endsWith(".json") ? "json" : "txt" };
}

function exportRows(entries) {
  return entries.map((e) => ({
    zh: String(e.zh || "").trim(),
    mn: String(e.mn || "").trim(),
    source: e.source || "",
    from: e.from || "",
    updatedAt: e.updatedAt || 0,
  }));
}

async function glossaryExport(opts = {}) {
  const data = await localGlossary();
  let list = data.entries.slice();
  const q = String(opts.query || "").trim().toLowerCase();
  const filtered = opts.scope === "filtered" && !!q;
  if (filtered) {
    list = list.filter((e) =>
      ((e.zh || "") + " " + (e.mn || "")).toLowerCase().includes(q)
    );
  }
  const rows = exportRows(list);
  const stamp = new Date().toISOString().slice(0, 10);
  const suffix = filtered ? "-筛选" : "";

  if (opts.format === "csv") {
    const cell = (v) => {
      const s = String(v == null ? "" : v);
      return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const lines = ["原文,蒙古文译文,来源,来源站点,更新时间"];
    rows.forEach((r) => lines.push([r.zh, r.mn, r.source, r.from, r.updatedAt].map(cell).join(",")));
    return {
      ok: true, count: rows.length, filtered,
      text: "\uFEFF" + lines.join("\r\n"),
      filename: `vt-glossary-${stamp}${suffix}.csv`,
      mime: "text/csv;charset=utf-8",
    };
  }

  if (opts.format === "txt") {
    return {
      ok: true, count: rows.length, filtered,
      text: rows.map((r) => r.zh + (r.mn ? "\t" + r.mn : "")).join("\n"),
      filename: `vt-glossary-${stamp}${suffix}.txt`,
      mime: "text/plain;charset=utf-8",
    };
  }

  return {
    ok: true, count: rows.length, filtered,
    text: JSON.stringify({
      app: "vertical-text",
      version: 1,
      exportedAt: new Date().toISOString(),
      count: rows.length,
      entries: rows,
    }, null, 2),
    filename: `vt-glossary-${stamp}${suffix}.json`,
    mime: "application/json;charset=utf-8",
  };
}

async function glossaryImport(opts = {}) {
  const src = String(opts.text || "");
  if (!src.trim()) return { ok: false, msg: "文件是空的" };
  if (src.length > IO_MAX_CHARS) return { ok: false, msg: "文件超过 5MB，请拆分后再导入" };

  const parsed = parseGlossaryText(src, opts.name);
  if (!parsed.ok) return parsed;

  const mode = opts.mode === "replace" ? "replace" : "merge";
  const local = await localGlossary();
  const entries = mode === "replace" ? [] : local.entries.slice();
  const map = new Map();
  entries.forEach((e) => {
    const k = normKey(e.zh);
    if (k && !map.has(k)) map.set(k, e);
  });

  let added = 0, updated = 0, skipped = 0;
  for (const it of parsed.items) {
    const k = normKey(it.zh);
    const cur = map.get(k);
    if (!cur) {
      if (entries.length >= IO_MAX_ROWS) { skipped++; continue; }
      const e = {
        id: "i" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
        zh: it.zh, mn: it.mn, source: "import", from: it.source || "",
        updatedAt: it.updatedAt || Date.now(),
      };
      entries.push(e);
      map.set(k, e);
      added++;
      continue;
    }
    // 统一裁决：有译文优先；人工录入不会被导入/机器译文覆盖；同优先级取新
    const before = { mn: cur.mn, source: cur.source, updatedAt: cur.updatedAt };
    Object.assign(
      cur,
      vtPrefer(cur, {
        zh: cur.zh,
        mn: it.mn,
        source: "import",
        updatedAt: it.updatedAt || Date.now(),
      })
    );
    if (String(cur.mn || "").trim() !== String(before.mn || "").trim()) updated++;
    else if (cur.source !== before.source) updated++;
    else skipped++;
  }

  await chrome.storage.local.set({
    [GLOSSARY_KEY]: { version: 1, updatedAt: Date.now(), entries: vtNormalize(entries) },
  });
  broadcast({ type: "VT_GLOSSARY_CHANGED" });
  return {
    ok: true, mode, kind: parsed.kind, added, updated, skipped,
    total: entries.length, parsedCount: parsed.items.length,
    preview: parsed.items.slice(0, 3).map((r) => r.zh + (r.mn ? " → " + r.mn : "")),
  };
}

/* ---------------------------- 消息 ---------------------------- */

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== "object") return;

  if (msg.type === "VT_BADGE") {
    const tabId = sender.tab && sender.tab.id;
    if (typeof tabId === "number") {
      chrome.action.setBadgeText({ tabId, text: msg.on ? "竖" : "" });
      chrome.action.setBadgeBackgroundColor({ tabId, color: "#2b6cb0" });
    }
    return;
  }

  if (msg.type === "NMG_TRANSLATE") {
    handleTranslate(msg).then(sendResponse);
    return true; // 异步响应
  }

  if (msg.type === "NMG_CONNECT") {
    connectApi({ token: msg.token, endpoint: msg.endpoint, openLogin: msg.openLogin !== false }).then(sendResponse);
    return true;
  }

  if (msg.type === "NMG_STATUS") {
    apiStatus().then(sendResponse);
    return true;
  }

  if (msg.type === "NMG_TEST") {
    testApi().then(sendResponse);
    return true;
  }

  if (msg.type === "NMG_SET_TOKEN") {
    connectApi({ token: msg.token, endpoint: msg.endpoint, openLogin: false }).then(sendResponse);
    return true;
  }

  if (msg.type === "NMG_DISCONNECT") {
    disconnectApi().then(sendResponse);
    return true;
  }

  if (msg.type === "VT_SYNC") {
    syncGlossary().then(sendResponse);
    return true;
  }

  if (msg.type === "VT_SYNC_STATUS") {
    syncStatus().then(sendResponse);
    return true;
  }

  if (msg.type === "VT_EXPORT") {
    glossaryExport(msg).then(sendResponse);
    return true;
  }

  if (msg.type === "VT_IMPORT_PARSE") {
    sendResponse(parseGlossaryText(msg.text, msg.name));
    return;
  }

  if (msg.type === "VT_IMPORT") {
    glossaryImport(msg).then(sendResponse);
    return true;
  }

  if (msg.type === "VT_MIGRATE_GLOSSARY") {
    migrateGlossaries().then(sendResponse);
    return true;
  }

  if (msg.type === "NMG_OPEN_LOGIN") {
    apiConfig().then((cfg) => openLogin(cfg.endpoint));
  }
});

/* ---------------------------- 快捷键 ---------------------------- */

chrome.commands.onCommand.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || typeof tab.id !== "number") return;

  if (command === "toggle-vertical-text") {
    chrome.tabs.sendMessage(tab.id, { type: "VT_TOGGLE" }).catch(() => {});
  } else if (command === "open-text-list") {
    chrome.tabs.sendMessage(tab.id, { type: "VT_LIST" }).catch(() => {});
  } else if (command === "translate-selection") {
    chrome.tabs.sendMessage(tab.id, { type: "VT_TRANSLATE_SEL" }).catch(() => {});
  } else if (command === "open-glossary") {
    chrome.tabs.sendMessage(tab.id, { type: "VT_DICT" }).catch(() => {});
  }
});

/* 启动时把历史词库并进统一词库，并做一次去重/冲突裁决 */
migrateGlossaries().catch(() => {});

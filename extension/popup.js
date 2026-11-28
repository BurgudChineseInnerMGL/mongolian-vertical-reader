/* 竖排阅读 · popup */
const $ = (id) => document.getElementById(id);

const els = {
  toggle: $("toggle"),
  host: $("host"),
  modes: $("modes"),
  modeHint: $("modeHint"),
  directions: $("directions"),
  scale: $("scale"),
  scaleVal: $("scaleVal"),
  line: $("line"),
  lineVal: $("lineVal"),
  serif: $("serif"),
  mnToggle: $("mnToggle"),
  mnHorizontalToggle: $("mnHorizontalToggle"),
  inPlaceToggle: $("inPlaceToggle"),
  layoutToggle: $("layoutToggle"),
  mnSizes: $("mnSizes"),
  reset: $("reset"),
  openDict: $("openDict"),
  selToggle: $("selToggle"),
  qTranslate: $("qTranslate"),
  qSave: $("qSave"),
  qSync: $("qSync"),
  dictStat: $("dictStat"),
  qConnect: $("qConnect"),
  qApiTest: $("qApiTest"),
  apiState: $("apiState"),
  apiMsg: $("apiMsg"),
  apiManualToggle: $("apiManualToggle"),
  apiManualBox: $("apiManualBox"),
  apiEndpoint: $("apiEndpoint"),
  apiToken: $("apiToken"),
  apiSave: $("apiSave"),
  apiDisconnect: $("apiDisconnect"),
  qImport: $("qImport"),
  qTidy: $("qTidy"),
  qExport: $("qExport"),
  qExportCsv: $("qExportCsv"),
  qCopyJson: $("qCopyJson"),
  qFile: $("qFile"),
  dictFileMsg: $("dictFileMsg"),
  panel: $("panel"),
  unsupported: $("unsupported"),
};

const MODE_HINTS = {
  auto: "有长正文时用阅读浮层（排版最好）；首页、列表这类没正文的页面自动转成就地竖排。",
  inline: "把文字竖排在原来文字的位置：默认用原位覆盖层，网页盒子、高度和滚动位置都不动；关掉「原位显示」才会真正改写文字块的宽高。",
  list: "把整页文字抽成清单：可搜索、可复制、点「定位」跳回原文，还能一键把清单整体转竖排。",
};

let tabId = null;
let state = null;
let pushTimer = 0;

/* ---------- 与页面通信 ---------- */

function push(immediate = false) {
  clearTimeout(pushTimer);
  const run = () => {
    if (tabId === null || !state) return;
    chrome.tabs.sendMessage(tabId, { type: "VT_SET", state }).catch(() => {});
  };
  immediate ? run() : (pushTimer = setTimeout(run, 80));
}

/* ---------- 渲染 ---------- */

function render() {
  els.toggle.setAttribute("aria-checked", String(!!state.enabled));
  document.body.classList.toggle("off", !state.enabled);

  els.modes.querySelectorAll(".chip").forEach((c) => {
    c.classList.toggle("active", c.dataset.mode === (state.mode || "auto"));
  });
  els.modeHint.textContent = MODE_HINTS[state.mode || "auto"] || "";

  els.mnToggle.setAttribute("aria-checked", String(!!state.showMn));
  els.mnHorizontalToggle.setAttribute("aria-checked", String(!!state.mnHorizontal));
  els.inPlaceToggle.setAttribute("aria-checked", String(state.inPlace !== false));
  els.layoutToggle.setAttribute("aria-checked", String(state.keepLayout !== false));
  els.mnSizes.querySelectorAll(".chip").forEach((c) => {
    c.classList.toggle("active", c.dataset.size === (state.mnSize || "normal"));
  });
  els.directions.querySelectorAll(".chip").forEach((c) => {
    const active = state.showMn ? "mongolian" : state.direction;
    c.classList.toggle("active", c.dataset.direction === active);
  });

  els.scale.value = state.scale;
  els.scaleVal.textContent = Number(state.scale).toFixed(2) + "×";
  els.line.value = state.lineHeight;
  els.lineVal.textContent = Number(state.lineHeight).toFixed(2);
  els.serif.checked = !!state.serif;
}

/* ---------- 事件 ---------- */

els.toggle.addEventListener("click", () => {
  state.enabled = !state.enabled;
  render();
  push(true);
});

els.modes.addEventListener("click", (e) => {
  const chip = e.target.closest(".chip");
  if (!chip) return;
  state.mode = chip.dataset.mode;
  render();
  push(true);
});

els.directions.addEventListener("click", (e) => {
  const chip = e.target.closest(".chip");
  if (!chip) return;
  state.direction = chip.dataset.direction;
  render();
  push(true);
});

els.scale.addEventListener("input", () => {
  state.scale = Number(els.scale.value);
  els.scaleVal.textContent = state.scale.toFixed(2) + "×";
  push();
});

els.line.addEventListener("input", () => {
  state.lineHeight = Number(els.line.value);
  els.lineVal.textContent = state.lineHeight.toFixed(2);
  push();
});

els.serif.addEventListener("change", () => {
  state.serif = els.serif.checked;
  push(true);
});

els.mnToggle.addEventListener("click", () => {
  const on = els.mnToggle.getAttribute("aria-checked") !== "true";
  state.showMn = on;
  if (on) {
    // 一开就用得上：自动打开竖排并切到蒙文左起，不必再单独设置方向
    state.enabled = true;
    state.direction = "mongolian";
  }
  render();
  push(true);
});

els.mnHorizontalToggle.addEventListener("click", () => {
  state.mnHorizontal = els.mnHorizontalToggle.getAttribute("aria-checked") !== "true";
  render();
  push(true);
});

els.layoutToggle.addEventListener("click", () => {
  state.keepLayout = els.layoutToggle.getAttribute("aria-checked") !== "true";
  render();
  push(true);
});

els.inPlaceToggle.addEventListener("click", () => {
  state.inPlace = els.inPlaceToggle.getAttribute("aria-checked") !== "true";
  render();
  push(true);
});

els.mnSizes.addEventListener("click", (e) => {
  const chip = e.target.closest(".chip");
  if (!chip) return;
  state.mnSize = chip.dataset.size;
  render();
  push(true);
});

els.reset.addEventListener("click", () => {
  const enabled = state.enabled;
  state = {
    enabled,
    mode: "auto",
    direction: "cjk-mixed",
    showMn: false,
    mnHorizontal: false,
    inPlace: true,
    keepLayout: true,
    mnSize: "normal",
    scale: 1,
    lineHeight: 2,
    serif: true,
  };
  render();
  push(true);
});

/* ---------- 词库 ---------- */

els.openDict.addEventListener("click", () => {
  if (tabId === null) return;
  chrome.tabs.sendMessage(tabId, { type: "VT_DICT" }).catch(() => {
    els.dictStat.textContent = "这个页面打不开词库（浏览器内置页）";
  });
});

function renderSelPref() {
  chrome.storage.local.get(["vt:prefs"], (res) => {
    const p = res["vt:prefs"] || {};
    const on = p.selectionTranslate !== false;
    els.selToggle.setAttribute("aria-checked", String(on));
  });
}

els.selToggle.addEventListener("click", () => {
  const on = els.selToggle.getAttribute("aria-checked") !== "true";
  els.selToggle.setAttribute("aria-checked", String(on));
  chrome.storage.local.get(["vt:prefs"], (res) => {
    const p = res["vt:prefs"] || {};
    p.selectionTranslate = on;
    chrome.storage.local.set({ "vt:prefs": p });
  });
});

function dictAction(action) {
  if (tabId === null) return;
  const names = { translate: "一键翻译", save: "一键保存", sync: "一键同步" };
  els.dictStat.textContent = (names[action] || action) + " 执行中…";
  chrome.tabs
    .sendMessage(tabId, { type: "VT_DICT_ACTION", action })
    .catch(() => {
      if (action === "sync") {
        // 页面没内容脚本也能同步：直接让后台做
        chrome.runtime.sendMessage({ type: "VT_SYNC" }, (res) => {
          els.dictStat.textContent =
            res && res.ok ? `同步完成：${res.count} 条` : `同步失败：${(res && res.msg) || "无响应"}`;
        });
        return;
      }
      els.dictStat.textContent = "这个页面不支持（浏览器内置页）";
    });
}

els.qTranslate.addEventListener("click", () => dictAction("translate"));
els.qSave.addEventListener("click", () => dictAction("save"));
els.qSync.addEventListener("click", () => dictAction("sync"));

/* ---------- 词库文件导入 / 导出（popup 也能直接下载） ---------- */

function saveAsFile(text, filename, mime) {
  const blob = new Blob([text], { type: mime || "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

async function popupExport(format, copyOnly) {
  const res = await bg({ type: "VT_EXPORT", format, scope: "all" });
  if (!res.ok) return (els.dictFileMsg.textContent = "导出失败：" + (res.msg || ""));
  if (copyOnly) {
    let ok = false;
    try { await navigator.clipboard.writeText(res.text); ok = true; } catch (e) {}
    if (!ok) {
      const ta = document.createElement("textarea");
      ta.value = res.text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try { ok = document.execCommand("copy"); } catch (e) {}
      ta.remove();
    }
    els.dictFileMsg.textContent = ok
      ? "已复制 " + res.count + " 条为 JSON"
      : "复制失败，请用「导出 JSON」下载文件";
    return;
  }
  saveAsFile(res.text, res.filename, res.mime);
  els.dictFileMsg.textContent = "已导出 " + res.count + " 条 → " + res.filename;
}

// 手动整理：把历史词库并进来，按统一规则去重、裁决译文冲突
els.qTidy.addEventListener("click", async () => {
  els.dictFileMsg.textContent = "正在整理词库…";
  const res = await bg({ type: "VT_MIGRATE_GLOSSARY" });
  els.dictFileMsg.textContent = res.ok
    ? "整理完成：合并旧词库 " + res.migrated + " 个 · 词条 " + res.before + " → " + res.after
    : "整理失败：" + (res.msg || "未知错误");
  renderDictStat();
});

els.qExport.addEventListener("click", () => popupExport("json"));
els.qExportCsv.addEventListener("click", () => popupExport("csv"));
els.qCopyJson.addEventListener("click", () => popupExport("json", true));
els.qImport.addEventListener("click", () => els.qFile.click());
els.qFile.addEventListener("change", () => {
  const f = els.qFile.files && els.qFile.files[0];
  els.qFile.value = "";
  if (!f) return;
  if (f.size > 5 * 1024 * 1024) {
    els.dictFileMsg.textContent = "文件超过 5MB，请拆分后再导入";
    return;
  }
  const fr = new FileReader();
  fr.onload = async () => {
    els.dictFileMsg.textContent = "正在导入 " + f.name + "…";
    const parsed = await bg({ type: "VT_IMPORT_PARSE", text: String(fr.result || ""), name: f.name });
    if (!parsed.ok) {
      els.dictFileMsg.textContent = "导入失败：" + parsed.msg;
      return;
    }
    const res = await bg({
      type: "VT_IMPORT", text: String(fr.result || ""), name: f.name, mode: "merge",
    });
    els.dictFileMsg.textContent = res.ok
      ? "合并导入：新增 " + res.added + " · 更新 " + res.updated + " · 跳过 " + res.skipped
      : "导入失败：" + res.msg;
    renderDictStat();
  };
  fr.readAsText(f, "utf-8");
});

// 一键操作在页面里改词库 / 后台接入 API，popup 跟着刷新
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes["vt:glossary"]) renderDictStat();
  if (changes["vt:nmg.api"]) renderApi();
});

/* ---------- 一键接入 API ---------- */

function bg(msg) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(msg, (res) => resolve(res || { ok: false, code: "NO_RES" }));
    } catch (e) {
      resolve({ ok: false, code: "ERR", msg: e.message });
    }
  });
}

function renderApi() {
  bg({ type: "NMG_STATUS" }).then((st) => {
    if (!st || !st.ok) {
      els.apiState.textContent = "未接入";
      els.apiState.className = "api-state";
      return;
    }
    if (!st.connected) {
      els.apiState.textContent = "未接入";
      els.apiState.className = "api-state";
      els.qConnect.textContent = "一键接入 API";
    } else {
      els.apiState.textContent = st.verified
        ? "已接入 · 实测通过"
        : "已接入 · " + (st.masked || "已保存凭证");
      els.apiState.className = "api-state " + (st.verified ? "on" : "warn");
      els.qConnect.textContent = "重新接入 API";
    }
  });
}

try {
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === "VT_API_CONNECTED") renderApi();
  });
} catch (e) {}

els.qConnect.addEventListener("click", async () => {
  els.qConnect.disabled = true;
  els.apiState.textContent = "接入中…";
  els.apiState.className = "api-state warn";
  els.apiMsg.textContent = "正在自动读取凭证并实测接口…";
  const res = await bg({ type: "NMG_CONNECT", openLogin: true });
  els.qConnect.disabled = false;
  els.apiMsg.textContent = res.connected
    ? "已接入：" + (res.msg || "凭证已保存") + (res.masked ? "（" + res.masked + "）" : "")
    : res.msg || "已打开登录页，登录完成会自动接入";
  renderApi();
  // 没凭证时等登录，登录写 Cookie 的瞬间后台自动接入
  if (!res.connected) {
    for (let i = 0; i < 45; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      const st = await bg({ type: "NMG_STATUS" });
      if (st.connected) {
        els.apiMsg.textContent = "检测到登录，API 已自动接入";
        renderApi();
        break;
      }
    }
  }
});

els.qApiTest.addEventListener("click", async () => {
  els.qApiTest.disabled = true;
  els.apiMsg.textContent = "正在实测接口…";
  const res = await bg({ type: "NMG_TEST" });
  els.qApiTest.disabled = false;
  els.apiMsg.textContent = res.msg || res.code || "测试完成";
  renderApi();
});

els.apiManualToggle.addEventListener("click", () => {
  els.apiManualBox.hidden = !els.apiManualBox.hidden;
  if (!els.apiManualBox.hidden) {
    bg({ type: "NMG_STATUS" }).then((st) => {
      els.apiEndpoint.value = st.endpoint || "";
      els.apiEndpoint.placeholder = "接口地址（默认 https://ai.nmgoyun.com）";
    });
  }
});

els.apiSave.addEventListener("click", async () => {
  const endpoint = els.apiEndpoint.value.trim();
  const token = els.apiToken.value.trim();
  els.apiMsg.textContent = "保存并接入中…";
  const res = await bg({ type: "NMG_SET_TOKEN", token, endpoint });
  els.apiMsg.textContent = res.connected
    ? "已接入：" + (res.msg || "凭证已保存")
    : "填入 Token 或先点「一键接入 API」自动读取";
  els.apiToken.value = "";
  renderApi();
});

els.apiDisconnect.addEventListener("click", async () => {
  await bg({ type: "NMG_DISCONNECT" });
  els.apiMsg.textContent = "已断开，凭证已清除";
  renderApi();
});

function renderDictStat() {
  chrome.storage.local.get(["vt:glossary"], (res) => {
    const g = res["vt:glossary"];
    const list = (g && g.entries) || [];
    const done = list.filter((e) => (e.mn || "").trim()).length;
    els.dictStat.textContent = list.length
      ? `共 ${list.length} 条 · 已译 ${done} · 待译 ${list.length - done}`
      : "全局唯一词库 · 提取页面文字或翻译后自动进来";
  });
}

/* ---------- 初始化 ---------- */

(async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || typeof tab.id !== "number") {
    els.unsupported.hidden = false;
    document.body.classList.add("no-page");
    renderApi();
    renderDictStat();
    return;
  }
  tabId = tab.id;

  try {
    const res = await chrome.tabs.sendMessage(tabId, { type: "VT_GET" });
    if (!res || !res.ok) throw new Error("no state");
    state = res.state;
    els.host.textContent = res.host || "当前页面";
    render();
    renderDictStat();
    renderSelPref();
    renderApi();
  } catch (e) {
    els.unsupported.hidden = false;
    document.body.classList.add("no-page");
    renderDictStat();
    renderSelPref();
    renderApi();
  }
})();

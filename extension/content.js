/* ==========================================================================
   竖排阅读 · content script v3.4
   auto    自动：有正文 → 阅读浮层；没正文 → 就地竖排
   inline  就地竖排：把页面上每个文字块原地转成竖排
   list    文字列表：把整页文字抽成清单，可搜索、复制、定位回原文、一键转竖排
   ========================================================================== */
(() => {
  if (window.__vertTextLoaded) return;
  window.__vertTextLoaded = true;

  const SITE_KEY = "vt:site:" + (location.hostname || location.protocol);
  const MIN_CONTENT_CHARS = 300;

  const DEFAULTS = {
    enabled: false,
    mode: "auto", // auto | inline | list
    direction: "cjk-mixed", // cjk-mixed | cjk-upright | mongolian
    showMn: false, // 页面显示蒙古文：把竖起来的汉字直接换成蒙古文
    mnHorizontal: false, // 蒙古文横向显示（新增开关，默认关=仍竖排；开启只改蒙文显示方向，不动中文竖排）
    keepLayout: true, // 首页/列表这类卡片页保留原布局，只替换文字
    inPlace: true, // 原位显示：竖排文字用绝对定位覆盖在源文字位置，原元素盒子/祖先/滚动位置一律不动
    mnSize: "normal", // 蒙文列高：small | normal | large（适度调整 UI 大小）
    scale: 1,
    lineHeight: 2,
    serif: true,
  };

  const DIRECTIONS = {
    "cjk-mixed": { writingMode: "vertical-rl", textOrientation: "mixed" },
    "cjk-upright": { writingMode: "vertical-rl", textOrientation: "upright" },
    mongolian: { writingMode: "vertical-lr", textOrientation: "mixed" },
  };

  let state = { ...DEFAULTS };
  let readerEl = null;
  let listEl = null;
  let listItems = [];
  let savedOverflow = "";
  let escBound = false;
  let inlineMarks = [];
  let observer = null;
  let mutationTimer = 0;
  let resizeTimer = 0;
  let compactActive = false; // 本页是否按「保留原布局」处理（不持久化，每次 paint 重新判断）
  let compactCheckedAt = 0; // 动态加载后重新判断的节流时间戳

  /* 页面蒙古文替换：原件缓存 + 词库译文缓存 + 代次（防止异步回来时开关已关） */
  let mnBackups = []; // [{el, nodes:[{node, text}]}]，关掉后原样还回去
  let placeholderBackups = []; // [{el, text}]，输入框 placeholder 也是页面文字
  // 统一词库的只读索引：归一化原文 -> 蒙古文。一次加载全程复用，词库变动时整体失效。
  let mnIndex = null;
  let mnIndexPromise = null;
  function mnIndexFrom(data) {
    const map = new Map();
    for (const e of (data && data.entries) || []) {
      const zh = String(e.zh || "").trim();
      const mn = String(e.mn || "").trim();
      if (zh && mn) map.set(normTerm(zh), mn);
    }
    return map;
  }
  function ensureMnIndex() {
    if (mnIndex) return Promise.resolve(mnIndex);
    if (mnIndexPromise) return mnIndexPromise;
    mnIndexPromise = new Promise((resolve) => {
      loadGlossary((data) => {
        mnIndex = mnIndexFrom(data);
        resolve(mnIndex);
      });
    });
    return mnIndexPromise;
  }
  function invalidateMnIndex() {
    mnIndex = null;
    mnIndexPromise = null;
  }
  let mnGen = 0; // 每次重新 paint / 替换都 +1，旧任务自动作废
  let mnBusy = false;
  let mnRetry = false; // busy 期间又有新文字块进来，结束后补一次

  /* =========================== 提示条 =========================== */

  let toastEl = null;
  let toastTimer = 0;

  function toast(text, ms = 2800) {
    if (!document.body) return;
    if (!toastEl) {
      toastEl = document.createElement("div");
      toastEl.className = "vt-toast";
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = text;
    requestAnimationFrame(() => toastEl.classList.add("show"));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove("show"), ms);
  }

  /* =========================== 根变量 =========================== */

  function applyRootVars() {
    const root = document.documentElement;
    // 显示蒙古文时强制用蒙文自己的竖排方向（左起竖排），不受中文字向设置影响
    const d = state.showMn
      ? DIRECTIONS.mongolian
      : DIRECTIONS[state.direction] || DIRECTIONS["cjk-mixed"];
    root.style.setProperty("--vt-writing-mode", d.writingMode);
    root.style.setProperty("--vt-text-orientation", d.textOrientation);
    root.style.setProperty("--vt-line-height", String(state.lineHeight));
    root.style.setProperty("--vt-font-scale", String(state.scale));
    root.classList.toggle("vt-serif", !!state.serif && state.mode !== "inline");
    root.classList.toggle(
      "vt-mongolian-font",
      state.showMn || state.direction === "mongolian"
    );
    // 蒙古文横向显示：只影响蒙文显示点（词列 / 浮层 / 词库预览 / 划词 / 列表译文），
    // 中文竖排方向不变。默认关闭，保持原有竖排行为。
    root.classList.toggle("vt-mn-h", !!state.mnHorizontal);
  }

  /* =========================== 正文提取 =========================== */

  const CONTENT_SELECTORS = [
    "article",
    "main",
    "[role=main]",
    ".markdown-body",
    ".rich_media_content",
    ".article-content",
    ".article-body",
    ".post-content",
    ".entry-content",
    ".content-article",
    "#content",
    ".content",
  ];

  function textLen(el) {
    return el ? (el.innerText || "").replace(/\s/g, "").length : 0;
  }

  function linkChars(el) {
    let n = 0;
    el.querySelectorAll("a").forEach((a) => {
      n += (a.innerText || "").replace(/\s/g, "").length;
    });
    return n;
  }

  // 正文评分：字数 - 链接字数*2。导航块、卡片网格会因为链接多被压成低分
  function scoreNode(el) {
    const r = el.getBoundingClientRect();
    if (r.width < 220 || r.height < 120) return 0;
    const text = textLen(el);
    if (text < 120) return 0;
    return text - linkChars(el) * 2;
  }

  function pickContent() {
    let best = null;
    let bestScore = 0;

    for (const sel of CONTENT_SELECTORS) {
      let nodes;
      try {
        nodes = document.querySelectorAll(sel);
      } catch (e) {
        continue;
      }
      for (const el of nodes) {
        if (el.closest(".vt-reader")) continue;
        const s = scoreNode(el);
        if (s > bestScore) {
          bestScore = s;
          best = el;
        }
      }
    }
    if (bestScore >= 250) return best;

    let fallback = null;
    let max = 0;
    const all = document.body.querySelectorAll("div,section,article,td,main");
    for (let i = 0; i < all.length && i < 3000; i++) {
      const el = all[i];
      if (el.closest(".vt-reader")) continue;
      const s = scoreNode(el);
      if (s > max) {
        max = s;
        fallback = el;
      }
    }
    return max >= 250 ? fallback : null;
  }

  /* =========================== 阅读浮层 =========================== */

  const DROP =
    "script,style,noscript,iframe,form,input,textarea,select,button,nav," +
    "header,footer,aside,svg,canvas,video,audio,object,embed,link,meta";

  function sanitize(root) {
    root.querySelectorAll(DROP).forEach((n) => n.remove());

    for (const el of [root, ...root.querySelectorAll("*")]) {
      const tag = el.tagName;
      const keep = {};
      if (tag === "IMG") {
        const src = el.getAttribute("src") || el.getAttribute("data-src");
        if (src) {
          keep.src = src;
          if (el.getAttribute("alt")) keep.alt = el.getAttribute("alt");
        }
      } else if (tag === "A") {
        const href = el.getAttribute("href");
        if (href && !/^javascript:/i.test(href)) keep.href = href;
        keep.target = "_blank";
        keep.rel = "noopener noreferrer";
      }
      for (const attr of [...el.attributes]) el.removeAttribute(attr.name);
      for (const k in keep) el.setAttribute(k, keep[k]);
    }

    [...root.querySelectorAll("*")].reverse().forEach((el) => {
      if (["IMG", "BR", "HR"].includes(el.tagName)) return;
      if (!el.textContent.trim() && !el.querySelector("img")) el.remove();
    });
  }

  function openReader(showToast) {
    const src = pickContent();
    if (!src) return false;

    const body = document.createElement("div");
    body.className = "vt-reader-body";
    const clone = src.cloneNode(true);
    sanitize(clone);
    body.appendChild(clone);

    if (textLen(body) < MIN_CONTENT_CHARS) return false;

    const panel = document.createElement("div");
    panel.className = "vt-reader";

    const bar = document.createElement("div");
    bar.className = "vt-reader-bar";
    const label = document.createElement("span");
    label.textContent = "竖排阅读";

    const prog = document.createElement("span");
    prog.className = "vt-reader-prog";

    const trBtn = document.createElement("button");
    trBtn.type = "button";
    trBtn.textContent = "译成蒙古文";
    trBtn.addEventListener("click", () => translateReader(bar, trBtn));

    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "退出 (Esc)";
    close.addEventListener("click", () => {
      apply({ enabled: false });
      toast("已退出竖排阅读");
    });
    bar.append(label, prog, trBtn, close);

    panel.append(body, bar);
    document.documentElement.appendChild(panel);
    readerEl = panel;

    // 正文段落自动进词库
    const paras = [...body.querySelectorAll("p,li,h1,h2,h3,h4,blockquote")]
      .map((el) => (el.innerText || "").trim())
      .filter((t) => t.length >= 6);
    glossaryIngest(paras.slice(0, 300));

    savedOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";

    bindEsc();
    if (showToast) toast("已进入竖排阅读 · 左右滚动看后面的列 · Esc 退出", 3200);
    // 「页面显示蒙古文」开启时，浮层打开即自动整篇替换，不用再点按钮
    if (state.showMn) translateReader(bar, trBtn, { quiet: true });
    return true;
  }

  // 把整篇正文译成蒙古文：先查全局词库（整段命中就不调接口），没有才机译，结果自动入词库
  async function translateReader(bar, btn, opts = {}) {
    if (!readerEl) return;
    const body = readerEl.querySelector(".vt-reader-body");
    const prog = bar.querySelector(".vt-reader-prog");
    const blocks = [...body.querySelectorAll("p,li,h1,h2,h3,h4,blockquote,dd,dt,figcaption")].filter(
      (el) =>
        (el.innerText || "").trim().length >= 2 &&
        !el.querySelector("p,li,h1,h2,h3,h4,blockquote")
    );

    if (!blocks.length) {
      toast("没找到可翻译的段落");
      return;
    }

    btn.disabled = true;
    let done = 0;
    let hit = 0;
    let fail = 0;

    for (let i = 0; i < blocks.length; i++) {
      const el = blocks[i];
      // 记下原文，重复点「重新译」时不会把蒙古文再当汉字翻一遍
      const src = el.dataset.vtSrc || (el.innerText || "").trim();
      el.dataset.vtSrc = src;
      if (!src) continue;
      if (prog) prog.textContent = "翻译 " + (i + 1) + "/" + blocks.length;

      const cached = await glossaryFind(src);
      if (cached) {
        el.textContent = mnShown(cached.mn);
        hit++;
        done++;
        continue;
      }

      const res = await askNmg(src);
      if (!res.ok) {
        fail++;
        if (fail === 1 && !opts.quiet) reportNmgError(res);
        const auth = String(res.code || "") === "NO_TOKEN" || String(res.code) === "401";
        if (auth || fail >= 3) {
          if (prog)
            prog.textContent = auth
              ? "等待接入 API · 登录凭证写入后自动接入"
              : "已中止（连续失败）";
          if (auth && !opts.quiet) reportNmgError(res);
          break;
        }
        continue;
      }
      el.textContent = mnShown(res.text);
      glossaryAdd(src, res.text, "machine").catch(() => {});
      done++;
      await new Promise((r) => setTimeout(r, 260));
    }

    if (done > 0) {
      // 蒙古文是 vertical-lr（列从左往右），换成它自己该有的竖排方向
      const root = document.documentElement;
      root.style.setProperty("--vt-writing-mode", "vertical-lr");
      root.style.setProperty("--vt-text-orientation", "mixed");
      root.classList.add("vt-mongolian-font");
      if (readerEl) readerEl.scrollLeft = 0;
    }

    if (prog) {
      prog.textContent =
        "译完 " + done + "/" + blocks.length +
        (hit ? "（词库命中 " + hit + "）" : "") +
        (fail ? " 失败 " + fail : "");
    }
    btn.disabled = false;
    btn.textContent = done ? "重新译" : "译成蒙古文";
  }

  function closeReader() {
    if (readerEl) {
      readerEl.remove();
      readerEl = null;
      document.documentElement.style.overflow = savedOverflow;
    }
  }

  /* =========================== 文字列表 =========================== */
  // 把整页文字抽成清单：可搜索、可复制、可定位回原文、可一键转竖排

  const LIST_SELECTOR =
    "h1,h2,h3,h4,h5,h6,p,li,dd,dt,blockquote,td,th,figcaption,span,a,div," +
    "label,button,time,cite,strong,em,b,summary";
  const LIST_SKIP = ".vt-reader,.vt-list,.vt-toast,script,style,noscript";
  const LIST_MAX = 1500;

  function collectTextItems() {
    const items = [];
    const nodes = document.body.querySelectorAll(LIST_SELECTOR);

    for (const el of nodes) {
      if (items.length >= LIST_MAX) break;
      if (el.closest(LIST_SKIP)) continue;

      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") continue;

      // 一份文字只收一次：直接文本占主导的才算「这一个文字块」
      const own = directText(el);
      if (own.length < 2) continue;
      const total = (el.textContent || "").replace(/\s/g, "").length;
      if (total > 0 && own.length < total * 0.5) continue;

      const rect = el.getBoundingClientRect();
      if (rect.width < 4 || rect.height < 4) continue;

      const text = (el.innerText || "").replace(/\n{3,}/g, "\n\n").trim();
      if (text.length < 2) continue;

      items.push({ el, tag: el.tagName.toLowerCase(), text });
    }
    return items;
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.cssText = "position:fixed;top:-1000px;opacity:0";
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
      } catch (err) {}
      ta.remove();
      return true;
    }
  }

  function locateItem(el, panel) {
    panel.style.visibility = "hidden";
    try {
      el.scrollIntoView({ block: "center", inline: "center", behavior: "auto" });
    } catch (e) {}
    el.classList.add("vt-flash");
    setTimeout(() => el.classList.remove("vt-flash"), 1600);
    setTimeout(() => {
      panel.style.visibility = "";
    }, 1100);
  }

  function escapeHtml(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
    );
  }

  function listBtn(text, onClick, cls) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = text;
    if (cls) b.className = cls;
    b.addEventListener("click", onClick);
    return b;
  }

  function renderListItem(item, idx, panel) {
    const row = document.createElement("div");
    row.className = "vt-list-item";

    const no = document.createElement("span");
    no.className = "vt-list-no";
    no.textContent = String(idx + 1);

    const tag = document.createElement("span");
    tag.className = "vt-list-tag";
    tag.textContent = item.tag.toUpperCase();

    const text = document.createElement("span");
    text.className = "vt-list-text";
    text.textContent = item.text;

    // 词库里已存的蒙古文译文：竖排小列，开关打开后填充
    const mnCol = document.createElement("span");
    mnCol.className = "vt-list-mn";
    mnCol.lang = "mn";
    mnCol.title = "词库里已保存的蒙古文译文";

    const tools = document.createElement("span");
    tools.className = "vt-list-tools";
    const copy = listBtn("复制", (e) => {
      e.stopPropagation();
      copyText(item.text);
      toast("已复制这一条");
    });
    const jump = listBtn("定位", (e) => {
      e.stopPropagation();
      locateItem(item.el, panel);
    });
    tools.append(copy, jump);

    row.append(no, tag, text, mnCol, tools);
    row.__hay = (item.tag + " " + item.text).toLowerCase();
    row.__key = normTerm(item.text);
    text.addEventListener("click", () => row.classList.toggle("open"));
    return row;
  }

  function openList(showToast) {
    const items = collectTextItems();
    listItems = items;

    // 提取到的文字自动进词库（去重，最多 300 条/页）
    glossaryIngest(items.slice(0, 300).map((i) => i.text)).then((n) => {
      if (n) toast("已把 " + n + " 条新文字存入词库", 2600);
    });

    const panel = document.createElement("div");
    panel.className = "vt-list";

    const head = document.createElement("div");
    head.className = "vt-list-head";

    const title = document.createElement("span");
    title.className = "vt-list-title";
    const chars = items.reduce((n, it) => n + it.text.length, 0);
    title.innerHTML =
      "页面文字 <b>" + items.length + "</b> 条 · <b>" + chars.toLocaleString() + "</b> 字";

    const search = document.createElement("input");
    search.className = "vt-list-search";
    search.type = "search";
    search.placeholder = "筛选文字…";

    const vBtn = listBtn("竖排", () => {
      const on = panel.classList.toggle("vt-list-vertical");
      vBtn.classList.toggle("on", on);
      vBtn.textContent = on ? "横排" : "竖排";
    });
    const cBtn = listBtn("复制全部", () => {
      copyText(items.map((i) => i.text).join("\n"));
      toast("已复制全部文字");
    });
    let mnMap = null;
    const mnBtn = listBtn("显示译文", async () => {
      const on = panel.classList.toggle("show-mn");
      mnBtn.classList.toggle("on", on);
      mnBtn.textContent = on ? "隐藏译文" : "显示译文";
      if (!on) return;
      if (!mnMap) {
        mnMap = await new Promise((resolve) => {
          chrome.storage.local.get([GLOSSARY_KEY], (res) => {
            const m = new Map();
            const list = (res[GLOSSARY_KEY] && res[GLOSSARY_KEY].entries) || [];
            list.forEach((e) => {
              if ((e.mn || "").trim()) m.set(normTerm(e.zh), e.mn);
            });
            resolve(m);
          });
        });
      }
      let hit = 0;
      body.querySelectorAll(".vt-list-item").forEach((row) => {
        const el = row.querySelector(".vt-list-mn");
        const mn = mnMap.get(row.__key) || "";
        if (el) el.textContent = mnShown(mn);
        if (mn) {
          hit++;
          row.__hay += " " + mn.toLowerCase();
        }
      });
      toast("命中 " + hit + " 条译文，已按竖排显示在每条右侧（共 " + mnMap.size + " 条可用）", 3600);
    });
    const xBtn = listBtn("关闭 (Esc)", () => apply({ enabled: false }));

    head.append(title, search, vBtn, mnBtn, cBtn, xBtn);

    const body = document.createElement("div");
    body.className = "vt-list-body";

    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "vt-list-empty";
      empty.textContent = "这一页没有可提取的文字（可能是图片、画布或加密渲染）";
      body.appendChild(empty);
    } else {
      items.forEach((it, i) => body.appendChild(renderListItem(it, i, panel)));
    }

    panel.append(head, body);
    document.documentElement.appendChild(panel);
    listEl = panel;

    // 「页面显示蒙古文」模式下，清单右侧自动带出已入库的译文
    if (state.showMn) setTimeout(() => mnBtn.click(), 0);

    search.addEventListener("input", () => {
      const q = search.value.trim().toLowerCase();
      let shown = 0;
      body.querySelectorAll(".vt-list-item").forEach((row) => {
        const hit = !q || row.__hay.includes(q);
        row.style.display = hit ? "" : "none";
        if (hit) shown++;
      });
      title.innerHTML =
        "页面文字 <b>" + shown + "</b> / " + items.length + " 条 · <b>" +
        chars.toLocaleString() + "</b> 字";
    });

    bindEsc();
    if (showToast) {
      toast(
        items.length
          ? "已提取 " + items.length + " 条文字 · 点文字展开，点「定位」跳回原文"
          : "这一页没有可提取的文字",
        3200
      );
    }
    return true;
  }

  function closeList() {
    if (listEl) {
      listEl.remove();
      listEl = null;
    }
    listItems = [];
  }

  /* =========================== 词库 =========================== */
  // 汉字 ↔ 蒙古文对照表。全局只有一份（不按站点分），输入即自动保存。
  // 蒙古文暂时留空，查询时「有译文就优先用译文」。

  const GLOSSARY_KEY = "vt:glossary";

  let dictEl = null;
  let dictData = null;
  let importDialog = null;
  let dictTimer = 0;
  let dictSearch = "";
  let dictSavedAt = 0;

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  // 历史遗留词库键：早期版本曾按「局部/全局/蒙古文」分开存，现在一律并入 vt:glossary。
  // 除了白名单，也按数据形状识别任意 vt:* 的词库对象，避免漏掉没登记的旧键。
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
    // 纯映射：{ "中文": "蒙文" }；必须至少有一个中文/蒙文键，别把 API 配置当成词库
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

  function glossaryData(d) {
    const entries = d && Array.isArray(d.entries) ? vtNormalize(d.entries) : [];
    return {
      version: 1,
      updatedAt: (d && d.updatedAt) || 0,
      entries,
    };
  }

  let glossaryMigrated = false;

  function loadGlossary(cb) {
    if (glossaryMigrated) {
      chrome.storage.local.get([GLOSSARY_KEY], (res) => cb(glossaryData(res[GLOSSARY_KEY])));
      return;
    }
    glossaryMigrated = true;
    // 只在内容脚本启动时做一次全量扫描：把旧词库并进来并删掉旧键
    chrome.storage.local.get(null, (res) => {
      const all = res || {};
      const base = glossaryData(all[GLOSSARY_KEY]);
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
      const data = {
        version: 1,
        updatedAt: legacy.length || entries.length !== base.entries.length ? Date.now() : base.updatedAt,
        entries: vtNormalize(entries),
      };
      const finish = () => cb(data);
      if (!legacy.length && entries.length === base.entries.length) return finish();
      try {
        chrome.storage.local.remove(legacy, () => {
          chrome.storage.local.set({ [GLOSSARY_KEY]: data }, finish);
        });
      } catch (e) {
        chrome.storage.local.set({ [GLOSSARY_KEY]: data }, finish);
      }
    });
  }

  // data 可显式传入：一键操作在面板没打开时也能直接落盘，不必先建面板
  function persistGlossary(immediate, data) {
    const d = data || dictData;
    if (!d) return;
    clearTimeout(dictTimer);
    const run = () => {
      d.entries = vtNormalize(d.entries);
      d.updatedAt = Date.now();
      dictSavedAt = Date.now();
      try {
        chrome.storage.local.set({ [GLOSSARY_KEY]: d }, () => {
          const st = dictEl && dictEl.querySelector(".vt-dict-saved");
          if (st) st.textContent = "已保存 " + new Date().toLocaleTimeString().slice(0, 5);
        });
      } catch (e) {}
    };
    immediate ? run() : (dictTimer = setTimeout(run, 450));
  }

  function dictStats(data) {
    const list = ((data || dictData) && (data || dictData).entries) || [];
    const done = list.filter((e) => (e.mn || "").trim()).length;
    return { total: list.length, done, todo: list.length - done };
  }

  /* ---------- 统一词库：去重 + 译文冲突裁决（与 background.js 同策略） ----------
     来源优先级：人工录入 > 文件导入 > 机器翻译 > 页面提取。
     同优先级才比更新时间；空译文永远不能覆盖已有译文。 */
  const VT_SOURCE_RANK = { manual: 4, user: 4, import: 3, machine: 2, extract: 1 };
  function vtRank(source) {
    return VT_SOURCE_RANK[String(source || "").toLowerCase()] || 1;
  }

  // 返回 cur / inc 中应当保留的那条译文；cur 的 id 始终保留，避免面板行错乱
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
    const win =
      rb > ra || (rb === ra && (inc.updatedAt || 0) > (cur.updatedAt || 0)) ? inc : cur;
    return {
      ...win,
      id: cur.id || win.id,
      updatedAt: Math.max(cur.updatedAt || 0, inc.updatedAt || 0),
    };
  }

  // 把任意来源的条目归一成一张表：按归一化原文去重，冲突按 vtPrefer 裁决
  function vtNormalize(entries) {
    const out = [];
    const byKey = new Map();
    for (const raw of entries || []) {
      if (!raw) continue;
      const key = normTerm(raw.zh);
      if (!key) continue;
      const at = byKey.get(key);
      if (at === undefined) {
        // 保留原对象引用：词库面板的行里持有 entry，不能因为归一化就换成新对象
        out.push(raw);
        byKey.set(key, out.length - 1);
      } else {
        out[at] = vtPrefer(out[at], raw);
      }
    }
    return out;
  }

  function refreshDictHead() {
    if (!dictEl) return;
    const { total, done } = dictStats();
    const t = dictEl.querySelector(".vt-dict-title");
    if (t) {
      const todo = total - done;
      t.innerHTML =
        "词库 <b>" + total + "</b> 条 · 已译 <b>" + done + "</b> · 待译 <b>" + todo + "</b>";
    }
  }

  /* ---------- 与后台通信 + 一键接入 API ---------- */

  function sendBg(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, code: "NO_RES", msg: chrome.runtime.lastError.message });
          } else {
            resolve(res || { ok: false, code: "NO_RES", msg: "扩展没有响应" });
          }
        });
      } catch (e) {
        resolve({ ok: false, code: "ERR", msg: e.message });
      }
    });
  }

  const apiStatus = () => sendBg({ type: "NMG_STATUS" });
  const apiConnect = (extra) => sendBg({ type: "NMG_CONNECT", openLogin: true, ...(extra || {}) });
  let lastAutoConnect = 0;

  // 未接入时等用户登录：登录写 Cookie 的瞬间后台会自动接入，这里轮询到就继续翻译
  async function waitForApi(seconds, tick) {
    const deadline = Date.now() + seconds * 1000;
    while (Date.now() < deadline) {
      const st = await apiStatus();
      if (st.connected) return true;
      if (tick) tick(Math.ceil((deadline - Date.now()) / 1000));
      await ocSleep(2000);
    }
    return false;
  }

  // 调后台走已接入的 API；没接上就先自动接一次再重试，用户不必手动干预
  function askNmg(text) {
    const req = () =>
      sendBg({ type: "NMG_TRANSLATE", text, from: "zh_cn", to: "mon" });
    return req().then(async (res) => {
      const need =
        res.code === "NO_TOKEN" || String(res.code) === "401" || String(res.code) === "403";
      if (!need || Date.now() - lastAutoConnect < 60000) return res;
      lastAutoConnect = Date.now();
      const c = await apiConnect({});
      return c.connected ? req() : res;
    });
  }

  function reportNmgError(res) {
    if (res.code === 401 || res.code === "401" || res.code === 403) {
      toast("API 凭证失效 · 点「一键接入 API」重新接一次", 4200);
      return;
    }
    if (res.code === "NO_TOKEN" || res.needConnect) {
      toast("API 还没接入 · 点「一键接入 API」自动完成", 4200);
      return;
    }
    toast("翻译失败：" + (res.msg || res.code || "未知错误"), 3600);
  }

  async function translateRow(entry, zhInput, mnInput, btn, onDone) {
    const text = (entry.zh || "").trim();
    if (!text) {
      toast("先填汉字再翻译");
      return false;
    }
    btn.disabled = true;
    btn.textContent = "译中";
    const res = await askNmg(text);
    btn.disabled = false;
    btn.textContent = "译";
    if (!res.ok) {
      reportNmgError(res);
      return false;
    }
    if (!res.text) {
      toast("接口返回空译文");
      return false;
    }
    mnInput.value = res.text;
    entry.source = "machine";
    mnInput.dispatchEvent(new Event("input", { bubbles: true }));
    if (onDone) onDone();
    return true;
  }

  function dictRow(entry, idx) {
    const row = document.createElement("div");
    row.className = "vt-dict-row";
    row.dataset.id = entry.id;

    const no = document.createElement("span");
    no.className = "vt-dict-no";
    no.textContent = String(idx + 1);

    const zh = document.createElement("input");
    zh.className = "vt-dict-zh";
    zh.value = entry.zh || "";
    zh.placeholder = "中文原文（词或整段）";
    zh.spellcheck = false;

    const mn = document.createElement("input");
    mn.className = "vt-dict-mn";
    mn.value = entry.mn || "";
    mn.placeholder = "蒙古文译文";
    mn.spellcheck = false;
    mn.lang = "mn";

    // 蒙古文是竖写文字，横排输入框里看不出真实形态，这里给一列竖排预览
    const prev = document.createElement("span");
    prev.className = "vt-dict-preview";
    prev.title = "蒙古文竖排预览";

    const flag = document.createElement("span");
    flag.className = "vt-dict-flag";
    flag.textContent = "有译文";
    if (entry.from) {
      row.title = "来源：" + entry.from;
    }
    const todoFlag = document.createElement("span");
    todoFlag.className = "vt-dict-todo";
    todoFlag.textContent = "待译";

    const tr = document.createElement("button");
    tr.className = "vt-dict-tr";
    tr.type = "button";
    tr.title = "用奥云 AI 翻译成蒙古文";
    tr.textContent = "译";

    const del = document.createElement("button");
    del.className = "vt-dict-del";
    del.type = "button";
    del.title = "删除这一条";
    del.textContent = "×";

    const sync = () => {
      entry.updatedAt = Date.now();
      const has = !!(entry.mn || "").trim();
      row.classList.toggle("has-mn", has);
      prev.textContent = has ? mnShown(entry.mn) : "";
      todoFlag.style.display = has ? "none" : "";
      refreshDictHead();
      persistGlossary(false);
      applyDictFilter();
    };

    zh.addEventListener("input", (ev) => {
      entry.zh = zh.value;
      // 只有用户亲手改的才标成人工译文；程序回填（一键翻译）保持 machine
      if (ev.isTrusted && (entry.mn || "").trim()) entry.source = "manual";
      sync();
    });
    mn.addEventListener("input", (ev) => {
      entry.mn = mn.value;
      if (ev.isTrusted && (entry.mn || "").trim()) entry.source = "manual";
      sync();
    });
    del.addEventListener("click", () => {
      dictData.entries = dictData.entries.filter((e) => e.id !== entry.id);
      row.remove();
      renumberDict();
      refreshDictHead();
      persistGlossary(true);
      applyDictFilter();
    });

    tr.addEventListener("click", () => {
      translateRow(entry, zh, mn, tr, () => sync());
    });

    row.append(no, zh, mn, prev, flag, todoFlag, tr, del);
    if ((entry.mn || "").trim()) {
      row.classList.add("has-mn");
      prev.textContent = mnShown(entry.mn);
      todoFlag.style.display = "none";
    }
    prev.title = "点开蒙古文竖排大图（横排输入框看不出真实字形）";
    prev.addEventListener("click", () => {
      if ((entry.mn || "").trim()) openMnCard(entry.id);
      else mn.focus();
    });
    return row;
  }

  function renumberDict() {
    if (!dictEl) return;
    dictEl.querySelectorAll(".vt-dict-row").forEach((row, i) => {
      const no = row.querySelector(".vt-dict-no");
      if (no) no.textContent = String(i + 1);
    });
  }

  function applyDictFilter() {
    if (!dictEl) return;
    const q = dictSearch.trim().toLowerCase();
    let shown = 0;
    let shownDone = 0;
    dictEl.querySelectorAll(".vt-dict-row").forEach((row) => {
      const entry = dictData.entries.find((e) => e.id === row.dataset.id);
      if (!entry) return;
      const hay = ((entry.zh || "") + " " + (entry.mn || "")).toLowerCase();
      const hit = !q || hay.includes(q);
      row.style.display = hit ? "" : "none";
      if (hit) {
        shown++;
        if ((entry.mn || "").trim()) shownDone++;
      }
    });
    const t = dictEl.querySelector(".vt-dict-title");
    if (t && q) {
      const { total } = dictStats();
      t.innerHTML =
        "查询 <b>" + shown + "</b> / " + total + " 条 · 其中有译文 <b>" + shownDone + "</b> 条";
    } else {
      refreshDictHead();
    }
    const empty = dictEl.querySelector(".vt-dict-empty");
    if (empty) empty.style.display = shown ? "none" : "";
  }

  function addDictEntry(zh, mn) {
    const entry = { id: uid(), zh: zh || "", mn: mn || "", updatedAt: Date.now() };
    dictData.entries.push(entry);
    return entry;
  }

  function renderDictBody() {
    if (!dictEl) return;
    const body = dictEl.querySelector(".vt-dict-body");
    body.textContent = "";

    const empty = document.createElement("div");
    empty.className = "vt-dict-empty";
    empty.innerHTML =
      "译文库还是空的。<br />划词翻译、整篇「译成蒙古文」的结果都会自动写进这里；" +
      "也可以点「批量添加」把中文原文一行一条贴进来，译文列先留空，或直接点「译」生成。";
    body.appendChild(empty);

    dictData.entries.forEach((entry, i) => body.appendChild(dictRow(entry, i)));
    applyDictFilter();
  }

  /* ============ 三个「一键」：不依赖词库面板是否打开 ============
     popup、词库面板、消息入口都走这里。面板没打开时直接读写 storage，
     不再为了执行一个按钮而强行弹出面板；面板开着时额外把 UI 刷新一遍。 */

  let oneClickBusy = false;
  const OC_LABELS = { translate: "一键翻译", save: "一键保存", sync: "一键同步" };

  function ocSleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  // 面板开着用内存里的最新数据（含还没落盘的编辑）；没开就从 storage 现取
  function glossaryNow() {
    return dictData
      ? Promise.resolve(dictData)
      : new Promise((resolve) => loadGlossary(resolve));
  }

  async function oneClick(action, btn) {
    if (!OC_LABELS[action]) return;
    if (oneClickBusy) {
      toast("上一个一键操作还在跑，稍等一下");
      return;
    }
    oneClickBusy = true;
    const setBtn = (text, disabled) => {
      if (!btn) return;
      btn.disabled = !!disabled;
      btn.textContent = text || OC_LABELS[action];
    };
    setBtn(action === "sync" ? "同步中" : OC_LABELS[action], true);

    try {
      /* --- 一键保存：把防抖中的改动立刻落盘 --- */
      if (action === "save") {
        const d = await glossaryNow();
        persistGlossary(true, d);
        const { total, done } = dictStats(d);
        toast("已保存 " + total + " 条（已译 " + done + "）", 2400);
        return;
      }

      /* --- 一键同步：与 chrome.storage.sync 双向合并 --- */
      if (action === "sync") {
        const res = await new Promise((resolve) => {
          try {
            chrome.runtime.sendMessage({ type: "VT_SYNC" }, (r) =>
              resolve(r || { ok: false, msg: "后台无响应" })
            );
          } catch (e) {
            resolve({ ok: false, msg: e.message });
          }
        });
        if (!res.ok) {
          toast("同步失败：" + (res.msg || res.code || "未知错误"), 4200);
          return;
        }
        if (dictEl) await reloadDict();
        const t = new Date(res.at || Date.now()).toLocaleTimeString().slice(0, 5);
        setSyncLabel("已同步 " + t + " · " + res.count + " 条");
        toast("同步完成：" + res.count + " 条，云端已更新", 3200);
        return;
      }

      /* --- 一键翻译：先自动接入 API，再逐条补译文、自动入库 --- */
      if (action === "translate") {
        // 一键 = 接入 + 翻译，不用先去网站做任何设置
        const st = await apiStatus();
        if (!st.connected) {
          const c = await apiConnect({});
          if (!c.connected) {
            setBtn("等待接入", true);
            toast("已打开登录页 · 登录后自动接入并继续翻译（最多等 90 秒）", 6000);
            const ok = await waitForApi(90);
            if (!ok) {
              toast("还没检测到登录，登录后点「一键接入 API」再翻译", 5000);
              return;
            }
            toast("API 已接入，开始翻译", 2600);
          }
        }

        const d = await glossaryNow();
        const todo = d.entries.filter(
          (e) => (e.zh || "").trim() && !(e.mn || "").trim()
        );
        if (!todo.length) {
          toast("没有待翻译的条目（都有译文或都没填汉字）");
          return;
        }
        let done = 0;
        let fail = 0;
        let authErr = null;
        // 整库索引：同一原文若已在别处译过，直接复用，不重复请求接口
        const byKey = new Map();
        for (const x of d.entries) {
          const k = normTerm(x.zh);
          if (k && String(x.mn || "").trim() && !byKey.has(k)) byKey.set(k, x);
        }
        const syncRow = (e) => {
          if (!dictEl) return;
          const row = dictEl.querySelector('.vt-dict-row[data-id="' + e.id + '"]');
          const mn = row && row.querySelector(".vt-dict-mn");
          if (mn) {
            mn.value = e.mn;
            mn.dispatchEvent(new Event("input", { bubbles: true }));
          }
        };
        for (let i = 0; i < todo.length; i++) {
          const e = todo[i];
          const text = (e.zh || "").trim();
          setBtn("译 " + (i + 1) + "/" + todo.length, true);

          // 翻译前先查统一词库：同一原文在别处译过就直接复用，不发请求
          const key = normTerm(text);
          const cached = byKey.get(key);
          if (cached && String(cached.mn || "").trim()) {
            e.mn = cached.mn;
            e.source = cached.source || "import";
            e.updatedAt = Date.now();
            byKey.set(key, e);
            done++;
            invalidateMnIndex();
            syncRow(e);
            continue;
          }

          const res = await askNmg(text);
          if (res.ok && res.text) {
            e.mn = res.text;
            e.source = "machine";
            e.updatedAt = Date.now();
            byKey.set(key, e);
            done++;
            invalidateMnIndex();
            syncRow(e);
          } else {
            fail++;
            if (!authErr && (res.code === "NO_TOKEN" || String(res.code) === "401")) {
              authErr = res;
            }
          }
          if (fail >= 3 && done === 0) break; // 多半是没登录，别刷屏
          await ocSleep(350);
        }
        persistGlossary(true, d);
        if (dictEl) {
          renderDictBody();
          refreshDictHead();
        }
        if (authErr) {
          toast("API 凭证不可用 · 点「一键接入 API」重新接一次", 4200);
        } else {
          toast(
            "翻译完成：成功 " + done + " 条" + (fail ? "，失败 " + fail + " 条" : ""),
            3600
          );
        }
        return;
      }
    } catch (e) {
      toast("操作失败：" + (e.message || e), 3600);
    } finally {
      setBtn(OC_LABELS[action], false);
      oneClickBusy = false;
    }
  }

  function reloadDict() {
    return new Promise((resolve) => {
      loadGlossary((data) => {
        dictData = data;
        if (dictEl) {
          // 竖排模式下数据变了，先回到列表，避免看到旧译文
          if (dictEl.classList.contains("mn-mode")) {
            dictEl.classList.remove("mn-mode");
            const b = [...dictEl.querySelectorAll(".vt-dict-head button")].find(
              (x) => x.textContent === "返回列表"
            );
            if (b) { b.classList.remove("on"); b.textContent = "蒙文竖排"; }
            const v = dictEl.querySelector(".vt-dict-mn-view");
            const body = dictEl.querySelector(".vt-dict-body");
            if (v) v.hidden = true;
            if (body) body.hidden = false;
          }
          renderDictBody();
          refreshDictHead();
        }
        resolve();
      });
    });
  }

  function setSyncLabel(text) {
    if (!dictEl) return;
    const el = dictEl.querySelector(".vt-dict-sync");
    if (el) el.textContent = text;
  }

  // 词库面板上的「接入 API」按钮：状态跟着后台走，登录后自动点亮
  function setApiBtn(api) {
    if (!dictEl) return;
    const b = dictEl.querySelector(".vt-dict-api");
    if (!b) return;
    b.classList.toggle("is-on", !!api.connected);
    b.textContent = api.connected
      ? api.verified
        ? "API 已接入 ✓"
        : "API 已接入"
      : "一键接入 API";
    b.title = api.connected
      ? api.masked + " · " + (api.verifyMsg || "凭证已保存")
      : "自动读取登录凭证并实测接口";
  }

  async function connectApiFromPanel(btn) {
    const old = btn ? btn.textContent : "";
    if (btn) {
      btn.disabled = true;
      btn.textContent = "接入中…";
    }
    const res = await apiConnect({});
    if (btn) {
      btn.disabled = false;
      btn.textContent = old;
    }
    if (res.connected) {
      setApiBtn(res);
      toast("API 已接入 · " + (res.msg || "凭证已保存"), 3200);
    } else {
      toast("已打开登录页 · 登录完成会自动接入", 4200);
      // 后台在 Cookie 写入瞬间自动接入，这里只负责等状态并把按钮点亮
      waitForApi(90).then((ok) => {
        if (ok) apiStatus().then((st) => setApiBtn(st));
      });
    }
    return res;
  }

  /* ============ 词库文件：导出 / 导入 / 蒙古文显示 ============ */

  function downloadText(text, filename, mime) {
    try {
      const blob = new Blob([text], { type: mime || "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      return true;
    } catch (e) {
      toast("下载失败：" + e.message);
      return false;
    }
  }

  function readFileText(file) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result || ""));
      fr.onerror = () => reject(new Error("读取文件失败"));
      fr.readAsText(file, "utf-8");
    });
  }

  async function exportNow(format, opts = {}) {
    const res = await sendBg({
      type: "VT_EXPORT",
      format,
      scope: opts.scope || (dictEl && dictSearch.trim() ? "filtered" : "all"),
      query: dictSearch.trim(),
    });
    if (!res.ok) return toast("导出失败：" + (res.msg || "未知错误"));
    if (opts.copyOnly) {
      copyText(res.text);
      return toast("已复制 " + res.count + " 条为 JSON");
    }
    if (downloadText(res.text, res.filename, res.mime)) {
      toast("已导出 " + res.count + " 条 → " + res.filename, 3600);
    }
  }

  // 导入预览：先看解析出多少条、前几条长什么样，再决定「合并」还是「覆盖」
  async function showImportDialog(text, name) {
    const parsed = await sendBg({ type: "VT_IMPORT_PARSE", text, name });
    if (!parsed || !parsed.ok) {
      toast("导入失败：" + ((parsed && parsed.msg) || "文件无法解析"), 4200);
      return;
    }
    closeImportDialog();

    const wrap = document.createElement("div");
    wrap.className = "vt-import-mask";
    const box = document.createElement("div");
    box.className = "vt-import-box";

    const h = document.createElement("div");
    h.className = "vt-import-title";
    h.textContent = "导入词库文件";

    const info = document.createElement("div");
    info.className = "vt-import-info";
    info.innerHTML =
      "<b>" + escapeHtml(name || "词库文件") + "</b> · " +
      String(parsed.kind || "文件").toUpperCase() + " · 解析出 <b>" +
      parsed.items.length + "</b> 条";

    const pre = document.createElement("div");
    pre.className = "vt-import-preview";
    pre.textContent = parsed.previewText ||
      parsed.items.slice(0, 3).map((r) => r.zh + (r.mn ? " → " + r.mn : "")).join("\n") || "（无预览）";

    const modes = document.createElement("div");
    modes.className = "vt-import-modes";
    const mkRadio = (val, label, desc, checked) => {
      const l = document.createElement("label");
      const i = document.createElement("input");
      i.type = "radio";
      i.name = "vt-import-mode";
      i.value = val;
      i.checked = !!checked;
      const s = document.createElement("span");
      s.innerHTML = "<b>" + label + "</b><i>" + desc + "</i>";
      l.append(i, s);
      return l;
    };
    modes.append(
      mkRadio("merge", "合并", "保留现有词库，按原文去重；有译文优先补进来", true),
      mkRadio("replace", "覆盖", "清空当前词库，只保留这个文件里的内容", false)
    );

    const ops = document.createElement("div");
    ops.className = "vt-import-ops";
    const ok = listBtn("确认导入", async () => {
      const mode = box.querySelector('input[name="vt-import-mode"]:checked').value;
      ok.disabled = true;
      ok.textContent = "导入中…";
      const res = await sendBg({ type: "VT_IMPORT", text, name, mode });
      closeImportDialog();
      if (!res.ok) return toast("导入失败：" + (res.msg || "未知错误"), 4200);
      if (dictEl) await reloadDict();
      toast(
        "导入完成：新增 " + res.added + " · 更新 " + res.updated + " · 跳过 " +
        res.skipped + " · 共 " + res.total + " 条" +
        (res.mode === "replace" ? "（已覆盖）" : ""),
        5000
      );
    });
    const cancel = listBtn("取消", () => closeImportDialog());
    ops.append(ok, cancel);
    box.append(h, info, pre, modes, ops);
    wrap.append(box);
    wrap.addEventListener("click", (e) => {
      if (e.target === wrap) closeImportDialog();
    });
    document.documentElement.appendChild(wrap);
    importDialog = wrap;
  }

  function closeImportDialog() {
    if (importDialog) {
      importDialog.remove();
      importDialog = null;
    }
  }

  async function handleImportFiles(files) {
    const f = files && files[0];
    if (!f) return;
    if (f.size > 5 * 1024 * 1024) return toast("文件超过 5MB，请拆分后再导入", 4200);
    try {
      toast("正在读取 " + f.name + "…", 2200);
      const text = await readFileText(f);
      await showImportDialog(text, f.name);
    } catch (e) {
      toast("读取失败：" + e.message, 3600);
    }
  }

  /* ---------- 蒙古文真正竖排显示 ---------- */

  let mnCard = null;
  let mnCardIdx = 0;
  let mnCardScale = 1;

  function mnEntries() {
    return (dictData && dictData.entries ? dictData.entries : []).filter(
      (e) => (e.mn || "").trim()
    );
  }

  function renderMnCard() {
    if (!mnCard) return;
    const list = mnEntries();
    if (!list.length) return closeMnCard();
    if (mnCardIdx >= list.length) mnCardIdx = list.length - 1;
    if (mnCardIdx < 0) mnCardIdx = 0;
    const e = list[mnCardIdx];
    const zh = mnCard.querySelector(".vt-mnc-zh");
    const body = mnCard.querySelector(".vt-mnc-text");
    const pos = mnCard.querySelector(".vt-mnc-pos");
    zh.textContent = e.zh || "";
    body.textContent = mnShown(e.mn);
    body.style.fontSize = 30 * mnCardScale + "px";
    pos.textContent = mnCardIdx + 1 + " / " + list.length;
  }

  function closeMnCard() {
    if (mnCard) {
      mnCard.remove();
      mnCard = null;
    }
  }

  function openMnCard(id) {
    closeMnCard();
    const list = mnEntries();
    const idx = list.findIndex((e) => e.id === id);
    if (idx < 0) return toast("这一条还没有蒙古文译文");
    mnCardIdx = idx;
    mnCardScale = 1;

    const card = document.createElement("div");
    card.className = "vt-mn-card";
    const bar = document.createElement("div");
    bar.className = "vt-mnc-bar";
    const title = document.createElement("span");
    title.className = "vt-mnc-title";
    title.textContent = "蒙古文竖排预览";
    const pos = document.createElement("span");
    pos.className = "vt-mnc-pos";
    const prev = listBtn("上一条", () => { mnCardIdx--; renderMnCard(); });
    const next = listBtn("下一条", () => { mnCardIdx++; renderMnCard(); });
    const small = listBtn("A-", () => { mnCardScale = Math.max(0.6, mnCardScale - 0.15); renderMnCard(); });
    const big = listBtn("A+", () => { mnCardScale = Math.min(2.4, mnCardScale + 0.15); renderMnCard(); });
    const copy = listBtn("复制蒙文", () => {
      copyText(mnEntries()[mnCardIdx].mn || "");
      toast("已复制蒙古文");
    });
    const close = listBtn("关闭", () => closeMnCard());
    bar.append(title, pos, prev, next, small, big, copy, close);

    const zh = document.createElement("div");
    zh.className = "vt-mnc-zh";
    const body = document.createElement("div");
    body.className = "vt-mnc-text";
    body.lang = "mn";
    const tip = document.createElement("div");
    tip.className = "vt-mnc-tip";
    tip.textContent = "传统蒙古文按列从左往右书写；若显示成方框，说明系统缺蒙古文字体（Windows 自带 Mongolian Baiti）。双击竖排文字可复制。";
    body.addEventListener("dblclick", () => {
      copyText(mnEntries()[mnCardIdx].mn || "");
      toast("已复制蒙古文");
    });

    card.append(bar, zh, body, tip);
    document.documentElement.appendChild(card);
    mnCard = card;
    renderMnCard();
  }

  // 整库竖排模式：每条一列，汉字在上、蒙文竖排在下面
  function toggleMnMode(panel, btn) {
    const on = !panel.classList.contains("mn-mode");
    panel.classList.toggle("mn-mode", on);
    btn.classList.toggle("on", on);
    btn.textContent = on ? "返回列表" : "蒙文竖排";
    const view = panel.querySelector(".vt-dict-mn-view");
    const body = panel.querySelector(".vt-dict-body");
    if (!on) {
      if (view) view.hidden = true;
      body.hidden = false;
      return;
    }
    body.hidden = true;
    let v = view;
    if (!v) {
      v = document.createElement("div");
      v.className = "vt-dict-mn-view";
      panel.insertBefore(v, body.nextSibling);
    }
    v.hidden = false;
    v.textContent = "";
    const list = mnEntries();
    if (!list.length) {
      const empty = document.createElement("div");
      empty.className = "vt-dict-empty";
      empty.textContent = "还没有蒙古文译文。先「一键接入 API」，再「一键翻译」，或直接导入词库文件。";
      v.appendChild(empty);
      return;
    }
    list.forEach((e, i) => {
      const col = document.createElement("div");
      col.className = "vt-dict-mn-col";
      col.title = "点击查看大图";
      const no = document.createElement("div");
      no.className = "vt-mn-col-no";
      no.textContent = String(i + 1);
      const zh = document.createElement("div");
      zh.className = "vt-mn-col-zh";
      zh.textContent = e.zh || "";
      const mn = document.createElement("div");
      mn.className = "vt-mn-col-mn";
      mn.lang = "mn";
      mn.textContent = mnShown(e.mn);
      col.append(no, zh, mn);
      col.addEventListener("click", () => openMnCard(e.id));
      v.appendChild(col);
    });
  }

  function openDict() {
    closeDict();
    loadGlossary((data) => {
      dictData = data; // 不预置任何词条，空表配空状态提示

      const panel = document.createElement("div");
      panel.className = "vt-dict";

      const head = document.createElement("div");
      head.className = "vt-dict-head";

      const title = document.createElement("span");
      title.className = "vt-dict-title";

      const saved = document.createElement("span");
      saved.className = "vt-dict-saved";
      saved.textContent = "自动保存";

      const search = document.createElement("input");
      search.className = "vt-dict-search";
      search.type = "search";
      search.placeholder = "全局查询：汉字或蒙古文…";

      const addBtn = listBtn("添加一行", () => {
        addDictEntry("", "");
        renderDictBody();
        persistGlossary(true);
        const rows = dictEl.querySelectorAll(".vt-dict-row");
        const last = rows[rows.length - 1];
        if (last) last.querySelector(".vt-dict-zh").focus();
      });
      const bulkBtn = listBtn("批量添加", () => {
        const box = dictEl.querySelector(".vt-dict-bulk");
        box.hidden = !box.hidden;
        if (!box.hidden) box.querySelector("textarea").focus();
      });
      const syncLabel = document.createElement("span");
      syncLabel.className = "vt-dict-sync";
      syncLabel.textContent = "未同步";

      const apiBtn = listBtn("一键接入 API", () => connectApiFromPanel(apiBtn));
      apiBtn.classList.add("vt-dict-api");
      const saveBtn = listBtn("一键保存", () => oneClick("save", saveBtn));
      const syncBtn = listBtn("一键同步", () => oneClick("sync", syncBtn));
      const fillBtn = listBtn("一键翻译", () => oneClick("translate", fillBtn));
      const fileInput = document.createElement("input");
      fileInput.type = "file";
      fileInput.className = "vt-dict-file";
      fileInput.accept = ".json,.csv,.txt,application/json,text/csv,text/plain";
      fileInput.hidden = true;
      fileInput.addEventListener("change", () => {
        handleImportFiles(fileInput.files);
        fileInput.value = "";
      });

      const importBtn = listBtn("导入文件", () => fileInput.click());
      const exportWrap = document.createElement("span");
      exportWrap.className = "vt-dict-export";
      const exportBtn = listBtn("导出 ▾", () => {
        exportMenu.hidden = !exportMenu.hidden;
      });
      const exportMenu = document.createElement("div");
      exportMenu.className = "vt-dict-export-menu";
      exportMenu.hidden = true;
      const mkExport = (label, format, opts) =>
        listBtn(label, () => {
          exportMenu.hidden = true;
          exportNow(format, opts || {});
        });
      exportMenu.append(
        mkExport("JSON 文件 · 完整词库", "json"),
        mkExport("CSV 文件 · Excel 可开", "csv"),
        mkExport("TXT · 原文⇥译文", "txt"),
        mkExport("只导出当前查询结果 (JSON)", "json", { scope: "filtered" }),
        mkExport("复制 JSON 到剪贴板", "json", { copyOnly: true })
      );
      exportWrap.append(exportBtn, exportMenu);

      const mnModeBtn = listBtn("蒙文竖排", () => toggleMnMode(panel, mnModeBtn));
      const closeBtn = listBtn("关闭 (Esc)", () => closeDict());

      head.append(
        title,
        saved,
        syncLabel,
        search,
        addBtn,
        bulkBtn,
        apiBtn,
        fillBtn,
        saveBtn,
        syncBtn,
        importBtn,
        exportWrap,
        mnModeBtn,
        closeBtn,
        fileInput
      );

      const bulk = document.createElement("div");
      bulk.className = "vt-dict-bulk";
      bulk.hidden = true;
      const ta = document.createElement("textarea");
      ta.placeholder = "每行一个汉字/词，例如：\n蒙古文\n竖排\n排版\n字母";
      const bulkOps = document.createElement("div");
      bulkOps.className = "vt-dict-bulk-ops";
      const ok = listBtn("导入", () => {
        const lines = ta.value
          .split(/\r?\n/)
          .map((x) => x.trim())
          .filter(Boolean);
        let added = 0;
        const exist = new Set(dictData.entries.map((e) => (e.zh || "").trim()));
        lines.forEach((line) => {
          if (exist.has(line)) return;
          exist.add(line);
          addDictEntry(line, "");
          added++;
        });
        ta.value = "";
        bulk.hidden = true;
        renderDictBody();
        persistGlossary(true);
        toast(added ? "已导入 " + added + " 条" : "没有新增（可能都重复了）");
      });
      const cancel = listBtn("取消", () => {
        ta.value = "";
        bulk.hidden = true;
      });
      bulkOps.append(ok, cancel);
      bulk.append(ta, bulkOps);

      const body = document.createElement("div");
      body.className = "vt-dict-body";

      panel.append(head, bulk, body);
      document.documentElement.appendChild(panel);
      dictEl = panel;

      // 拖拽词库文件到面板即可导入
      let dragDepth = 0;
      panel.addEventListener("dragenter", (e) => {
        if (!e.dataTransfer || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        dragDepth++;
        panel.classList.add("vt-drop");
      });
      panel.addEventListener("dragover", (e) => {
        if (e.dataTransfer && e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
        }
      });
      panel.addEventListener("dragleave", () => {
        dragDepth = Math.max(0, dragDepth - 1);
        if (!dragDepth) panel.classList.remove("vt-drop");
      });
      panel.addEventListener("drop", (e) => {
        e.preventDefault();
        dragDepth = 0;
        panel.classList.remove("vt-drop");
        handleImportFiles(e.dataTransfer && e.dataTransfer.files);
      });

      search.addEventListener("input", () => {
        dictSearch = search.value;
        applyDictFilter();
      });

      renderDictBody();
      search.focus();
      apiStatus().then((st) => setApiBtn(st));

      try {
        chrome.runtime.sendMessage({ type: "VT_SYNC_STATUS" }, (st) => {
          if (st && st.ok && st.cloud) {
            const t = new Date(st.cloud.at || Date.now()).toLocaleTimeString().slice(0, 5);
            setSyncLabel("云端 " + st.cloud.count + " 条 · " + t);
          }
        });
      } catch (e) {}
    });
  }

  function runDictAction(action) {
    if (!dictEl) return false;
    if (action === "connect") {
      const b = dictEl.querySelector(".vt-dict-api");
      if (!b) return false;
      b.click();
      return true;
    }
    if (!OC_LABELS[action]) return false;
    const label = OC_LABELS[action];
    const hit = [...dictEl.querySelectorAll(".vt-dict-head button")].find((b) => {
      const t = b.textContent || "";
      return t === label || (action === "translate" && t.startsWith("译 "));
    });
    if (!hit) return false;
    hit.click();
    return true;
  }

  function handleDictAction(action) {
    // 面板开着就点面板上的按钮（保留进度反馈）；没开也照样执行，不强行弹面板
    if (action === "export") return exportNow("json");
    if (action === "import") {
      if (dictEl) {
        const f = dictEl.querySelector(".vt-dict-file");
        if (f) return f.click();
      }
      return; // popup 自己带文件选择器
    }
    if (runDictAction(action)) return;
    if (action === "connect") return apiConnect({});
    oneClick(action);
  }

  function closeDict() {
    clearTimeout(dictTimer);
    closeImportDialog();
    closeMnCard();
    if (dictEl) {
      dictEl.remove();
      dictEl = null;
    }
    dictData = null;
    dictSearch = "";
  }

  /* =========================== 划词翻译 =========================== */
  // 选中文字 → 浮出「译」→ 先查全局词库（任何网站存过的译文都能命中）
  // → 命中直接用（标「词库」）；没命中走奥云 AI 机译（标「机译」），可一键存入词库

  const PREFS_KEY = "vt:prefs";
  const SEL_MAX_LEN = 300;
  const TERM_MAX_LEN = 12; // 不超过这个长度才当作「词条」沉淀

  let prefs = { selectionTranslate: true, autoSaveMachine: false };
  let selBtn = null;
  let selCard = null;
  let selText = "";
  let selRange = null;

  function loadPrefs() {
    try {
      chrome.storage.local.get([PREFS_KEY], (res) => {
        const p = res[PREFS_KEY];
        if (p) prefs = { ...prefs, ...p };
      });
    } catch (e) {}
  }

  function savePrefs() {
    try {
      chrome.storage.local.set({ [PREFS_KEY]: prefs });
    } catch (e) {}
  }

  // 全局词库查询：忽略空格与标点，汉字/蒙古文都能查
  function normTerm(t) {
    return String(t || "")
      .replace(/[\s\u3000]+/g, "")
      .replace(/[，。、；：！？,.;:!?「」『』（）()\[\]【】"'"'…—-]/g, "")
      .toLowerCase();
  }

  // 传统蒙古文竖排时，每个词前面都要放一个窄不换行空格（U+202F）再交给字体做
  // 字形组合，否则部分字体/浏览器会把首字当成中间形，显示成断笔或方框。
  // 只在「显示」时加，词库里存的仍然是干净的原文译文；复制出去的也是干净译文。
  const MN_LEAD = "\u202f";
  // 断词只认「空格」：普通空白、U+202F、U+3000 都算词间空格。
  // ZWJ(U+200D)、变体选择符(U+180B~180F)、MVS 属于词内连写成分，绝不能拆。
  const MN_SPLIT = /[\s\u3000]+/u;
  const MN_ZERO = /[\u180b-\u180f\u200b-\u200f\ufeff]/u;

  function mnWords(mn) {
    return String(mn || "")
      .split(MN_SPLIT)
      .map((w) => w.trim())
      .filter(Boolean);
  }

  function mnShown(mn) {
    const words = mnWords(mn);
    if (!words.length) return String(mn || "");
    return words.map((w) => MN_LEAD + w).join(" ");
  }

  // 估算一列要占多少「字高」：零宽控制符不占高度
  function mnGlyphCount(s) {
    let n = 0;
    for (const ch of String(s)) if (!MN_ZERO.test(ch)) n++;
    return n;
  }

  // 「一词一列、整体横向」：只在空格处分词，词内绝不折断；
  // 每词前都有 U+202F；所有词共用一个按可用高度自适应缩放的字号，
  // 放不下时只让 UI 适度长高，不裁切、不缩小到看不清。
  function mnWordFragment(mn, opts) {
    const words = mnWords(mn);
    const k = (opts && opts.scale) || 1;
    const base = k * Math.max(11, Math.min((opts && opts.font) || 14, 16));
    const cap = k * Math.max(48, Math.min((opts && opts.cap) || 108, 168));
    const frag = document.createDocumentFragment();
    if (!words.length) {
      frag.appendChild(document.createTextNode(mnShown(mn)));
      return { frag, font: base, height: Math.ceil(base * 2) };
    }
    // 横排模式：字号用原字号，不按竖排列高压缩（8px 横着看不清）；
    // 词仍各自成 span、前面带 U+202F，保证关掉开关能无缝回到竖排。
    if (state.mnHorizontal) {
      words.forEach((w, i) => {
        if (i) frag.appendChild(document.createTextNode(" "));
        const span = document.createElement("span");
        span.className = "vt-mn-word";
        span.textContent = MN_LEAD + w;
        frag.appendChild(span);
      });
      return { frag, font: base, height: Math.ceil(base * 1.4) };
    }
    const maxGlyphs = Math.max.apply(
      null,
      words.map((w) => mnGlyphCount(MN_LEAD + w))
    );
    let font = Math.min(base, cap / (maxGlyphs * 1.08));
    font = Math.max(8 * k, Math.round(font * 100) / 100);
    const height = Math.ceil(maxGlyphs * font * 1.08) + 2;
    words.forEach((w, i) => {
      if (i) frag.appendChild(document.createTextNode(" ")); // 唯一的换行机会
      const span = document.createElement("span");
      span.className = "vt-mn-word";
      span.textContent = MN_LEAD + w;
      frag.appendChild(span);
    });
    return { frag, font, height };
  }

  function glossaryFind(text) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get([GLOSSARY_KEY], (res) => {
          const g = res[GLOSSARY_KEY];
          const list = (g && g.entries) || [];
          const key = normTerm(text);
          if (!key) return resolve(null);
          const hit = list.find(
            (e) => (e.mn || "").trim() && (normTerm(e.zh) === key || normTerm(e.mn) === key)
          );
          resolve(hit || null);
        });
      } catch (e) {
        resolve(null);
      }
    });
  }

  const GLOSSARY_MAX = 5000;

  // 提取到的文字统一入库：一张表、按归一化文本去重、记录来源站点
  // 这是唯一的词库写入入口，不再区分「局部/全局/蒙古文」
  function glossaryIngest(texts, from) {
    return new Promise((resolve) => {
      const list = (texts || [])
        .map((t) => String(t || "").trim())
        .filter((t) => t.length >= 2);
      if (!list.length) return resolve(0);

      chrome.storage.local.get([GLOSSARY_KEY], (res) => {
        const data =
          res[GLOSSARY_KEY] && Array.isArray(res[GLOSSARY_KEY].entries)
            ? res[GLOSSARY_KEY]
            : { version: 1, updatedAt: 0, entries: [] };
        if (data.entries.length >= GLOSSARY_MAX) return resolve(0);

        const seen = new Set(data.entries.map((e) => normTerm(e.zh)));
        const host = from || location.hostname || location.protocol;
        let added = 0;

        for (const t of list) {
          if (data.entries.length >= GLOSSARY_MAX) break;
          const key = normTerm(t);
          if (!key || seen.has(key)) continue;
          seen.add(key);
          data.entries.push({
            id: uid(),
            zh: t,
            mn: "",
            source: "extract",
            from: host,
            updatedAt: Date.now(),
          });
          added++;
        }

        if (!added) return resolve(0);
        data.entries = vtNormalize(data.entries);
        data.updatedAt = Date.now();
        chrome.storage.local.set({ [GLOSSARY_KEY]: data }, () => resolve(added));
      });
    });
  }

  // 唯一的译文写回入口。已存在词条时按来源优先级裁决，机器译文不会覆盖人工译文。
  function glossaryAdd(zh, mn, source) {
    return new Promise((resolve) => {
      const text = String(zh || "").trim();
      const translation = String(mn || "").trim();
      const key = normTerm(text);
      if (!key || !translation) return resolve(false);
      chrome.storage.local.get([GLOSSARY_KEY], (res) => {
        const data =
          res[GLOSSARY_KEY] && Array.isArray(res[GLOSSARY_KEY].entries)
            ? res[GLOSSARY_KEY]
            : { version: 1, updatedAt: 0, entries: [] };
        const idx = data.entries.findIndex((e) => normTerm(e.zh) === key);
        if (idx >= 0) {
          const cur = data.entries[idx];
          const merged = vtPrefer(cur, {
            zh: text,
            mn: translation,
            source: source || "machine",
            updatedAt: Date.now(),
          });
          // 原地合并，保留面板行持有的对象引用
          Object.assign(cur, merged, { id: cur.id, zh: cur.zh || text });
        } else {
          if (data.entries.length >= GLOSSARY_MAX) return resolve(false);
          data.entries.push({
            id: uid(),
            zh: text,
            mn: translation,
            source: source || "machine",
            from: location.hostname || location.protocol,
            updatedAt: Date.now(),
          });
        }
        data.entries = vtNormalize(data.entries);
        data.updatedAt = Date.now();
        chrome.storage.local.set({ [GLOSSARY_KEY]: data }, () => resolve(true));
      });
    });
  }

  /* ---------------------- 选中文字上的「译」 ---------------------- */

  function hideSelBtn() {
    if (selBtn) {
      selBtn.remove();
      selBtn = null;
    }
  }

  function inOwnUI(node) {
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    return !!(el && el.closest(".vt-reader,.vt-list,.vt-dict,.vt-sel-btn,.vt-sel-card"));
  }

  function onSelectionChange() {
    if (!prefs.selectionTranslate) {
      hideSelBtn();
      return;
    }
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
      hideSelBtn();
      return;
    }
    const text = sel.toString().trim();
    if (!text || text.length > SEL_MAX_LEN || inOwnUI(sel.anchorNode)) {
      hideSelBtn();
      return;
    }
    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (!rect || (!rect.width && !rect.height)) {
      hideSelBtn();
      return;
    }
    selText = text;
    try {
      selRange = range.cloneRange();
    } catch (e) {
      selRange = null;
    }
    showSelBtn(rect, text);
  }

  function showSelBtn(rect, text) {
    if (!selBtn) {
      selBtn = document.createElement("button");
      selBtn.className = "vt-sel-btn";
      selBtn.type = "button";
      selBtn.title = "翻译成蒙古文";
      selBtn.textContent = "译";
      selBtn.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const r = selBtn.getBoundingClientRect();
        translateSelection(text, r, selRange);
        hideSelBtn();
      });
      document.documentElement.appendChild(selBtn);
    }
    const top = Math.min(Math.max(8, rect.bottom + 6), window.innerHeight - 44);
    const left = Math.min(Math.max(8, rect.right - 18), window.innerWidth - 44);
    selBtn.style.top = top + "px";
    selBtn.style.left = left + "px";
  }

  /* ---------------------- 结果卡片 ---------------------- */

  function closeSelCard() {
    if (selCard) {
      selCard.remove();
      selCard = null;
    }
  }

  function selCardShell(rect) {
    closeSelCard();
    const card = document.createElement("div");
    card.className = "vt-sel-card";
    document.documentElement.appendChild(card);

    const W = 272;
    const H = 250;
    let left = Math.min(Math.max(10, rect.left - 8), window.innerWidth - W - 10);
    let top = rect.bottom + 10;
    if (top + H > window.innerHeight) top = Math.max(10, rect.top - H - 10);
    card.style.left = left + "px";
    card.style.top = top + "px";
    selCard = card;
    return card;
  }

  async function translateSelection(text, rect, range) {
    // 收起选区高亮，避免和卡片抢视觉（范围先克隆下来，后面「替换原文」要用）
    let savedRange = range || null;
    try {
      const sel = window.getSelection();
      if (sel && sel.rangeCount) {
        if (!savedRange) savedRange = sel.getRangeAt(0).cloneRange();
        sel.removeAllRanges();
      }
    } catch (e) {}

    const card = selCardShell(rect);

    const head = document.createElement("div");
    head.className = "vt-sel-head";
    const src = document.createElement("span");
    src.className = "vt-sel-src";
    src.textContent = text.slice(0, 40);
    const badge = document.createElement("span");
    badge.className = "vt-sel-badge";
    badge.textContent = "查询中";
    const x = document.createElement("button");
    x.className = "vt-sel-x";
    x.type = "button";
    x.textContent = "×";
    x.addEventListener("click", closeSelCard);
    head.append(src, badge, x);

    const body = document.createElement("div");
    body.className = "vt-sel-body";
    body.textContent = "…";

    card.append(head, body);

    // 1) 先查全局词库
    const hit = await glossaryFind(text);
    if (hit) {
      badge.textContent = hit.source === "machine" ? "词库·机译" : "词库";
      badge.classList.add("hit");
      renderResult(card, body, hit.mn, { glossary: true });
      return;
    }

    // 2) 词库没有 → 机译
    badge.textContent = "机译中";
    const res = await askNmg(text);
    if (!res.ok) {
      badge.textContent = "失败";
      badge.classList.add("err");
      body.textContent =
        res.code === "NO_TOKEN" || res.code === 401
          ? "未登录奥云 AI，先登录再试（点这里）"
          : "翻译失败：" + (res.msg || res.code);
      body.classList.add("err");
      body.addEventListener("click", () => {
        chrome.runtime.sendMessage({ type: "NMG_OPEN_LOGIN" });
      });
      return;
    }
    badge.textContent = "机译";
    // 译文自动进全局词库：下次任何网站遇到同样的文字，直接命中，不再调接口
    glossaryAdd(text, res.text, "machine").catch(() => {});
    renderResult(card, body, res.text, {
      machine: true,
      src: text,
      range: savedRange,
      autoSaved: true,
    });
  }

  function renderResult(card, body, mn, opts) {
    body.textContent = "";
    body.classList.remove("err");

    const box = document.createElement("div");
    box.className = "vt-sel-mn";
    box.textContent = mn ? mnShown(mn) : "（空）";
    body.appendChild(box);

    const ops = document.createElement("div");
    ops.className = "vt-sel-ops";

    const copy = document.createElement("button");
    copy.type = "button";
    copy.textContent = "复制";
    copy.addEventListener("click", () => {
      copyText(mn);
      toast("已复制译文");
    });
    ops.appendChild(copy);

    if (opts.range) {
      const rep = document.createElement("button");
      rep.type = "button";
      rep.textContent = "替换原文";
      rep.addEventListener("click", () => {
        try {
          opts.range.deleteContents();
          const node = document.createTextNode(mnShown(mn));
          opts.range.insertNode(node);
          toast("已替换为蒙古文");
          closeSelCard();
        } catch (e) {
          toast("替换失败：" + e.message);
        }
      });
      ops.appendChild(rep);
    }

    if (opts.autoSaved) {
      const tip = document.createElement("span");
      tip.className = "vt-sel-saved";
      tip.textContent = "已自动存入词库";
      ops.appendChild(tip);
    }

    box.addEventListener("dblclick", () => {
      copyText(mn);
      toast("已复制译文");
    });

    body.appendChild(ops);
  }

  function bindSelection() {
    if (window.__vtSelBound) return;
    window.__vtSelBound = true;
    document.addEventListener("mouseup", () => setTimeout(onSelectionChange, 10), true);
    document.addEventListener("keyup", (e) => {
      if (e.shiftKey || e.key === "Escape") setTimeout(onSelectionChange, 10);
    });
    document.addEventListener("mousedown", (e) => {
      const t = e.target;
      if (t && t.closest && t.closest(".vt-sel-btn,.vt-sel-card")) return;
      hideSelBtn();
      if (!t || !t.closest || !t.closest(".vt-sel-card")) closeSelCard();
    }, true);
    window.addEventListener("scroll", () => {
      hideSelBtn();
    }, true);
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        hideSelBtn();
        closeSelCard();
      }
    }, true);
  }

  // 快捷键 / 消息触发：翻译当前选区
  function translateCurrentSelection() {
    const sel = window.getSelection();
    const text = sel ? sel.toString().trim() : "";
    if (!text) {
      toast("先选中要翻译的文字");
      return;
    }
    const rect = sel.rangeCount
      ? sel.getRangeAt(0).getBoundingClientRect()
      : { left: 40, top: 80, bottom: 100, right: 100 };
    translateSelection(text, rect, sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null);
  }

  /* =========================== 就地竖排 =========================== */
  // 两种情况分别处理：
  // 长文本（≥60 字）：保持原宽度，用视口高的列去铺，像一页竖排正文
  // 短文本（导航、标题）：宽高互换，文字块原地变竖条
  // 两种都会把祖先容器的固定高度放开，否则卡片会把竖起来的文字切断
  const INLINE_SELECTOR =
    "p,li,dd,dt,blockquote,td,th,h1,h2,h3,h4,h5,h6,div,span,a,button,label," +
    "figcaption,strong,em,b,time,cite,summary";
  const INLINE_SKIP =
    "script,style,noscript,svg,canvas,video,iframe,input,textarea,select," +
    "pre,code,[contenteditable=true],.vt-reader,.vt-inline," +
    ".vt-mn-words,.vt-mn-word,.vt-inplace-layer,.vt-src-hidden," +
    // 播放器 / 弹幕 / 播放控件：里面全是交互控件和绝对值定位的浮层，
    // 竖过来只会把整个播放区撑塌，且没有任何阅读收益。
    // B 站的播放器节点同时出现在 class 与 id 上，两边都要拦住。
    "[class*=player],[id*=player],[class*=danmaku],[id*=danmaku]," +
    "[class*=bpx-],[class*=control-bar],[role=toolbar],[aria-role=player]";
  const MIN_PER_COL = 4; // 每列最少几个字，太少就成单字柱了
  // 这些标签即使文字被 <em>/<span> 拆开，也应作为一整块处理
  const INLINE_TEXT_TAGS =
    "a,span,button,label,h1,h2,h3,h4,h5,h6,strong,em,b,time,cite,figcaption,summary,dd,dt";

  let capCache = new WeakMap(); // 元素 → 首次测量的列高上限，避免反复重算把容器越撑越大

  function directText(el) {
    let s = "";
    for (let n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3) s += n.nodeValue;
    }
    return s.replace(/\s/g, "");
  }

  // 改了样式的祖先容器，记录原值以便完整还原
  let adapted = [];

  function patchStyle(el, prop, value) {
    if (!el.__vtPrev) el.__vtPrev = {};
    if (!(prop in el.__vtPrev)) el.__vtPrev[prop] = el.style.getPropertyValue(prop);
    el.style.setProperty(prop, value, "important");
  }

  // 让「装文字的盒子」跟着竖排一起变形：
  // 1) 写死的像素高度放开成 auto（保留 min-height 兜底）
  // 2) overflow:hidden / white-space:nowrap 会让竖排文字被裁掉或无法换列，改成可见 + 可换行
  // 3) 紧包文字的容器（药丸、标签、按钮）内边距跟着转 90°，左右 ↔ 上下，才不会变成长条
  function adaptBoxes(el, rect) {
    let a = el.parentElement;
    let depth = 0;

    while (a && a !== document.body && depth < 3) {
      if (!a.__vtAdapted) {
        a.__vtAdapted = true;
        adapted.push(a);

        const cs = getComputedStyle(a);
        const ar = a.getBoundingClientRect();

        // 媒体盒子、写了 aspect-ratio 的盒子：一律不动尺寸与裁切
        const frozen = isMediaBox(a) || (cs.aspectRatio && cs.aspectRatio !== "auto");
        if (frozen) {
          a = a.parentElement;
          depth++;
          continue;
        }

        if (cs.height !== "auto" && /px$/.test(cs.height)) {
          a.__vtOrigH = parseFloat(cs.height) || 0;
          patchStyle(a, "height", "auto");
          patchStyle(a, "min-height", cs.height);
        }
        if (cs.maxHeight !== "none") patchStyle(a, "max-height", "none");
        if (cs.overflow !== "visible") patchStyle(a, "overflow", "visible");
        if (cs.whiteSpace === "nowrap" || cs.whiteSpace === "pre") {
          patchStyle(a, "white-space", "normal");
        }

        // 只对「紧包着这段文字」的容器做内边距旋转
        const tight =
          ar.width > 0 &&
          ar.width <= rect.width * 2.2 &&
          ar.height <= Math.max(rect.height * 3, 160);
        if (tight) {
          const pT = parseFloat(cs.paddingTop) || 0;
          const pR = parseFloat(cs.paddingRight) || 0;
          const pB = parseFloat(cs.paddingBottom) || 0;
          const pL = parseFloat(cs.paddingLeft) || 0;
          if (pT > 1 || pR > 1 || pB > 1 || pL > 1) {
            patchStyle(a, "padding", `${pR}px ${pT}px ${pL}px ${pB}px`);
          }
        }
      }
      a = a.parentElement;
      depth++;
    }
  }

  function restoreAdapted() {
    adapted.forEach((el) => {
      if (el.__vtPrev) {
        for (const prop in el.__vtPrev) {
          const prev = el.__vtPrev[prop];
          if (prev) el.style.setProperty(prop, prev);
          else el.style.removeProperty(prop);
        }
        el.__vtPrev = null;
      }
      el.__vtAdapted = false;
      el.__vtOrigH = 0;
    });
    adapted = [];
  }

  // 盒子里直接放着视频/画布/图片的，就是「媒体盒子」——里面叠的文字不竖排，
  // 也不许改它的高度和裁切，否则 16:9 的播放器会被我们撑塌、封面图会被挤扁
  function isMediaBox(el) {
    for (const c of el.children) {
      const t = c.tagName;
      if (t === "VIDEO" || t === "CANVAS" || t === "IFRAME" || t === "PICTURE") return true;
      if (t === "IMG" && c.getBoundingClientRect().width > 80) return true;
    }
    return false;
  }

  // 卡片封面常被包成 <div><picture><img>…</picture></div>，只查直接子标签会漏。
  // 只用于「被标记的元素本身」：不能因为卡片里有封面，就连卡片标题也一起跳过。
  function hasMediaDescendant(el, depth) {
    for (const c of el.children) {
      const t = c.tagName;
      if (t === "VIDEO" || t === "CANVAS" || t === "IFRAME" || t === "PICTURE") return true;
      if (t === "IMG" && c.getBoundingClientRect().width > 60) return true;
      if (depth > 0 && c.children.length && hasMediaDescendant(c, depth - 1)) return true;
    }
    return false;
  }

  function inMediaBox(el) {
    if (isMediaBox(el)) return true;
    let a = el.parentElement;
    let d = 0;
    while (a && a !== document.body && d < 3) {
      if (isMediaBox(a)) return true;
      a = a.parentElement;
      d++;
    }
    return false;
  }

  // 悬浮层（fixed 定位的头部、弹窗、浮标、播放器控件）里的文字保持横排：
  // 这些元素本来就盖在内容上，竖过来只会互相压字
  function inFixedLayer(el) {
    let a = el.parentElement;
    let d = 0;
    while (a && a !== document.body && d < 6) {
      const pos = getComputedStyle(a).position;
      if (pos === "fixed" || pos === "sticky") return true;
      a = a.parentElement;
      d++;
    }
    return false;
  }

  // 首页/列表/卡片墙：短文字特别多，整页竖排会把卡片撑成一堆空白。
  // 这种页面只把文字换成蒙古文，盒子和页面高度保持原样；长文章仍走原来的竖排。
  function detectCompactPage() {
    if (!state.keepLayout) return false;
    // 站点首页和搜索结果页先按紧凑处理：这两类页面的结构是卡片/列表，
    // 即使热搜、结果摘要是懒加载的，也不能等它们全部出现才开始判断
    const path = location.pathname || "/";
    const host = location.hostname || "";
    // 测试页/特殊页面可显式声明「按紧凑布局处理」
    if (document.body && document.body.dataset && document.body.dataset.vtCompact === "1") {
      return true;
    }
    if (path === "/" || path === "/index.html") return true;

    // B 站播放页、番剧/直播页同样是 App 外壳 + 卡片推荐，不是文章：
    // 标题和推荐列表一竖起来就会把播放器往下顶，必须保留原布局。
    // 专栏 /read/ 不在这里，仍然走阅读浮层竖排。
    if (/(^|\.)bilibili\.com$/.test(host)) {
      if (
        /^\/video\//.test(path) ||
        /^\/bangumi\//.test(path) ||
        /^\/live\//.test(path) ||
        /^\/search/.test(path) ||
        /^\/feed\//.test(path) ||
        /^\/dynamic\//.test(path) ||
        /^\/space\//.test(path)
      ) {
        return true;
      }
    }

    const params = new URLSearchParams(location.search || "");
    for (const key of ["wd", "q", "query", "keyword", "k", "search", "s"]) {
      const v = params.get(key);
      if (v && v.length <= 200) return true;
    }
    let shortBlocks = 0;
    let total = 0;
    const all = document.querySelectorAll(INLINE_SELECTOR);
    for (let i = 0; i < all.length && i < 1500; i++) {
      const el = all[i];
      if (el.closest(INLINE_SKIP)) continue;
      const len = directText(el).length;
      if (len < 2) continue;
      total++;
      if (len <= 40) shortBlocks++;
      if (total >= 24 && shortBlocks >= 18) return true;
    }
    return total >= 16 && shortBlocks >= 12 && shortBlocks / total >= 0.8;
  }

  /* ---------- 原位显示：源文字位置不动，只用覆盖层显示竖排文字 ----------
     普通就地竖排会改元素的宽高、祖先的高度/overflow，页面因此重排，
     浏览器滚动锚定会把视口「提」上去。这里换一条路：原元素一个样式都不碰，
     只把原文本节点包进透明 span 保留占位，再把竖排文字绝对定位到原文字起点。
     覆盖层挂在 <html> 下的独立容器里，既不参与文档流，也不会被页面 MutationObserver 扫到。 */
  function vtLayerRoot() {
    let root = document.getElementById("vt-inplace-root");
    if (!root) {
      root = document.createElement("div");
      root.id = "vt-inplace-root";
      root.className = "vt-inplace-root";
      (document.documentElement || document.body).appendChild(root);
    }
    return root;
  }

  function ipRestore(el, ip) {
    if (!ip) return;
    ip.layer.remove();
    // 原文只用 inline style 隐藏，不往 DOM 里插节点：React/Vue 的虚拟 DOM
    // 不会因为多出 span 而 hydration 失败，页面也就不会重渲染把覆盖层冲歪。
    for (const key of ["color", "-webkit-text-fill-color"]) {
      const saved = ip.styleBackup[key];
      if (saved && saved.set) el.style.setProperty(key, saved.value, saved.priority);
      else el.style.removeProperty(key);
    }
    delete el.__vtInPlace;
  }

  function markInPlace(el, cs, rect) {
    // 动态刷新可能把同一元素再次送进来，重复处理会留下显示原文的旧覆盖层
    if (el.__vtInPlace) return false;
    const nodes = directTextNodes(el);
    if (!nodes.length) return false;
    const src = nodes.map((n) => n.nodeValue).join("").replace(/\s+/g, " ").trim();
    if (src.length < 2) return false;

    // 第一段文字的首字符位置 = 竖排起点，视觉上就从原来的字开始往下排
    const range = document.createRange();
    let anchor = null;
    for (const n of nodes) {
      try {
        range.selectNodeContents(n);
        const rects = range.getClientRects();
        for (const r of rects) {
          if (r.width > 0 || r.height > 0) { anchor = r; break; }
        }
      } catch (e) {}
      if (anchor) break;
    }
    if (!anchor) anchor = rect;

    const font = parseFloat(cs.fontSize) || 16;
    const lhParsed = parseFloat(cs.lineHeight);
    const lh = Number.isFinite(lhParsed) && lhParsed >= font ? lhParsed : font * 1.35;
    const capH = Math.min(window.innerHeight * 0.72, 640);
    const glyphs = Array.from(src).length;

    // 列高始终受原文字块高度约束：竖排文字落在原来那一行里，块与块不会
    // 上下压字。只有行内短文字（高度不足两行）才按文字长度排成一列。
    // 旧版直接把被父容器撑到 1300px 的 rect.width 当覆盖层宽度，文字铺满整页。
    const oneColH = Math.ceil(glyphs * font * 0.92);
    const useBoxH = rect.height >= font * 2;
    const oneColumn = !useBoxH;
    const colH = useBoxH
      ? Math.max(Math.ceil(font * 2), Math.min(Math.ceil(rect.height), capH))
      : Math.min(oneColH, capH);

    // 覆盖层宽度 = 真正需要的列数 × 一列宽度，再用视口剩余宽度和硬上限收口。
    // 这样每个块都只占自己那一小块地方，自动换列，绝不横穿整个页面。
    const colW = Math.ceil(font * 1.28);
    const needCols = Math.max(1, Math.ceil(oneColH / Math.max(1, colH)));
    const viewAvail = Math.max(0, Math.floor(window.innerWidth - anchor.left - 12));
    const availW = Math.max(
      Math.ceil(font * 1.5),
      Math.min(needCols * colW, viewAvail, 560)
    );

    const layer = document.createElement("span");
    layer.className = "vt-inplace-layer";
    layer.dataset.vtInplaceOwner = "";
    layer.textContent = src;
    // 覆盖层挂在 html 下，不会自动继承原元素的字体，显式复制一份
    layer.style.fontFamily = cs.fontFamily;
    layer.style.fontSize = cs.fontSize;
    layer.style.fontWeight = cs.fontWeight;
    layer.style.fontStyle = cs.fontStyle;
    layer.style.color = cs.color;
    layer.style.setProperty("--vt-layer-x", Math.round(anchor.left + window.scrollX) + "px");
    layer.style.setProperty("--vt-layer-y", Math.round(anchor.top + window.scrollY) + "px");
    layer.style.setProperty("--vt-layer-w", availW + "px");
    layer.style.setProperty("--vt-layer-h", Math.round(colH) + "px");
    layer.style.setProperty("--vt-layer-lh", lh.toFixed(1) + "px");

    const styleBackup = {};
    for (const key of ["color", "-webkit-text-fill-color"]) {
      styleBackup[key] = {
        set: el.style.getPropertyValue(key) !== "",
        value: el.style.getPropertyValue(key),
        priority: el.style.getPropertyPriority(key),
      };
    }
    pauseObserver(() => {
      el.style.setProperty("color", "transparent", "important");
      el.style.setProperty("-webkit-text-fill-color", "transparent", "important");
      vtLayerRoot().appendChild(layer);
    });

    el.dataset.vtInplace = "1";
    el.__vtInPlace = {
      layer, nodes, src, font, colH, lh, availW, oneColumn,
      baseH: colH, styleBackup,
    };
    inlineMarks.push(el);
    return true;
  }

  function markOne(el) {
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") return false;
    const fixedLayer =
      cs.position === "fixed" || cs.position === "sticky" || inFixedLayer(el);
    // 自己就是媒体盒子（播放器、封面容器）→ 一律不动。
    // 紧凑模式不再改原元素的宽高和排版，所以「父级里有封面图」不再连带跳过标题；
    // 只有整页竖排时才需要把图片盒子里的叠字一起排除。
    if (isMediaBox(el) || hasMediaDescendant(el, 2)) return false;
    if (!compactActive && inMediaBox(el)) return false;
    // content-visibility:auto/hidden 的容器会被浏览器跳过渲染，改它的文字和盒子
    // 会让懒加载的封面永远不出现（B 站首页卡片正是这种结构）
    if (cs.contentVisibility === "auto" || cs.contentVisibility === "hidden") return false;

    // 直接文本要占主导，避免把外层容器当成文字块重复处理；
    // 但 <a>/<h3> 这类标题常被 <em> 高亮拆碎，要按整块文字算，否则会留下红色中文
    const own = directText(el);
    const total = (el.textContent || "").replace(/\s/g, "").length;
    const inlineText = el.matches(INLINE_TEXT_TAGS);
    // 紧凑模式下译文放在 .vt-mn-words 容器里，原文本节点已被清空，
    // 不能再按「直接文本」判定，否则替换后会被当成空块取消标记。
    const mnHolder = el.dataset.vtMnDone === "1" && !!el.querySelector(".vt-mn-words");
    // 蒙文译文有时只有一个词，单字也要能竖起来
    const minLen = state.showMn && el.dataset.vtMnDone === "1" ? 1 : 2;
    const len = inlineText || mnHolder ? total : own.length;
    if (len < minLen) return false;
    if (!mnHolder && !inlineText && total > 0 && own.length < total * 0.5) return false;

    const rect = el.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return false;

    // 原位显示优先级最高：一根手指都不碰原网页的盒子和祖先，杜绝页面跳动
    if (state.inPlace) return markInPlace(el, cs, rect);

    if (compactActive) {
      // 紧凑模式：原网页元素保持自己的横排流，只锁回原宽度。
      // 绝不写 --vt-h、绝不裁切、绝不改 writing-mode —— 封面/懒加载/卡片网格
      // 的尺寸计算因此完全不受影响。蒙古文的「词」自己竖成小列，横向并排。
      const font = parseFloat(cs.fontSize) || 16;
      el.style.setProperty("--vt-w", Math.round(rect.width) + "px");
      el.style.removeProperty("--vt-h");
      el.style.setProperty("--vt-lh", Math.round(font * 1.05) + "px");
      const holder = el.querySelector(".vt-mn-words");
      if (holder) {
        const h = Math.ceil(holder.getBoundingClientRect().height);
        if (h > 0) el.style.setProperty("--vt-compact-min-h", h + "px");
      }
      el.classList.add("vt-inline", "vt-compact");
      if (fixedLayer) el.classList.add("vt-compact-fixed");
      inlineMarks.push(el);
      return true;
    }

    // 普通就地竖排：固定导航、弹窗、播放器控件保持横排，避免互相压字
    if (fixedLayer) return false;

    const font = parseFloat(cs.fontSize) || 16;

    // 列间距沿用原网页的行高：横排的行距换成竖排的列距，视觉节奏保持一致
    const lhParsed = parseFloat(cs.lineHeight);
    const lineH =
      Number.isFinite(lhParsed) && lhParsed > font * 0.9
        ? Math.min(lhParsed, font * 2.2)
        : font * 1.4;

    // 换列上限 = 这段文字在原始结构里真正能占的高度：
    // 容器是固定高/弹性布局时，取「元素顶部到容器内容区底部」的剩余空间；
    // 容器是可增长的普通块（文章正文）时，允许用到视口高度，列可以拉长。
    const colCap = inlineColumnCap(el, rect, lineH);

    // 列数不能超过原宽度能放下的列数（放不下就让列变高，由 relaxAncestors 兜住）
    const maxCols = Math.max(1, Math.floor(rect.width / lineH));
    // 每列至少 MIN_PER_COL 字，否则会碎成单字柱
    const minCols = Math.max(1, Math.ceil(len / (MIN_PER_COL * 3)));

    let cols = Math.max(1, Math.ceil((len * lineH) / colCap));
    cols = Math.max(cols, minCols);
    cols = Math.min(cols, maxCols, len);

    const perCol = Math.ceil(len / cols);
    const colH = perCol * lineH;

    el.style.setProperty("--vt-h", Math.round(colH) + "px");
    el.style.setProperty("--vt-w", Math.round(cols * lineH) + "px");
    el.style.setProperty("--vt-lh", lineH.toFixed(1) + "px");
    el.classList.add("vt-inline");
    if (cs.display === "inline") el.classList.add("vt-inline-block");

    adaptBoxes(el, rect);
    inlineMarks.push(el);
    return true;
  }

  // 参考原页面的元素结构，算出这段文字竖排后允许占多高
  function inlineColumnCap(el, rect, lineH) {
    if (capCache.has(el)) return capCache.get(el);

    const p = el.parentElement;
    let cap;
    if (!p || p === document.body) {
      cap = window.innerHeight * 0.8;
    } else {
      const pcs = getComputedStyle(p);
      const pr = p.getBoundingClientRect();
      // 容器如果已经被我们放开过高度，用记下来的原始高度，别用膨胀后的值
      const bottom = p.__vtOrigH ? pr.top + p.__vtOrigH : pr.bottom;
      const fixedHeight =
        !!p.__vtOrigH || (pcs.height !== "auto" && /px$/.test(pcs.height));
      const flexish =
        pcs.display === "flex" ||
        pcs.display === "inline-flex" ||
        pcs.display === "grid" ||
        pcs.display === "inline-grid";

      if (fixedHeight || flexish) {
        // 卡片 / 工具栏这类「高度受限」的容器：只能用掉到容器底部的剩余空间
        const padB = parseFloat(pcs.paddingBottom) || 0;
        cap = Math.max(lineH * MIN_PER_COL, bottom - padB - rect.top);
      } else {
        // 正文类容器：允许列拉长，但不超过一屏
        cap = Math.min(window.innerHeight * 0.85, Math.max(rect.height * 2.5, 220));
      }
    }

    cap = Math.min(cap, window.innerHeight * 0.85);
    capCache.set(el, cap);
    return cap;
  }

  function applyInline(scope) {
    const root = scope || document.body;
    if (!root || !root.querySelectorAll) return 0;
    let n = 0;
    // 新插入的节点自己也可能就是文字块（比如一个 <a>），先看自己
    if (root.nodeType === 1 && root !== document.body && !root.closest(INLINE_SKIP)) {
      if (markOne(root)) n++;
    }

    const list = root.querySelectorAll(INLINE_SELECTOR);
    for (let i = 0; i < list.length && i < 4000; i++) {
      const el = list[i];
      if (el.closest(INLINE_SKIP)) continue;
      if (markOne(el)) n++;
    }
    return n;
  }

  function clearInline() {
    inlineMarks.slice().forEach(unmarkOne);
    inlineMarks = [];
    // 兜底：宿主被框架删掉、或标记在异步替换中丢失时，也要收干净
    document.querySelectorAll("[data-vt-inplace]").forEach((el) => {
      if (el.__vtInPlace) ipRestore(el, el.__vtInPlace);
      else {
        el.style.removeProperty("color");
        el.style.removeProperty("-webkit-text-fill-color");
      }
      delete el.dataset.vtInplace;
    });
    document.querySelectorAll(".vt-inplace-layer").forEach((l) => l.remove());
    document.querySelectorAll(".vt-src-hidden").forEach((s) => {
      if (s.parentNode) s.replaceWith(...Array.from(s.childNodes));
    });
    restoreAdapted();

    pendingRoots.clear();
    pendingDirty.clear();
  }

  /* =========================== 页面蒙古文替换 =========================== */
  // 需求是「把竖起来的汉字替换成蒙古文」：这里直接改文本节点，不用伪元素，
  // 因此选中、复制、读屏看到的都是蒙古文。原件存 mnBackups，关掉开关原样还回去。
  // 所有写操作都暂时摘掉 MutationObserver，免得把自己发出的改动当成网页更新再竖一次。

  let observerPause = 0;
  function pauseObserver(fn) {
    if (!observer || !document.body || observerPause > 0) return fn();
    observer.disconnect();
    observerPause++;
    try {
      return fn();
    } finally {
      observerPause--;
      if (observerPause === 0) {
        observer.observe(document.body, {
          childList: true,
          subtree: true,
          characterData: true,
        });
      }
    }
  }

  // 取元素内所有文本节点：搜索结果标题里常有 <em> 高亮，只处理直接子节点
  // 会把红色高亮词留在页面上，整块替换才能把这些残留一并换成蒙古文
  function directTextNodes(el) {
    const out = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) =>
        (n.nodeValue || "").trim()
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_REJECT,
    });
    while (walker.nextNode()) out.push(walker.currentNode);
    return out;
  }

  function backupMnText(el, nodes) {
    if (mnBackups.some((b) => b.el === el)) return;
    mnBackups.push({
      el,
      nodes: nodes.map((n) => ({ node: n, text: n.nodeValue })),
    });
  }

  function restoreMnText() {
    mnGen++;
    pauseObserver(() => {
      for (const b of mnBackups) {
        // 先摘掉我们注入的词列容器，再逐字还原原文本节点
        const holder = b.el.querySelector(".vt-mn-words");
        if (holder) holder.remove();
        delete b.el.__vtMnHolder;
        b.el.style.removeProperty("--vt-compact-min-h");
        for (const r of b.nodes) {
          if (r.node.parentNode) r.node.nodeValue = r.text;
        }
      }
      // 兜底：即便备份被网页改过，也不能留下蒙文样式/标记
      document.querySelectorAll(".vt-mn-words").forEach((h) => h.remove());
      document.querySelectorAll(".vt-mn-text,[data-vt-mn-done]").forEach((el) => {
        el.classList.remove("vt-mn-text");
        delete el.dataset.vtMnDone;
        delete el.__vtMnShown;
        delete el.__vtMnHolder;
        el.style.removeProperty("--vt-compact-min-h");
      });
      for (const b of placeholderBackups) {
        if (b.el.isConnected) b.el.setAttribute("placeholder", b.text);
      }
      document.querySelectorAll("[data-vt-mn-ph]").forEach((el) => {
        // 属性本身必须留着，否则二次开启时 input[placeholder] 就再也选不到了
        if (el.dataset.vtMnPhSrc !== undefined) {
          el.setAttribute("placeholder", el.dataset.vtMnPhSrc);
          delete el.dataset.vtMnPhSrc;
        }
        delete el.dataset.vtMnPh;
        delete el.__vtMnPhShown;
      });
    });
    mnBackups = [];
    placeholderBackups = [];
  }

  // 统一翻译入口：所有页面文字都先查词库，命中直接复用；没命中才调接口并回写词库。
  async function mnLookup(text, gen) {
    const key = normTerm(text);
    if (!key) return "";
    const index = await ensureMnIndex();
    if (gen !== mnGen || !state.showMn) return "";
    const cached = index.get(key);
    if (cached) return cached;
    const res = await askNmg(text);
    if (gen !== mnGen || !state.showMn) return ""; // 用户中途关掉了
    if (!res.ok) return "";
    const mn = String(res.text || "").trim();
    if (!mn) return "";
    // 先写入内存索引，后续同一批文字不再重复请求接口；再异步落盘
    index.set(key, mn);
    glossaryAdd(text, mn, "machine").catch(() => {});
    return mn;
  }

  function swapElText(el, nodes, mn) {
    backupMnText(el, nodes);

    // 原位显示：原文字节点继续透明占位，只更新覆盖层里的蒙文
    if (el.__vtInPlace) {
      const ip = el.__vtInPlace;
      const perWord = Math.max.apply(
        null,
        mnWords(mn).map((w) => mnGlyphCount(MN_LEAD + w)).concat([1])
      );
      const colH = ip.oneColumn
        ? Math.min(
            Math.max(Math.ceil(ip.font * 1.5), Math.ceil(perWord * ip.lh * 1.08)),
            Math.min(window.innerHeight * 0.72, 640)
          )
        : ip.baseH;
      pauseObserver(() => {
        ip.layer.textContent = mnShown(mn);
        ip.layer.classList.add("vt-mn-text");
        ip.layer.lang = "mn";
        ip.layer.style.setProperty("--vt-layer-h", Math.round(colH) + "px");
        ip.colH = colH;
      });
      el.classList.add("vt-mn-text");
      el.dataset.vtMnDone = "1";
      el.__vtMnShown = normTerm(mn);
      return;
    }

    if (!compactActive) {
      // 文章/整段竖排：整块仍是竖排文字流，只在空格处换列（CSS 里 keep-all），
      // 每个词前都有窄空格，词内不折断。
      pauseObserver(() => {
        if (nodes[0] && nodes[0].parentNode) nodes[0].nodeValue = mnShown(mn);
        for (let i = 1; i < nodes.length; i++) {
          if (nodes[i].parentNode) nodes[i].nodeValue = "";
        }
      });
    } else {
      // 紧凑页面：原网页元素保持横排，只把译文换成「一词一列」的内联容器。
      // 原文本节点保留（清空内容），关闭开关时能逐字还原，也不会破坏框架 vnode。
      const cs = getComputedStyle(el);
      const font = parseFloat(cs.fontSize) || 14;
      const rect = el.getBoundingClientRect();
      const fixed = el.classList.contains("vt-compact-fixed");
      // 固定顶栏空间小，卡片标题允许适度长高；两者都不裁切
      const cap = fixed
        ? Math.max(52, Math.min(rect.height, 68))
        : Math.max(96, Math.min(Math.max(rect.height, font * 7), 150));
      const sizeScale = { small: 0.78, normal: 1, large: 1.22 }[state.mnSize] || 1;
      const made = mnWordFragment(mn, { font, cap, scale: sizeScale });
      pauseObserver(() => {
        const old = el.querySelector(".vt-mn-words");
        if (old) old.remove();
        for (const n of nodes) n.nodeValue = "";
        const holder = document.createElement("span");
        holder.className = "vt-mn-words";
        holder.style.setProperty("--vt-word-fs", made.font + "px");
        holder.style.setProperty("--vt-words-h", made.height + "px");
        holder.appendChild(made.frag);
        const anchor = nodes[0];
        if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(holder, anchor);
        else el.appendChild(holder);
        el.__vtMnHolder = holder;
      });
      // 适度调整 UI：只抬高文字盒子，不动宽度、不锁高度、不裁切
      el.style.setProperty("--vt-compact-min-h", made.height + "px");
      el.style.setProperty("--vt-w", Math.round(el.getBoundingClientRect().width) + "px");
    }

    el.classList.add("vt-mn-text");
    el.dataset.vtMnDone = "1";
    // 原文/译文比对一律用归一化键，空格差异不算「文字变了」
    el.__vtMnShown = normTerm(mn);

    if (!compactActive) {
      // 蒙文和汉字长度不同，按新文字重新算列数/列高
      unmarkOne(el);
      if (el.isConnected) markOne(el);
    }
  }

  // 搜索框里的提示文字也是页面文字，但它是属性不是文本节点，单独处理
  async function replacePlaceholdersWithMn(gen) {
    if (!state.showMn) return;
    const fields = document.querySelectorAll("input[placeholder], textarea[placeholder]");
    for (const el of fields) {
      if (gen !== mnGen || !state.showMn) return;
      const text = (el.getAttribute("placeholder") || "").trim();
      if (!text) continue;
      if (el.dataset.vtMnPh === "1" && el.__vtMnPhShown === normTerm(text)) continue;
      // 网站把占位文字改回中文了：换成新译文前先更新备份
      if (el.dataset.vtMnPh === "1") {
        placeholderBackups = placeholderBackups.filter((b) => b.el !== el);
      }
      const mn = await mnLookup(text, gen);
      if (!mn || gen !== mnGen || !state.showMn) continue;
      if (!placeholderBackups.some((b) => b.el === el)) {
        placeholderBackups.push({ el, text });
        el.dataset.vtMnPhSrc = text; // 属性上留一份原文，框架重写后也能还原
      }
      el.setAttribute("placeholder", mnShown(mn));
      el.dataset.vtMnPh = "1";
      el.__vtMnPhShown = normTerm(mn);
    }
  }

  async function replaceInlineWithMn() {
    if (!state.enabled || !state.showMn || state.mode === "list") return;
    if (mnBusy) {
      mnRetry = true;
      return;
    }
    const gen = ++mnGen;
    await ensureMnIndex();
    if (gen !== mnGen || !state.showMn) return;

    // placeholder 是属性，不会走文本节点替换，这里单独处理
    await replacePlaceholdersWithMn(gen);
    if (gen !== mnGen || !state.showMn) return;

    const todo = [];
    for (const el of inlineMarks.slice()) {
      if (!el.isConnected) continue;
      const nodes = directTextNodes(el);
      if (!nodes.length) continue;
      const text = nodes.map((n) => n.nodeValue).join("").replace(/\s/g, "");
      if (!text) continue;
      if (el.dataset.vtMnDone === "1" && el.__vtMnShown === normTerm(text)) continue;
      // 网页框架把文字改回汉字了：清掉旧的词列容器，重新备份、重新翻
      if (el.dataset.vtMnDone === "1") {
        const old = el.querySelector(".vt-mn-words");
        if (old) old.remove();
        delete el.__vtMnHolder;
        mnBackups = mnBackups.filter((b) => b.el !== el);
        delete el.dataset.vtMnDone;
        // 拿掉词列后重新取原文，否则会把蒙文当成中文再翻一次
        const fresh = directTextNodes(el);
        if (!fresh.length) continue;
        const src = fresh.map((n) => n.nodeValue).join("").replace(/\s/g, "");
        if (!src) continue;
        todo.push({ el, nodes: fresh, text: src });
        continue;
      }
      todo.push({ el, nodes, text });
    }
    if (!todo.length) return;

    mnBusy = true;
    let done = 0;
    let fail = 0;
    let authErr = false;
    try {
      for (const item of todo) {
        if (gen !== mnGen || !state.showMn) break;
        const mn = await mnLookup(item.text, gen);
        if (gen !== mnGen || !state.showMn) break;
        if (!mn) {
          fail++;
          // 接口没接上时不要为几十个文字块反复等登录
          if (fail >= 2) break;
          continue;
        }
        swapElText(item.el, item.nodes, mn);
        done++;
        await new Promise((r) => setTimeout(r, 50));
      }
      if (done) {
        toast(
          "已把 " + done + " 处汉字换成蒙古文" +
            (fail ? "，" + fail + " 处待接入 API" : ""),
          2800
        );
      } else if (fail && !authErr) {
        toast("译文没接上 · 点「一键接入 API」后再试，已入库的直接显示", 3400);
      }
    } finally {
      mnBusy = false;
      if (mnRetry) {
        mnRetry = false;
        setTimeout(() => replaceInlineWithMn(), 120);
      }
    }
  }

  /* =========================== 动态刷新 =========================== */
  // 页面随时可能插入新内容（无限滚动、路由切换、懒加载）或改写已有文字，
  // 这里做增量刷新：新元素补标、改过字的元素重新量、已脱离文档的标记清理掉。

  let pendingRoots = new Set(); // 需要重新扫描的子树
  let pendingDirty = new Set(); // 文字变了、需要重新量的已标记元素

  function queueMutations(records) {
    // 一个节点变化了：如果它落在已竖排的块里，那块要重新量；否则当成新子树去扫描
    const noteNode = (node) => {
      if (!node) return;
      const host = node.nodeType === 1 ? node : node.parentElement;
      if (!host) return;
      if (host.classList && (host.classList.contains("vt-toast") || host.classList.contains("vt-reader"))) return;
      const marked = host.closest && host.closest(".vt-inline");
      if (marked) {
        pendingDirty.add(marked);
        return;
      }
      if (node.nodeType === 1) pendingRoots.add(node);
      else pendingRoots.add(host);
    };

    for (const r of records) {
      if (r.type === "characterData") {
        // 直接改文本节点（node.data = "..."）
        noteNode(r.target);
        continue;
      }
      // 注意：el.textContent = "..." 产生的是「移除旧文本节点 + 插入新文本节点」，
      // 走的是 childList 分支，这个分支必须同样处理文本节点，否则框架重渲染就漏了
      for (const node of r.addedNodes) {
        if (node.nodeType !== 1 && node.nodeType !== 3) continue;
        noteNode(node);
      }
      for (const node of r.removedNodes) {
        if (node.nodeType === 1 && !node.isConnected) pruneDetached();
      }
    }
  }

  function pruneDetached() {
    const alive = inlineMarks.filter((el) => el.isConnected);
    if (alive.length !== inlineMarks.length) inlineMarks = alive;
  }

  function flushMutations() {
    if (!state.enabled || readerEl) {
      pendingRoots.clear();
      pendingDirty.clear();
      return;
    }

    pruneDetached();

    // 懒加载的列表/热搜可能晚于初始化出现：重新判断一次，并把已竖排的元素切成紧凑模式
    if (
      state.keepLayout &&
      !compactActive &&
      Date.now() - compactCheckedAt > 1200
    ) {
      compactCheckedAt = Date.now();
      if (detectCompactPage()) {
        compactActive = true;
        const marked = inlineMarks.slice();
        marked.forEach(unmarkOne);
        marked.forEach((el) => el.isConnected && markOne(el));
        pendingRoots.clear();
        pendingDirty.clear();
      }
    }

    // 1) 文字被改写的元素：先摘标（否则量到的是竖排后的尺寸），重新量后再说
    for (const el of pendingDirty) {
      if (!el.isConnected) continue;
      unmarkOne(el);
      if (!el.closest(INLINE_SKIP)) markOne(el);
    }
    pendingDirty.clear();

    // 2) 新插入的子树：补标
    for (const root of pendingRoots) {
      if (!root.isConnected) continue;
      if (root.nodeType !== 1) continue;
      if (root.closest(".vt-reader")) continue;
      applyInline(root);
    }
    pendingRoots.clear();

    // 新出现的文字块同样换成蒙古文（只处理还没换过的）
    if (state.showMn) replaceInlineWithMn();
  }

  function unmarkOne(el) {
    el.classList.remove(
      "vt-inline",
      "vt-inline-wide",
      "vt-inline-block",
      "vt-compact",
      "vt-compact-fixed"
    );
    el.style.removeProperty("--vt-w");
    el.style.removeProperty("--vt-h");
    el.style.removeProperty("--vt-lh");
    el.style.removeProperty("--vt-compact-min-h");
    // 原位显示：拆掉覆盖层，还原原文的 inline 颜色
    ipRestore(el, el.__vtInPlace);
    delete el.dataset.vtInplace;
    const i = inlineMarks.indexOf(el);
    if (i >= 0) inlineMarks.splice(i, 1);
  }

  // 整页重算：字体、图片加载完后尺寸会变，需要按新尺寸重新换列
  function refreshInline() {
    if (!state.enabled || readerEl || !inlineMarks.length) return;
    capCache = new WeakMap();
    const els = inlineMarks.slice();
    els.forEach(unmarkOne);
    requestAnimationFrame(() => {
      els.forEach((el) => {
        if (el.isConnected) markOne(el);
      });
    });
  }

  function startObserving() {
    if (observer || !document.body) return;
    observer = new MutationObserver((records) => {
      queueMutations(records);
      clearTimeout(mutationTimer);
      mutationTimer = setTimeout(flushMutations, 250);
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });

    if (!window.__vtDynamicBound) {
      window.__vtDynamicBound = true;
      // 图片、字体加载完会改变元素尺寸，一次重算
      window.addEventListener("load", () => setTimeout(refreshInline, 300), true);
      if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(() => setTimeout(refreshInline, 200));
      }
    }

    if (!window.__vtResizeBound) {
      window.__vtResizeBound = true;
      window.addEventListener("resize", () => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
          if (state.enabled) paint(false);
        }, 350);
      });
    }
  }

  function stopObserving() {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    clearTimeout(mutationTimer);
  }

  /* =========================== 主流程 =========================== */

  function bindEsc() {
    if (escBound) return;
    escBound = true;
    window.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Escape" && (importDialog || mnCard)) {
          closeImportDialog();
          closeMnCard();
          return;
        }
        if (e.key === "Escape" && dictEl) {
          closeDict();
          return;
        }
        if (e.key === "Escape" && state.enabled && (readerEl || listEl || inlineMarks.length)) {
          apply({ enabled: false });
          toast("已退出竖排");
        }
      },
      true
    );
  }

  function paint(showToast) {
    applyRootVars();
    closeReader();
    closeList();
    closeDict();
    // 先还原上一次替换的汉字，再重新竖排；否则会把蒙古文当成原文重复处理。
    // 这些 DOM 改动是插件自己发出的，必须屏蔽监听器，免得被当成网页更新反复重建。
    pauseObserver(() => {
      restoreMnText();
      clearInline();
    });
    capCache = new WeakMap();
    compactActive =
      state.enabled && state.mode !== "list" && !state.inPlace && detectCompactPage();
    compactCheckedAt = Date.now();

    if (!state.enabled) {
      stopObserving();
      if (toastEl) toastEl.classList.remove("show");
      return;
    }

    bindEsc();

    // 文字列表模式：只出清单，不动页面
    if (state.mode === "list") {
      openList(showToast);
      return;
    }

    if (state.mode !== "inline" && openReader(showToast)) return;

    // 没有正文（或用户指定就地竖排）：把页面上的文字块原地竖起来
    requestAnimationFrame(() => {
      const n = applyInline(document.body);
      startObserving();
      if (state.showMn) replaceInlineWithMn();
      if (n === 0) {
        toast("这一页没找到可竖排的文字（可能整页是图片或画布）", 3600);
      } else if (showToast) {
        toast(
          compactActive
            ? `卡片页保留原布局，已处理 ${n} 个文字块`
            : state.mode === "inline"
            ? `已就地竖排 ${n} 个文字块`
            : `本页没有长正文，已就地竖排 ${n} 个文字块`,
          3200
        );
      }
    });
  }

  /* =========================== 存储 =========================== */

  function save() {
    try {
      chrome.storage.local.set({ [SITE_KEY]: state });
    } catch (e) {}
  }

  function reportBadge(on) {
    try {
      chrome.runtime.sendMessage({ type: "VT_BADGE", on });
    } catch (e) {}
  }

  function apply(next, opts = {}) {
    state = { ...DEFAULTS, ...state, ...next };
    // 重排前后锁住视口：就算站点自己改了布局，也不能把用户「提」上去
    const sx = window.scrollX;
    const sy = window.scrollY;
    paint(opts.toast !== false);
    const restoreScroll = () => {
      try {
        if (window.scrollX !== sx || window.scrollY !== sy) window.scrollTo(sx, sy);
      } catch (e) {}
    };
    restoreScroll();
    requestAnimationFrame(restoreScroll);
    if (opts.persist !== false) save();
    reportBadge(state.enabled);
    return state;
  }

  /* =========================== 消息 =========================== */

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "VT_GET") {
      sendResponse({ ok: true, state, host: location.hostname });
    } else if (msg.type === "VT_SET") {
      apply(msg.state || {});
      sendResponse({ ok: true, state });
    } else if (msg.type === "VT_TOGGLE") {
      apply({ enabled: !state.enabled });
      sendResponse({ ok: true, state });
    } else if (msg.type === "VT_TRANSLATE_SEL") {
      translateCurrentSelection();
      sendResponse({ ok: true });
    } else if (msg.type === "VT_API_CONNECTED") {
      setApiBtn(msg.api || { connected: false });
    } else if (msg.type === "VT_GLOSSARY_CHANGED") {
      invalidateMnIndex();
      if (dictEl) reloadDict();
      // 导入词库后，页面上还没译出的文字立刻用上新译文
      if (state.showMn) setTimeout(() => replaceInlineWithMn(), 80);
    } else if (msg.type === "VT_DICT_ACTION") {
      handleDictAction(msg.action);
      sendResponse({ ok: true });
    } else if (msg.type === "VT_DICT") {
      openDict();
      sendResponse({ ok: true });
    } else if (msg.type === "VT_LIST") {
      // 快捷键直接切到文字列表
      if (state.enabled && state.mode === "list") apply({ enabled: false });
      else apply({ enabled: true, mode: "list" });
      sendResponse({ ok: true, state });
    }
  });

  /* =========================== 启动 =========================== */

  loadPrefs();
  bindSelection();
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes[PREFS_KEY]) {
        prefs = { ...prefs, ...(changes[PREFS_KEY].newValue || {}) };
      }
      if (area === "local" && changes[GLOSSARY_KEY]) invalidateMnIndex();
    });
  } catch (e) {}

  chrome.storage.local.get([SITE_KEY], (res) => {
    const saved = res && res[SITE_KEY];
    if (!saved || !saved.enabled) return;
    state = { ...DEFAULTS, ...saved };
    paint(false);
    reportBadge(true);
  });
})();

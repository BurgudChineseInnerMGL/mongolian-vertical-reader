# 竖排阅读 · Mongolian Vertical Reader

[![Manifest V3](https://img.shields.io/badge/Manifest-V3-blue.svg)](https://developer.chrome.com/docs/extensions/develop/migrate/whats-new)
[![Version](https://img.shields.io/badge/version-4.10.1-green.svg)](extension/manifest.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-orange.svg)](LICENSE)

一个 Chrome / Edge 扩展：把网页文字**真正竖起来**，并支持把竖排的汉字**直接替换成传统蒙古文**。

不是查词软件，也不是通用翻译器——翻译只为蒙古文竖排服务：译文自动进入全局词库，任何网站遇到相同文字直接复用。

## 效果预览

| 中文右起竖排 | 蒙古文左起竖排 |
| --- | --- |
| ![中文右起](docs/screenshots/01-reader-cn.png) | ![蒙文左起](docs/screenshots/02-reader-mn.png) |

| 就地竖排（B 站首页） | 页面文字列表 |
| --- | --- |
| ![就地竖排](docs/screenshots/03-inline-bilibili.png) | ![文字列表](docs/screenshots/04-text-list.png) |

| 划词翻译 | 一键接入 API |
| --- | --- |
| ![划词翻译](docs/screenshots/05-selection-translate.png) | ![一键接入](docs/screenshots/06-api-connect.png) |

**页面显示蒙古文**（把竖起来的汉字直接换成蒙古文，关掉还原）：

![页面显示蒙古文](docs/screenshots/07-page-mongolian.png)

**蒙古文词列**（一词一列、词内竖排不断开、整体横向，封面照常加载）：

![蒙古文词列](docs/screenshots/12-mn-word-columns.png)

**统一词库 · 翻译前查词库、译后自动回写**：

![统一词库流程](docs/screenshots/14-glossary-unified.png)

**蒙古文横向显示**（新增开关，默认关；看完上面竖排版再开开关对比）：

![蒙古文横向显示](docs/screenshots/13-mn-horizontal.png)

**卡片页保留原布局**（首页、列表页只换文字，不撑散卡片）：

![卡片页保留原布局](docs/screenshots/08-compact-layout.png)

![百度首页与搜索结果页](docs/screenshots/10-baidu-results-compact.png)

**B 站播放页保留原布局**（蒙古文每块竖排、总体横向；播放器、弹幕、控制条保护）：

![B 站播放页保留原布局](docs/screenshots/11-bili-video-compact.png)

## 核心功能

- **三种竖排方式**
  - 阅读浮层：把正文抓进全屏浮层竖排，原页面一个字不动（文章、新闻、文档）
  - 就地竖排：文字竖排在原来文字所在的位置；默认用原位覆盖层，原网页盒子、高度、滚动位置一概不动
  - 文字列表：整页文字抽成清单，可搜索、复制、定位回原文
- **原位显示**（默认开，解决页面跳动）：竖排文字用绝对定位覆盖层落在原文字起点，原元素、祖先、文档流一个样式都不改；原文只用 inline style 变透明，不往 DOM 插节点，React/Vue 站点不会 hydration 报错。列高受原文字块高度约束、宽度按实际需要的列数计算并自动换列，文字落在原来那一行里，不会横穿页面或压到相邻元素。实测页面高度、元素矩形、滚动位置零差异；关掉开关回到原来的就地竖排 / 卡片紧凑模式
- **页面显示蒙古文**：打开开关，汉字被替换成蒙古文（改真实文本节点，选中/复制也是蒙文），关闭逐字还原；原位模式下整段蒙文竖排落在原行内，每个词前加窄空格 `U+202F` 保证字形正常，词内绝不从中间断行；关闭「原位显示」后，卡片页仍按「一词一列、整体横向」显示
- **保留原布局**（默认开）：B 站首页 / 播放页、百度首页 / 搜索结果页这类卡片/列表/播放器外壳页，原网页元素保持横排、封面 / 懒加载元素照常加载；蒙古文词列只占文字位置并适度撑高，不锁死宽高、不 `overflow:hidden` 裁字。播放器、弹幕、控制条保持原样，固定导航与搜索框提示、`<em>` 高亮词也会一起换成蒙古文。长文章仍整段竖排。关掉开关可恢复自由竖排
- **词列高度三档**：popup 可调「紧凑 / 标准 / 宽松」，控制竖排词列的字号与高度，长词多时也可整体放大保证可读性
- **蒙古文横向显示**（新增开关，默认关）：打开后所有蒙古文显示点（页面替换 / 阅读浮层 / 词库预览 / 划词结果 / 文字列表译文）改为横向，字号恢复正常大小；中文竖排与网页布局不受影响，关掉立刻回到竖排
- **翻译链路**：所有方式（页面替换 / 划词 / 阅读浮层 / 一键翻译）统一先查词库 → 命中直接复用、零请求；未命中才调 API → 译文自动回写词库
- **一键接入 API**：自动读取浏览器里已登录的凭证、实测接口、保存；登录 Cookie 一写入就自动接入
- **全局唯一词库**：页面提取、划词、整篇、翻译、导入全部汇入一张表，跨站点复用；启动时自动合并历史词库键、按归一化原文去重，译文冲突按「人工 > 导入 > 机器 > 提取」裁决，人工译文不会被机器译文覆盖；popup 的「整理词库」可随时重新合并
- **词库文件**：导出 JSON / CSV / TXT（带 UTF-8 BOM、支持筛选导出）；导入支持合并 / 覆盖、拖拽、确认预览
- **蒙古文显示**：行内小预览、大预览卡、整库竖排、文字列表译文列
- **动态刷新**：`MutationObserver` 监听新节点与文本改写，无限滚动 / 框架重渲染后自动补排
- **媒体保护**：视频播放器、封面、弹幕栏不参与竖排

快捷键：`Alt+Shift+V` 开关竖排 · `Alt+Shift+L` 文字列表 · `Alt+Shift+K` 词库 · `Alt+Shift+T` 划词翻译 · `Esc` 退出。

## 快速开始

### 方式一：加载已打包的 zip

到 [Releases](../../releases) 下载 `vertical-text-4.10.1.zip`，解压后按下面步骤加载。

### 方式二：从源码加载

```bash
git clone https://github.com/BurgudChineseInnerMGL/mongolian-vertical-reader.git
cd mongolian-vertical-reader/extension
```

1. 打开 `chrome://extensions/`（Edge 为 `edge://extensions/`）
2. 打开右上角「开发者模式」
3. 点「加载已解压的扩展程序」，选择仓库里的 `extension/` 目录
4. 固定到工具栏，点图标打开设置面板
5. 打开「本站开启竖排阅读」；想直接看蒙古文，再打开「页面显示蒙古文」

仓库里的 `extension/test/` 有百度首页复刻、百度搜索复刻、文章、动态内容、UI 卡片、视频页、B 站首页卡片复刻、B 站播放页复刻八个本地测试页，可直接用浏览器打开验证。

## 翻译 API 说明

翻译走 [奥云 AI](https://ai.nmgoyun.com/#/AI/translate) 的官网前端接口，**不是公开 API**：

```text
POST /prod-api/member/member/translate
{ inputStr, from: "zh_cn", to: "mon" }
headers: X-Token, Authorization: Bearer <token>, timestamp, nonce, sign
sign = md5("appKey=...&nonce=<随机>&timestamp=<毫秒>")
```

因此**你本人仍需要有账号并登录一次**。扩展自动化的是「读凭证 → 保存 → 接口实测 → 失效重连」这一段；点「一键接入 API」即可完成。没登录时会打开登录页，登录写入 Cookie 的瞬间会自动接入。

前端接口与签名规则可能变更，变更时需同步修改 `extension/background.js`。

## 权限说明

| 权限 | 用途 |
| --- | --- |
| `storage` | 保存站点设置、全局词库、API 凭证、同步分块 |
| `activeTab` | 向当前页面注入内容脚本、读取选中文字 |
| `cookies` | 读取 `ai.nmgoyun.com` 的 `Admin-Token` 实现一键接入 |
| `<all_urls>` | 内容脚本需要在任意网页竖排文字 |
| `ai.nmgoyun.com` / `localhost` | 翻译接口；后者仅用于本地兼容服务测试 |

扩展不上传页面内容到第三方服务器，除翻译请求外所有数据只存在浏览器本地。

## 项目结构

```text
mongolian-vertical-reader/
├── extension/                   # 直接加载为 unpacked extension
│   ├── manifest.json            # MV3 清单
│   ├── background.js            # 角标 / 快捷键 / API 接入 / 翻译 / 词库同步 / 文件解析
│   ├── content.js               # 竖排 / 文字列表 / 蒙古文替换 / 词库 UI / 划词翻译
│   ├── vertical.css             # 浮层、就地竖排、蒙文竖排样式
│   ├── popup.html/css/js        # 设置面板
│   ├── icons/                   # 扩展图标
│   └── test/                    # 本地测试页
├── docs/
│   ├── 详细使用说明.md           # 完整功能文档
│   └── screenshots/             # 本页面用到的截图
├── tools/
│   ├── package.py               # 打包 extension/ 为 zip
│   └── verify/                  # 真浏览器端到端验证脚本
├── CHANGELOG.md
├── LICENSE
└── README.md
```

## 开发与验证

```bash
npm install                 # 安装 puppeteer（验证脚本用）
npm run package             # 生成 dist/vertical-text-<version>.zip
npm run verify              # Edge + 本地兼容 API 服务的端到端验证
```

验证脚本默认使用 Windows 上的 Edge：

```text
C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe
```

其他环境可设置环境变量 `CHROME_PATH` 指向 Chrome / Chromium / Edge 可执行文件。验证产物写在 `tools/verify/output/`，已加入 `.gitignore`。

完整功能说明见 [docs/详细使用说明.md](docs/详细使用说明.md)，版本变化见 [CHANGELOG.md](CHANGELOG.md)。

## 已知限制

- 页面没有长正文时，自动模式会降级为就地竖排；`chrome://` 等浏览器内置页无法注入
- iframe 内不生效（`all_frames: false`）
- 默认「原位显示」下页面高度、元素位置和滚动位置都不变；关掉它后，卡片页词列会适度撑高文字盒子，固定高度 / 绝对定位的页面仍可能长高，可用「词列高度」三档调节
- 网页框架整体重渲染时，原文会短暂闪一下再被动态监听换回
- 蒙古文字形依赖系统字体（Windows 自带 Mongolian Baiti）；缺字体会显示方框
- `chrome.storage.sync` 总量 100KB，大词库同步会提示先导出备份

## 许可

[MIT](LICENSE) © 2026 王嘉宁

奥云 AI 接口归其所有者所有；本项目仅按官网前端相同方式调用，不提供接口托管或账号服务。

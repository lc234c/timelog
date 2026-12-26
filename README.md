# ⏱️ 工时记录

个人工时打卡、统计、工资与排班管理工具。同一个仓库包含 **Web / PWA 版**（`docs/`，可直接在线访问）与 **安卓原生 App 版**（`android/`）。两版数据相互独立，可通过 JSON 备份互导。

> 当前版本 **v4.0.2** · GNU GPL v3.0 · 零第三方前端库

## 🗂 仓库导航

| 版本 | 位置 | 说明 | 适合谁 |
|---|---|---|---|
| 🌐 **Web / PWA 版** | [`docs/`](docs/) | 纯前端单页应用，部署在 GitHub Pages，浏览器打开即用、可安装到桌面/主屏 | 想在线快速用、跨设备访问 |
| 📱 **安卓 App 版** | [`android/`](android/) | Capacitor 6 外壳 + 100% Kotlin 原生插件，支持本地备份与 WebDAV 云端自动备份 | 想要原生体验、云端备份 |

- **[🌐 在线体验 Web 版](https://lc234c.github.io/timelog/)**
- 安卓版构建与使用见 [`android/交接说明.md`](android/交接说明.md)

---

## 🗃 目录结构

```
仓库根/
├── docs/                     # ★ Web / PWA 版（GitHub Pages 发布源）
│   ├── index.html            # 主页面（只加载 js/app.min.js）
│   ├── app.min.css / style.css / schedule.css
│   ├── js/01-core.js … 12-webdav.js   # 源码模块（供维护）
│   ├── js/app.min.js         # 压缩产物（页面实际加载）
│   ├── manifest.json / version.json   # PWA 清单 / 版本（4.0.2）
│   ├── icon-192.png / icon-512.png / apple-touch-icon.png
│   └── .nojekyll
├── android/                  # 安卓 App 完整工程
│   ├── app/src/main/java/com/worktime/app/   # Kotlin 插件
│   ├── app/src/main/assets/public/           # 安卓版前端真相源
│   ├── vendor/capacitor-android/ / build.gradle / gradlew …
    ├── capacitor.config.json / package.json
│   └── 交接说明.md
├── README.md               # 本文件（两版总览）
├── LICENSE.md              # GNU GPL v3.0
└── .gitignore
```

> 💡 为什么 Web 版放在 `docs/`？GitHub Pages 从分支发布时只认**根目录 `/`** 或 **`/docs`** 作为源文件夹。把 Web 版放进 `docs/`、安卓源码放 `android/`，根目录保持干净，Pages 源选 `/docs` 即可，访问地址仍是 `https://用户名.github.io/仓库名/`（不带 docs）。

---

<a id="web-版"></a>
## 🌐 Web / PWA 版（`docs/` 目录）

纯前端单页应用，无需后端、无需注册，数据全部存在浏览器本地。

### ✨ 功能特性

| 功能 | 说明 |
|---|---|
| 🕐 **智能打卡** | 一键打卡，自动识别早 / 晚 / 夜班跨天，支持补卡 |
| 📅 **月历视图** | 直观查看每日打卡状态与工时，颜色区分达标 / 未达标 |
| 📊 **工时图表** | 柱状图展示每日工时，可导出 PNG 图片 |
| 🎯 **达标管理** | 自定义每日目标工时，自动统计达标天数 |
| 🔄 **排班设置** | 支持固定班次与轮班模式，可自定义白 / 夜班时间段 |
| 💰 **工资计算** | 工资配置、工资条、薪资方案与修改记录 |
| 📤 **数据导出 / 导入** | 导出 CSV 报表、JSON 备份；可从备份文件一键恢复 |
| 📦 **PWA** | 可安装到手机 / 桌面，独立窗口运行 |

> ⚠️ Web 版为纯前端，依赖原生插件的 **WebDAV 云端备份 / 系统分享 / 文件关联导入** 为安卓 App 专属，浏览器中不可用（受同源策略 / CORS 限制）。

### 🚀 本地运行
```bash
git clone https://github.com/lc234c/timelog.git
cd timelog/docs
python -m http.server 8000     # 或 npx serve
```
浏览器打开 `http://localhost:8000`。⚠️ 不要直接双击 `index.html` 用 `file://` 打开。

### 📦 安装到手机 / 桌面
1. 浏览器打开在线地址
2. 地址栏出现 **安装图标**（📥），或菜单选"添加到主屏幕"
3. 确认后主屏 / 桌面出现独立图标，点开全屏运行

### 🛠 技术栈
- **前端**：原生 HTML + CSS + JavaScript（零框架、零第三方库）
- **构建**：12 个 JS 模块拼接压缩为 `js/app.min.js`，页面只加载此文件
- **存储**：localStorage · **图表**：Canvas 原生绘制 · **部署**：GitHub Pages / 任意静态托管

### 🚢 部署到 GitHub Pages
1. 本仓库设为 **Public**，确认 `index.html` 在 **`docs/` 目录**里
2. 仓库 → **Settings** → 左侧 **Pages**
3. Source 选 **Deploy from a branch**，Branch 选 `main` + 目录选 **`/docs`**，Save
4. 等 1~3 分钟，访问 `https://lc234c.github.io/timelog/`（**地址不含 docs**）
5. 以后提交更新，Pages 自动重新部署

> 已移除 Service Worker（`sw.js`），无需手动 bump 缓存版本，更新后强刷即可。详细图文步骤见 [`GitHub部署指南.md`](GitHub部署指南.md)。

---

<a id="安卓-app-版android-目录"></a>
## 📱 安卓 App 版（`android/` 目录）

把「工时记录」Web 应用移植到安卓的原生 App：Capacitor 6 外壳 + **100% Kotlin** 原生插件，补齐本地备份与 WebDAV 云端备份能力。

`v4.0.2` · Android 5.1+ (API 22) · Kotlin 1.9.22 · AGP 8.2.1 · Capacitor 6

### ✨ 功能特性

**日常使用**：打卡（月历默认展开）、统计（周/月工时、加班请假维度）、工资（配置/工资条/方案）、排班（班别时段、达标提醒）。

**数据持久化**：AndroidX Room (SQLite) 原生存储替代 WebView 的 localStorage，数据更稳、不怕清理。

**备份与恢复**：

| 能力 | 说明 |
|---|---|
| 保存到本地 | 通过 `MediaStore` 写入系统「下载」目录（API 29+ 免权限） |
| 系统分享 | 唤起系统分享面板，发到微信 / 云盘 / 邮件 |
| 导入备份 | 原生文档选择器（`ACTION_OPEN_DOCUMENT`）跨应用读取 |
| 文件关联导入 | 在文件管理器 / 微信点开 `.json` 备份，选本 App 自动导入 |
| **WebDAV 云端备份** | 上传 / 下载 / 连接测试；文件名按日期 `工时记录备份_YYYYMMDD_HHmm.json` 自动命名，云端累积历史 |
| **后台自动备份** | 开机 / 定时触发，原生静默上传，记录同步时间与结果 |
| **智能恢复** | 列举云端目录按服务器修改时间（`mtime`）排序取最新，也可弹窗自选历史版本 |

### 🛠 技术栈

| 层次 | 技术 |
|---|---|
| 外壳 | Capacitor 6（`https` scheme WebView） |
| 原生层 | Kotlin 1.9.22，9 个插件 / 组件，**零 Java** |
| 本地存储 | AndroidX Room 2.6.1（kapt） |
| 前端 | 原生 JavaScript + Canvas 自绘，零第三方前端库 |
| 构建 | AGP 8.2.1 / Gradle 8.2.1，JDK 17，`jvmTarget 17` |
| SDK | `compileSdk 34` / `targetSdk 34` / `minSdk 22` |

**原生插件**（`android/app/src/main/java/com/worktime/app/`）：

| 组件 | 职责 |
|---|---|
| `SqlitePlugin.kt` | Room KV 存储，替代 Web 存储 |
| `BackupPlugin.kt` | 保存到下载、系统分享、文档选择器 / 文件关联导入 |
| `WebDavPlugin.kt` | WebDAV 裸 Socket HTTP（PROPFIND/PUT/GET/MKCOL）、自动备份、列目录、自签名信任 |
| `AutoBackupScheduler.kt` / `AutoUploadReceiver.kt` | 开机 / 定时自动备份调度与执行 |
| `AppDatabase.kt` / `KvDao.kt` / `KvEntity.kt` | Room 数据库定义 |
| `MainActivity.kt` | 注册插件、处理返回键与文件关联启动 |

### 🚀 构建

**方式 A · Android Studio（推荐）**：用 Android Studio（Giraffe+）打开仓库的 `android/` 目录，Gradle 自动下载 AGP 8.2.1 与 SDK 34；**Build → Build APK(s)**，产物在 `android/app/build/outputs/apk/debug/app-debug.apk`。Capacitor 已 vendor 进工程，**无需 `npm install`**。

**方式 B · 命令行**（JDK 17 + Android SDK）：
```bash
cd android
./gradlew assembleDebug
# 产物：app/build/outputs/apk/debug/app-debug.apk
```
默认产物为 **debug 包**，未配正式签名；上架需在 `android/app/build.gradle` 的 `signingConfigs` 配置密钥。

> ⚠️ **不要执行 `npx cap sync`**：安卓版前端唯一真相源是 `android/app/src/main/assets/public/`，`cap sync` 会破坏非标准布局。

### 📖 使用说明
- **云端备份配置**：「设置」中填 WebDAV 的 `baseUrl` / 目录 / 账号密码，先测试连接，再手动上传或开启后台自动备份。
- **备份文件名**：留空即原生按日期自动生成 `工时记录备份_YYYYMMDD_HHmm.json`，云端累积历史不互相覆盖。
- **恢复**：「从云端恢复」默认取服务器最新一份，也可弹窗自选任意历史版本。

### 🔖 版本号约定（重要）
每次修改都要迭代版本号，并**同步 5 处真相源**：

| 真相源 | 位置 |
|---|---|
| `build.gradle` | `versionCode` / `versionName` |
| `version.json` | `version` / `build` / `updateAt` |
| `08-ui.js` | `APP_VERSION` 常量 + `FALLBACK_CHANGELOG` 首条 |
| `app.min.js` | 压缩版常量 `M` + 日志数组 `D`（App 实际加载） |
| APK | 由 `build.gradle` 生成 |

当前 **v4.0.2**，`versionCode 4002`。3.9.x 用 `主*100+次*10+补`，4.0.0 起改用 4000 起跳保证单调递增。

### ⚠️ 开发注意事项（踩过的坑）
1. **`app.min.js` 与 12 源模块不同步**：App 实际加载压缩版，含源模块缺失的恢复代码（`webdavList` + `mtime` 排序 + 自选弹窗）。从源模块重新 `esbuild` 会**丢失恢复功能**；改完压缩 JS 务必 `node --check app.min.js`。
2. **`sanitizeName` 兜底短路**：上传前必须先用原始文件名判空，空才走 `defaultWebDavName()`，否则空名被兜底成 `worktime-backup.json` 导致日期命名失效。
3. **改前端 = 改 `assets/public/`**：不要找根级 `www/`，不要 `npx cap sync`。

> 安卓版完整说明见 [`android/交接说明.md`](android/交接说明.md)。

### 🔐 权限
仅申请 `INTERNET`（WebDAV）、`RECEIVE_BOOT_COMPLETED` 与 `WAKE_LOCK`（后台备份）。本地备份 / 导入走 `MediaStore` 与文档选择器，**无需存储权限**。

---

## 📋 更新日志（Web 版）

### v4.0.2（2026-12-26）· 修复
- 🐛 修复「今天记加班后不实时显示、点另一天再回来才出现」：新增统一刷新入口 `invalidateOvertime()`，加班新增 / 编辑 / 删除 / 批量登记及导入时同步刷新日历加班角标与选中日加班卡片
- 🔧 加班相关渲染集合收敛到一处，避免各入口漏刷 calendar / selected / otReminder

### v4.0.1（2026-12-26）· 优化
- ⚡ 前端渲染性能优化：刷新调度兜底 48ms→16ms、去重重复 invalidate、日历按格 diff 复用 DOM、图表空数据早退、历史列表限流 200 条并提示

### v4.0.0（2026-11-02）· 里程碑
- 🎉 版本号升级至 4.0.0，与安卓 App 版对齐
- 🔧 修复云端备份文件名不带日期（原生：先判空再按日期命名）
- 🔧 修复前端压缩脚本语法问题导致的页面无法打开

### v3.9.11 / v3.9.10（2026-11-02）· 修复（仅 App 版）
- 云端恢复按服务器真实修改时间（`mtime`）排序，支持自选历史版本
- 上传默认文件名改为空串，由原生按日期自动命名

### v1.7.2（2026-08-26）· 新增
- 🆕 「从备份文件导入」，与「下载备份文件」形成闭环
- 🆕 支持选择 `工时记录备份_*.json` 一键恢复全部记录
- 🔒 导入前二次确认，格式校验失败不破坏现有数据

### v1.7.0 ~ v1.6.0（2026-08）· 新增
- 🆕 图表长按保存 PNG、打卡按钮随进度变色、自定义白/夜班时段、检查更新

### v1.0.0（2026-08-01）· 发布
- 🎉 首次发布，基础打卡 / 月历 / 统计 / 备份功能

> 注：v3.9.x / v4.0.0 涉及 WebDAV 与原生层的修复仅作用于安卓 App 版；Web 版核心功能不受影响。Web 版已移除深色模式与 Service Worker 离线缓存。

---

## ⚠️ 通用注意事项

| 事项 | 说明 |
|---|---|
| 两版数据独立 | Web 版用 localStorage，安卓版用 Room；互不共享，靠 JSON 备份迁移 |
| 数据仅存本地 | 清除浏览器数据 / 卸载 App 会丢失记录，建议定期导出 JSON 备份 |
| 云端备份为 App 专属 | WebDAV 依赖原生插件，浏览器受 CORS 限制不可用 |
| 无离线缓存（Web 版） | 已移除 Service Worker，断网无法打开 |

## 📄 License

[GNU GPL v3.0](LICENSE.md) — 自由使用与修改，但衍生作品须以相同许可证开源，并保留版权声明。

---

⭐ 如果这个项目对你有帮助，欢迎点个 Star！

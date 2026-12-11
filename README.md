# 工时记录 · Android

> 一款把「工时记录」Web 应用移植到安卓的原生 App：Capacitor 6 外壳 + **100% Kotlin** 原生插件 + 原生 JavaScript / Canvas 前端。打卡、统计、工资、排班全部保留，并针对安卓补齐了**本地备份 / 导入**与 **WebDAV 云端自动备份 / 恢复**能力。

`v4.0.0` · Android 5.1+ (API 22) · Kotlin 1.9.22 · AGP 8.2.1 · Capacitor 6

---

## ✨ 功能特性

### 日常使用
- **打卡**：记录每日工时，月历视图默认展开，支持加班、请假统计
- **统计**：周 / 月总工时、打卡天数、日均工时、含请假与加班维度
- **工资**：工资配置、工资条、薪资方案计算
- **排班**：班别时段与排班管理，达标线提醒

### 数据持久化
- 使用 **AndroidX Room (SQLite)** 原生存储替代 WebView 的 `localStorage` + `IndexedDB` 双存储方案，数据更稳、不怕 WebView 清理

### 备份与恢复
| 能力 | 说明 |
|---|---|
| 保存到本地 | 通过 `MediaStore` 写入系统「下载」目录（API 29+ 免权限），旧版回退到应用私有目录 |
| 系统分享 | 唤起系统分享面板，可直接发到微信 / 云盘 / 邮件 |
| 导入备份 | 原生文档选择器（`ACTION_OPEN_DOCUMENT`）跨应用读取 |
| 文件关联导入 | 在文件管理器 / 微信 / 邮件里点开 `.json` 备份文件，选择本 App 即自动导入 |
| **WebDAV 云端备份** | 上传 / 下载、连接测试；文件名按日期自动命名为 `工时记录备份_YYYYMMDD_HHmm.json`，云端累积历史 |
| **后台自动备份** | 开机 / 定时触发，缓存载荷后由原生静默上传，记录上次同步时间与结果 |
| **智能恢复** | 列举云端目录，按服务器修改时间（`mtime`）排序取最新，也可弹窗自选任意历史版本 |

---

## 🛠 技术栈

| 层次 | 技术 |
|---|---|
| 外壳 | Capacitor 6（`https` scheme WebView） |
| 原生层 | Kotlin 1.9.22，9 个插件 / 组件，**零 Java** |
| 本地存储 | AndroidX Room 2.6.1（kapt） |
| 前端 | 原生 JavaScript + Canvas 自绘，零第三方前端库 |
| 构建 | AGP 8.2.1 / Gradle 8.2.1，JDK 17，`jvmTarget 17` |
| SDK | `compileSdk 34` / `targetSdk 34` / `minSdk 22` |

### 原生插件（`android/app/src/main/java/com/worktime/app/`）

| 组件 | 职责 |
|---|---|
| `SqlitePlugin.kt` | Room KV 存储（`getAll/get/set/setMany/remove/clear`），替代 Web 存储 |
| `BackupPlugin.kt` | 保存到下载、系统分享、文档选择器导入、文件关联导入 |
| `WebDavPlugin.kt` | WebDAV 裸 Socket HTTP（PROPFIND/PUT/GET/MKCOL）、自动备份、列目录、自签名证书信任 |
| `AutoBackupScheduler.kt` / `AutoUploadReceiver.kt` | 开机 / 定时自动备份调度与执行 |
| `AppDatabase.kt` / `KvDao.kt` / `KvEntity.kt` | Room 数据库定义 |
| `MainActivity.kt` | 注册插件、处理返回键与文件关联启动 |

前端 12 个模块（`js/01-core.js` ~ `12-webdav.js`）拼接压缩为 `app.min.js`，由 App 直接加载。

---

## 📁 项目结构

```
工时记录-Android/
├── android/                         # 原生安卓工程（可直接用 Android Studio 打开）
│   ├── app/src/main/
│   │   ├── java/com/worktime/app/   # 9 个 Kotlin 插件 / 组件
│   │   ├── assets/public/            # ★ Web 前端唯一真相源
│   │   │   ├── index.html / style.css / version.json
│   │   │   └── js/                   # 01-core.js … 12-webdav.js + app.min.js
│   │   ├── res/                      # 图标、启动图、FileProvider 路径
│   │   └── AndroidManifest.xml       # 文件关联 / 权限
│   ├── vendor/capacitor-android/     # 内置 Capacitor 源码（免 npm install）
│   ├── build.gradle / variables.gradle / settings.gradle / gradlew
│   └── ...
├── capacitor.config.json
├── package.json / package-lock.json
├── README.md / LICENSE.md / .gitignore
└── 交接说明.md                        # 构建 / 版本 / 陷阱说明（给接手者）
```

> **前端唯一真相源是 `android/app/src/main/assets/public/`**，App 直接从此加载 `app.min.js`，无需任何同步步骤。仓库不含根级 `www/`（已在 `.gitignore` 排除），**不要执行 `npx cap sync`**。

---

## 🚀 构建

### 方式 A：Android Studio（推荐）
用 Android Studio（Giraffe 及以上）打开仓库的 `android/` 目录，Gradle 会自动下载 AGP 8.2.1 与 SDK 34；菜单 **Build → Build APK(s)**，产物在 `android/app/build/outputs/apk/debug/app-debug.apk`。Capacitor 源码模块已 vendor 进工程，**无需 `npm install`**。

### 方式 B：命令行（需 JDK 17 + Android SDK）
```bash
cd android
./gradlew assembleDebug
# 网络受限时可离线构建：/opt/gradle-8.2.1/bin/gradle assembleDebug --offline --no-daemon
# 产物：app/build/outputs/apk/debug/app-debug.apk
```

默认产物为 **debug 包**，未配置正式签名；如需上架，请在 `android/app/build.gradle` 的 `signingConfigs` 中配置密钥。

> ⚠️ **不要执行 `npx cap sync`**：前端唯一真相源是 `assets/public/`，`cap sync` 会破坏现有非标准布局。

---

## 📖 使用说明

- **云端备份配置**：在「设置」中填写 WebDAV 的 `baseUrl` / 目录 / 账号密码，可先测试连接，再手动上传或开启后台自动备份。
- **备份文件名**：留空即由原生按日期自动生成 `工时记录备份_YYYYMMDD_HHmm.json`，云端累积多份历史，不互相覆盖。
- **恢复**：选择「从云端恢复」默认取服务器最新一份，也可弹窗自选任意历史版本。

---

## 🔖 版本号约定（重要）

每次修改都要迭代版本号，并**同步以下 5 处真相源**：

| 真相源 | 位置 |
|---|---|
| `build.gradle` | `versionCode` / `versionName` |
| `version.json` | `version` / `build` / `updateAt` |
| `08-ui.js` | `APP_VERSION` 常量 + `FALLBACK_CHANGELOG` 最前新增一条 |
| `app.min.js` | 压缩版常量 `M` + 日志数组 `D`（App 实际加载） |
| APK | 由 `build.gradle` 生成 |

当前版本 **v4.0.0**，`versionCode 4000`。3.9.x 用 `主*100+次*10+补`，若 4.0.0 套公式会得 400（低于 3.9.11 的 401，安卓禁止降级），故 4.0.0 起改用 4000 起跳，后续 4.0.x = 4000 + 补。

---

## ⚠️ 开发注意事项（踩过的坑）

1. **`app.min.js` 与 12 个源模块不同步**：App 实际加载的是压缩后的 `app.min.js`，其中含有 12 个源模块里缺失的 WebDAV 恢复代码（`webdavList` + `mtime` 排序 + 自选恢复弹窗）。从源模块重新 `esbuild` 会**丢失恢复功能**；改完压缩 JS 务必用 `node --check app.min.js` 校验语法。
2. **`sanitizeName` 兜底短路**：上传文件名必须先判原始空值再 `sanitizeName`，否则空文件名会被兜底成 `worktime-backup.json`，导致日期命名失效。`BackupPlugin` 里的 `worktime-backup.json` 是**本地**备份默认名，与云端无关。
3. **改前端 = 改 `assets/public/`**：不要去找根级 `www/`，也不要 `npx cap sync`。

> 完整说明见仓库内 `交接说明.md`。

---

## 🔐 权限

仅申请 `INTERNET`（WebDAV 云端备份）、`RECEIVE_BOOT_COMPLETED` 与 `WAKE_LOCK`（后台自动备份）。本地备份 / 导入走系统 `MediaStore` 与文档选择器，**无需存储权限**。

---

## 📄 许可证

本项目采用 [GNU GPL v3.0](LICENSE.md)（强 copyleft）：允许自由使用、修改与分发，但**衍生作品必须以相同许可证开源**，并保留版权与许可证声明。完整条款见 `LICENSE.md`。

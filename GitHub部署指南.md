# 工时记录 · 上传 GitHub 并开启 Web 版

本仓库是**单仓库、两文件夹布局**：`docs/` 存 Web / PWA 版（GitHub Pages 发布源），`android/` 存安卓 App 源码。传一次，既有在线网站，又有完整源码。

> 已备好 **`工时记录-GitHub仓库/`** 文件夹（及 zip）。解压后全选上传即可。

---

## 仓库结构（上传后应长这样）

```
仓库根/
├── docs/                     ← Web 版（GitHub Pages 从此处发布）
│   ├── index.html            # 主页
│   ├── app.min.css / style.css / schedule.css
│   ├── js/                   # 01…12 + app.min.js
│   ├── manifest.json / version.json / icon-*.png / apple-touch-icon.png
│   └── .nojekyll
├── android/                  ← 安卓 App 完整工程
│   ├── app/ / vendor/ / build.gradle / gradlew …
│   ├── capacitor.config.json / package.json
│   └── 交接说明.md
├── README.md                 # 两版合一的说明（仓库首页）
├── LICENSE.md                # GPL v3.0
└── .gitignore
```

> ⚠️ 两个关键点：
> 1. `index.html` 必须在 **`docs/` 目录**里（不是仓库根）。
> 2. Pages 的发布目录要选 **`/docs`**（不是 `/ (root)`）——GitHub 从分支发布只认根目录或 `/docs`，所以 Web 版必须叫 `docs`。
>
> 访问地址仍是 `https://用户名.github.io/仓库名/`，**不带 docs**。

---

## 第 1 步：新建仓库

1. 打开 <https://github.com>，登录，点右上角 **`+` → New repository**。
2. 填写：
   - **Repository name**：例如 `worktime`（仅英文/数字/横杠）
   - **Description**（可选）：`工时记录 · Web + Android`
   - 选 **Public**（免费账户只有公开仓库能用 Pages）
   - **不要**勾选 "Add a README"（用我们自己的）
3. 点 **Create repository**。

---

## 第 2 步：上传文件（网页操作，无需装软件）

1. 解压 `工时记录-GitHub仓库.zip`，打开 `工时记录-GitHub仓库` 文件夹。
2. 仓库页面点 **Add file → Upload files**。
3. 全选文件夹里的所有内容拖进上传框：`docs` 文件夹、`android` 文件夹、`README.md`、`LICENSE.md`、`.gitignore`。
   - `docs`、`android` 是子文件夹，一起拖进去，GitHub 会保留目录结构（`android` 约 2.9 MB / 190 文件，可一次传完）。
   - ⚠️ 上传界面若看不到点开头文件（`.nojekyll`、`.gitignore`）或 `LICENSE.md`，**可跳过**——不影响网站，之后补即可。
4. 底部填提交信息如 `Initial commit`，点 **Commit changes**。

> 拖拽太多文件不稳定时，可分批：先传 `docs/`（保证网站能开），再传 `android/`，最后传根目录的 README 等。

---

## 第 3 步：开启 GitHub Pages（注意选 /docs）

1. 仓库点 **Settings** → 左侧 **Pages**。
2. **Build and deployment**：
   - **Source** 选 **Deploy from a branch**
   - **Branch** 选 `main`
   - **目录下拉框选 `/docs`** ← 这一步是关键，别选成 `/ (root)`
   - 点 **Save**。
3. 等 1–2 分钟刷新，顶部出现绿色提示 **"Your site is live at https://用户名.github.io/仓库名/"**。

---

## 第 4 步：访问

打开 `https://你的用户名.github.io/worktime/`（换成你的仓库名，**地址里没有 docs**）。手机上「添加到主屏幕」即可当 PWA 用。

- 更新网站：改 `docs/` 里的文件并重新提交，Pages 自动重新部署（约 1 分钟）。
- 安卓源码：进仓库 `android/` 目录查看，或克隆整个仓库后用 Android Studio 打开 `android/` 构建 APK。

---

## 常见问题

**Q：上传后打开是 404？**
A：确认 `index.html` 在 **`docs/`** 里，且 Pages 的目录选的是 **`/docs`**（不是 root）。首次部署等 1–2 分钟。

**Q：为什么 Web 版必须叫 docs？**
A：GitHub Pages 从分支发布时，源文件夹只支持根目录 `/` 或 `/docs` 两种。叫 `web` 等其他名字下拉框里没有，得写 GitHub Actions。用 `docs` 最省事，且访问地址仍不带 docs。

**Q：页面空白 / 样式错乱？**
A：确认 `docs/js` 文件夹、`app.min.css`、`manifest.json` 都传了。所有路径为相对路径，部署在 `/docs` 下不会错乱。

**Q：两版数据通用吗？**
A：**不通用**。Web 版存浏览器 localStorage，App 版存原生 Room 数据库，靠 JSON 备份互导迁移。

**Q：Web 版能用云端备份吗？**
A：不能。WebDAV 依赖原生插件，浏览器受 CORS 限制不可用；这是安卓 App 专属。打卡/统计/工资/排班核心功能正常。

**Q：想用自定义域名？**
A：Pages 设置页 **Custom domain** 填域名，并在 DNS 加 CNAME 指向 `用户名.github.io`。

---

## 附：用命令行上传（可选，推荐大仓库）

网页拖拽 190 个文件较慢，熟悉 git 的话推荐命令行（一次传完，含点开头文件）：

```bash
# 1. 进入解压后的仓库目录
cd 工时记录-GitHub仓库

# 2. 初始化并提交
git init
git add .
git commit -m "Initial commit"

# 3. 关联远程仓库并推送（地址在建仓后页面上有）
git remote add origin https://github.com/你的用户名/worktime.git
git branch -M main
git push -u origin main
```

然后 Settings → Pages 按第 3 步（目录选 `/docs`）开启即可。以后更新：`git add . && git commit -m "update" && git push`。

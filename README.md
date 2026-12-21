# StreamHub Vision

A modern video streaming application built with React and Vite, optimized for Vercel / Cloudflare Pages deployment.

## 功能更新

- **聚合搜索边搜边显**：聚合模式下每个线路返回后立即合并去重并展示，无需等待全部线路完成；顶部实时显示已完成源数量。
- **预开下一集（无感切集）**：在「设置 -> 预开下一集」中开启后，播放时后台同时创建后 3 集播放器，每集预缓冲约 30 秒；点击「下一集」或自动连播时直接切换到已缓冲好的播放器。
- **三端在线构建**：`.github/workflows/build.yml` 自动构建网页版、兼容 Android 4.x（minSdk 19 / Android 4.4）的安卓 APK 以及 Windows NSIS 安装包。

## 在线构建（GitHub Actions）

工作流文件：`.github/workflows/build.yml`

- **触发条件**：
  - 手动构建：Actions -> `Build & Release` -> `Run workflow`，可选择版本递增方式（`patch` / `minor` / `major` / `none`）、指定版本号、是否创建 GitHub Release（默认勾选）。
  - 推送 `v*` 标签：直接用标签版本号构建并发布 Release，例如 `git tag v1.0.0 && git push origin v1.0.0`。
  - 推送到 `main` / `master`、Pull Request：用当前版本号构建产物，不递增、不发布 Release。
- **版本号递增机制**（`scripts/version.mjs`）：
  - 版本基数为仓库最新的 `v*` 标签；仓库还没有标签时，首次发布固定为 `1.0.0`。
  - 之后手动构建按选择递增：`patch`（1.0.0 -> 1.0.1）、`minor`（1.0.0 -> 1.1.0）、`major`（1.0.0 -> 2.0.0）；填写“指定版本号”则直接使用该版本。
  - 构建前自动把版本写入 `package.json`（Windows 安装包版本）与 `android-native/app/build.gradle` 的 `versionName` / `versionCode`（`versionCode = major*10000 + minor*100 + patch`）。
- **产物（Actions -> Artifacts）**：
  - `streamhub-web`：`StreamHub-web-<版本>.zip`（静态站点，可直接部署 Vercel / Cloudflare Pages）与 `StreamHub-single-<版本>.html`（单文件离线版）。
  - `streamhub-android`：`StreamHub-android-4.x-<版本>-release.apk`（minSdk 19，原生 WebView 壳 + Vite legacy 产物）。
  - `streamhub-windows`：`StreamHub Setup <版本>.exe` 等 Windows NSIS 安装包（electron-builder 输出，x64 + ia32）。
- **GitHub Release**：推送 `v*` 标签，或手动触发并勾选 `release` 时，自动创建对应 `v<版本>` 标签与 Release 并上传三端产物。
- **安卓签名**：默认在 CI 中生成临时签名证书；如需固定签名，可在仓库 Secrets 配置：
  - `ANDROID_KEYSTORE_BASE64`（keystore 文件 base64）
  - `ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`

### 可选的自动部署网页版

推送到 `main` 时，如配置了对应 Secrets，工作流会自动部署网页版；未配置则自动跳过：

- **Cloudflare Pages**：`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`；可选仓库变量 `CLOUDFLARE_PAGES_PROJECT`（默认 `streamhub`）。仓库已包含 `functions/api/proxy.js`（Pages Function）与 `public/_redirects`。
- **Vercel**：`VERCEL_TOKEN`；可选 `VERCEL_ORG_ID`、`VERCEL_PROJECT_ID`。仓库已包含 `api/proxy.js` 与 `vercel.json`。

## 部署指南 (Deployment Guide)

### 1. 推送到 GitHub
将本项目的所有文件上传/推送到您的 GitHub 仓库。

```bash
git init
git add .
git commit -m "Initial commit"
git branch -M main
git remote add origin <您的仓库地址>
git push -u origin main
```

### 2. 在 Vercel 上导入
1. 登录 [Vercel](https://vercel.com)。
2. 点击 "Add New..." -> "Project"。
3. 选择 "Import Git Repository" 并连接您的 GitHub 账号。
4. 选择刚刚上传的 `streamhub-vision` 仓库。
5. **Framework Preset** 选择 `Vite`。
6. 点击 **Deploy**。

### 3. 在 Cloudflare Pages 上部署
1. 登录 Cloudflare Dashboard -> Workers & Pages -> Create -> Pages -> Connect to Git。
2. 构建命令填 `npm run build`，输出目录填 `dist`。
3. `functions/api/proxy.js` 会自动作为 Pages Function 部署，`public/_redirects` 会被复制到 `dist`。

### 4. 配置说明
- 本项目包含一个 Serverless Function (`api/proxy.js`) 用于解决视频源的跨域(CORS)问题。
- `vercel.json` 已经配置好了单页应用(SPA)的路由重写规则。
- Cloudflare Pages 使用 `functions/api/proxy.js` 提供同样的 `/api/proxy` 能力。

## 本地开发与打包

```bash
npm install
npm run dev
```

### 打包网页版（本地 / 离线）

```bash
npm run build         # 常规静态站点，输出 dist/
npm run build:single  # 单文件内联版，输出 dist/index.html（可 file:// 直接打开）
```

### 打包 Android 4.x 版本（原生 WebView 壳，minSdk 19）

需要 JDK 17（Android SDK 命令行工具要求）、Android SDK（platform 33 / build-tools 33.0.2）和 Gradle 7.5+（CI 使用 7.5.1）：

```bash
npm run build:android-web
gradle -p android-native assembleRelease
# 产物：android-native/app/build/outputs/apk/release/app-release.apk
```

> `android-native/app/build.gradle` 的 release 签名读取环境变量 `KEYSTORE_FILE`、`KEYSTORE_PASSWORD`、`KEY_ALIAS`、`KEY_PASSWORD`，未提供时使用默认测试签名配置。
> `build:android-web` 会调用 `scripts/transpile-android-assets.mjs` 将 tailwind / artplayer 等第三方脚本降级为 ES5 并注入 regenerator-runtime，确保 Android 4.4 (Chromium 30) WebView 能正常解析。
> 原有的 HBuilderX 工程目录 `android/` 保持不动，仍可用 `npm run build:android` + HBuilderX 云打包。

### 打包 Windows 版本

```bash
npm run electron:build
# 产物：release/ 目录下的 NSIS 安装包
```

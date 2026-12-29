# @wysl/dsh-remote-mirror

专门用于控制 **DeepSeek Harness (DSH)** 的单端口远程控制插件：
- **单端口架构**：PC 端只开放 **1 个端口**（默认 `8787`），同时承载认证页、静态资源、HTTP API、SSE、WebSocket 与 PWA。
- **强制配置认证**：未在 PC 端完成管理员密码初始化前，自动拒绝所有外部连接；支持 **密码 (scrypt) + TOTP 二次验证 + 一次性扫码/6 位 PIN 配对 + 设备会话吊销 + 防爆破限流 + CSWSH 校验**。
- **完整 PC 端布局与全部功能**：透明反代 DSH 本机 loopback Web GUI（含全部已装插件 UI 与 RPC），在手机端保持桌面逻辑宽度（默认 `1366px`，可切换 `1280/1366/1440/1680`、适应屏宽 / 1:1 像素、长按右键与快捷键条）。
- **支持 域名 + HTTPS + IP**：支持自有域名证书（`custom`）、内置支持域名+IP SAN 的本地 HTTPS 证书（`self-signed`，含 iOS `.mobileconfig` 信任描述文件），以及前置反代模式（`http`）。
- **兼容 iOS 26 / iOS 27**：提供 **PWA 桌面 Web App** 与 **原生 SwiftUI `WKWebView` 壳工程 (`ios/`)**（配 GitHub Actions `macos-latest` 自动构建未签名 `.ipa`）。

## 1. 本地编译与测试（Windows / Node 22+）

```powershell
pnpm install
pnpm typecheck
pnpm build
pnpm test
```

编译产物位于 `dist/`：`dist/index.js`、`dist/client.js`、`dist/mirror-runtime.js`、`dist/standalone.js`。

## 2. 挂载到 DSH Desktop

在 `~/.dsh/profiles/desktop/package.json` 的 `dependencies` 与 `dsh.profile.bundles` 中链接本目录（或在 DSH 插件管理中安装本地包）：

```json
"@wysl/dsh-remote-mirror": "link:/path/to/dsh-remote-mirror"
```

重启 DeepSeek Harness Desktop 后，在 **插件 → 远程桌面镜像** 中：
1. 设置管理员密码（解锁远程访问）；
2. 配置域名、IP、单端口（默认 `8787`）与 TLS 模式（自有证书选 `custom`，局域网 IP/域名直连选 `self-signed`）；
3. 点击生成 **5 分钟配对二维码 / 6 位 PIN**，用 iPhone 扫码即可进入完整 PC 端界面。

## 3. iOS 26 / iOS 27 使用方式

### 方式一：Safari PWA（推荐，免签名）
1. 若使用 `self-signed` 本地 HTTPS，先在 Safari 访问 `https://<你的IP或域名>:8787/__auth/ios-cert.mobileconfig` 安装描述文件，并在 **设置 → 通用 → 关于本机 → 证书信任设置** 中开启完全信任。
2. 登录完成后，在 Safari 点击分享 → **添加到主屏幕**，以独立全屏 Web App 打开。

### 方式二：原生 iOS 壳（`ios/`）
- 在 macOS 上执行 `cd ios && xcodegen generate` 打开 `DshRemoteMirror.xcodeproj` 编译；
- 或推送到 GitHub 后手动触发 `.github/workflows/build-ios.yml`，下载 `DshRemoteMirror-unsigned.ipa` 进行自签/侧载安装。

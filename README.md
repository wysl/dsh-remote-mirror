# @wysl/dsh-remote-mirror

专门用于控制 **DeepSeek Harness (DSH)** 的单端口远程控制插件：
- **单端口架构**：PC 端只开放 **1 个端口**（默认 `8787`），同时承载认证页、静态资源、HTTP API、SSE、WebSocket 与 PWA。
- **强制配置认证**：未在 PC 端完成管理员密码初始化前，自动拒绝所有外部连接；支持 **密码 (scrypt) + TOTP 二次验证 + 一次性扫码/6 位 PIN 配对 + 设备会话吊销 + 防爆破限流 + CSWSH 校验**。
- **完整 PC 端布局与全部功能**：透明反代 DSH 本机 loopback Web GUI（含全部已装插件 UI 与 RPC），在手机端保持桌面逻辑宽度（默认 `1366px`，可切换 `1280/1366/1440/1680`、适应屏宽 / 1:1 像素、长按右键与快捷键条）。
- **支持 域名 + HTTPS + IP**：支持自有域名证书（`custom`）、内置支持域名+IP SAN 的本地 HTTPS 证书（`self-signed`，含 iOS `.mobileconfig` 信任描述文件），以及前置反代模式（`http`）。
- **兼容 iOS 26 / iOS 27**：提供 **PWA 桌面 Web App** 与 **原生 SwiftUI `WKWebView` 壳工程 (`ios/`)**（配 GitHub Actions `macos-15-intel` 自动构建未签名 `.ipa`）。

## 界面预览

### PC 端插件设置面板（DeepSeek Harness）
![PC 端插件设置面板](docs/screenshots/dsh-plugin-settings.png)

### iOS 端原生 App（主机列表 & 完整 PC 桌面映射）
<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshots/ios-host-list.jpg" alt="iOS 主机列表与默认体验设置" width="320" />
      <br /><sub>主机列表 · 延迟测速 · 默认体验设置</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshots/ios-workspace-sidebar.jpg" alt="iOS 完整 PC 桌面与智能抽屉侧栏" width="320" />
      <br /><sub>完整 PC 桌面 · 左边缘呼出侧栏</sub>
    </td>
  </tr>
</table>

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
- 或从 GitHub Releases 下载已构建好的 `DshRemoteMirror-unsigned.ipa` 进行自签/侧载安装。

## 4. TOTP 二次验证（2FA）配置与使用流程

启用 TOTP 后，所有通过**密码登录**的新设备都必须同时提供管理员密码与 6 位 RFC 6238 动态口令（支持单次防重放），适合公网域名暴露或多环境远程访问场景。

### 启用步骤（PC 端）
1. 在 PC 端 DSH 打开 **设置 → 插件 → DSH Remote Mirror**，确保已设置至少 8 位管理员密码。
2. 点击 **「配置 TOTP 二次验证」**，页面会生成一个专属 TOTP 二维码与 Base32 密钥。
3. 在手机上打开 **验证器 App**（推荐 iPhone 自带 **「密码」App**，或 Google Authenticator / Microsoft Authenticator / 1Password），扫描该二维码添加动态令牌（注意：**不要**用 DSH Remote App 扫码）。
4. 将验证器中实时跳动的 **6 位数字** 填回 PC 端下方的输入框，点击 **「验证并启用 TOTP」**。
5. 页面顶部出现绿色提示 **`TOTP 双因素认证已启用。`** 且按钮变为 **「关闭 TOTP」** 时，即启用成功。

### 登录与验证说明
- **触发方式**：在手机端主机列表中**直接点击主机进入密码登录页**（或在控制面板点「退出当前登录」/ 在 PC 端「已登录设备」中吊销旧会话后重新进入），登录页会自动展示 **「管理员密码」** 与 **「动态验证码 (TOTP)」** 两个输入框。
- **与扫码配对的区别**：PC 端生成的「5 分钟配对二维码 / 6 位 PIN」属于现场一次性设备授权，配对后会直接签发长期会话 Cookie（默认 30 天），不经过密码与 TOTP 登录页；如需让已有设备立即重新校验，请在 PC 端吊销对应会话或在手机端点击「退出当前登录」。
- **时间同步提醒**：TOTP 强依赖 PC 与手机的系统时间一致（允许误差 ±30 秒）；若校验失败，请先确认两端已开启自动网络对时。

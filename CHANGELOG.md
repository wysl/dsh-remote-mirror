# Changelog

## 0.4.9

### ✨ 新增功能
- **PC 端「多地址一键打包二维码」**：PC 端生成 5 分钟配对二维码时，自动将公网域名、局域网 IP、VPN IP（最多 3 个去重地址）及 PC 主机名一起打包（向后兼容 Safari 扫码）；iOS 原生 App 扫码一次即可自动导入并合并全部线路进同一张主机卡。
- **iOS 主屏幕长按快捷入口（Home Screen Quick Actions）**：长按 iPhone 桌面上的 `DSH Remote` 图标，直接弹出最近连接的最多 3 台 PC 主机（「直连 xxx」）及「扫码一键配对」，支持冷启动与热切换一步进桌面。
- **长任务完成 / 等待授权手机推送（Bark / 飞书 / 企微 / Webhook）**：新增 `TaskNotificationWatcher` 监听 DSH `session/event` 与 `agent/status`，支持 Bark（含 iOS 时效性提醒音）、飞书自定义机器人（支持官方 HMAC-SHA256 加签）、企业微信 Markdown 与通用 JSON Webhook，自动过滤 `subagent` / `side` 会话，支持最短耗时阈值与 15 秒授权防抖，并在 PC 设置页支持一键「发送测试推送」。

### 🎨 界面优化
- **PC 端 DSH 设置面板高对比度 4 分页重构**：基于 DSH 原生 `--dsw-alias-*` 设计系统重构 `src/client.js` 为 **「连接与设备 | 安全认证 | 网络与端口 | 手机推送」** 四分页；顶部常驻高对比状态色带与实心状态胶囊（可点击一键复制访问地址），选中标签与按钮采用醒目实心亮蓝高对比视觉，网络设置升级为 2 列规整网格并补齐会话有效期天数配置。

## 0.4.8

### ✨ 新增功能
- **右滑控制面板 3 分页重构（`操控` | `线路` | `设置`）**：按 Apple HIG 重新梳理半屏控制台层级——默认「操控」页采用 2×2 控制中心大瓷砖（侧边栏 / 虚拟触控板 / 刷新页面 / 主机列表）+ 紧凑快捷键条 + 精简视图比例，一屏看完无需滚动；「线路」页集中展示当前主机 1~3 条线路测速、其他 PC 一键切换与退出登录；「设置」页将悬浮控制钮与停靠角落收口为单行下拉菜单，彻底告别杂乱长列表。
- **桌面内免重登热切线路 & 服务端 `/__auth/handoff`**：iOS 切换同一台主机的局域网 IP / VPN IP / 域名时，自动通过 `WKHTTPCookieStore` 同步未过期 `__dsh_rm_sess` 会话（即使原局域网 IP 已离线也可免重输密码和 TOTP）；退出登录时同步清空该主机全部地址 Cookie；服务端同步新增 30 秒单次防重放的 `POST/GET /__auth/handoff` 跨地址换票接口。
- **iOS 切后台回前台「断线自愈」与断网切线提示**：补齐 `webViewWebContentProcessDidTerminate` 防后台白屏；回到前台自动探测当前线路与 JS 活性，若当前线路已断开则并发探测该主机备用地址并在顶部弹出轻提示条支持一键切线或重连。
- **iOS App 内置版本检测**：新增 `UpdateChecker`，首页启动静默检查 GitHub Releases 最新版本，发现新版展示轻量横幅，「关于与更新」支持随时手动检查并跳转下载新版 IPA。

### 🐛 问题修复
- **增强 WKWebView 原生文件下载导出**：补齐 `Content-Disposition: attachment` 下载拦截、为 `WKDownload` 接入自签 TOFU 证书信任（修复自签 HTTPS 下无法下载文件的问题），新增顶部下载状态 Toast 与完成后自动唤起 iOS 原生分享菜单。

### 🔒 安全加固
- **自签证书 TOFU 指纹固定（防公共 Wi-Fi 中间人）**：新增 `CertificatePinStore`，开启自签信任后首次连接自动固定叶证书 SHA-256 指纹（测速、WebView 与下载统一校验）；后续若证书指纹突变立即拦截连接，测速标红「证书指纹变化」并弹出原生安全告警展示新旧指纹，编辑主机页支持查看与重置已固定指纹。

## 0.4.7

### ✨ 新增功能（iOS 原生 App）
- **单连接卡支持最多 3 个连接地址**：编辑/新增主机支持同时配置 1~3 个地址（如局域网 IP、VPN IP 与公网域名）并一键并发测速，兼容旧版已保存主机无损迁移。
- **主页 `PASS` 聚合状态与点击弹窗选地址**：并发探测卡片下所有地址，只要有任意一个地址连通，主页卡片立即显示绿色 **`PASS`**（全部不通显示 **`超时`**）；点击主机卡弹出地址选择列表，每行展示一个地址及其实时延迟（`XX ms`）或 **`超时`**，点击任意行立即连接。
- **备用地址自签证书兼容**：按当前选中地址的 Host 动态匹配自签证书信任，切换备用 IP / 域名不会出现证书拦截或会话串台。

## 0.4.6

### ✨ 新增功能
- **iOS 精确机型识别与自动回传设备名**：iOS 原生 App 通过 `utsname`（`hw.machine`）自动识别 iPhone 14/15/16/17 全系精确机型（如 `iPhone 16 Pro Max (iOS 26)`），首页「默认体验」新增可选的「本机设备名」自定义项；无论是密码登录、6 位配对码还是 5 分钟二维码一键配对，均会自动将设备名回传至 PC 端「已授权设备」列表，告别笼统的 `Remote Browser`。
- **插件文档与预览图完善**：`README.md` 新增 PC 端设置面板与 iOS 端实机脱敏截图，以及完整的 TOTP 二次验证（2FA）配置与使用说明。

### 🐛 问题修复
- **根治在线热更新插件时的端口占用（`EADDRINUSE` / `未启动`）**：`RemoteMirrorGateway.stop()` 新增 `closeAllConnections()` 立即释放空闲 keep-alive 连接，并在 `start()` 前增加进程级端口接管（自动停掉残留旧实例），确保在 DSH 插件市场直接更新后端口立即可用；设置页状态卡片同时新增 `status.lastError` 红色报错提示。

## 0.4.5

### 🐛 问题修复
- **修复登录页内联脚本语法错误导致的密码登录死循环**：`src/gateway/auth-ui.ts` 中 `redirectTo` 正则字面量在模板字符串内未二次转义导致渲染出非法语法，造成表单 `submit` 拦截失效、提交密码后退化为 `GET` 刷新并清空重输；现已改为纯字符串前缀校验，并为密码/配对码表单补全 `method="post"` 兜底，密码登录与 TOTP 二次验证恢复正常。
- **补齐登录页脚本编译单测**：`tests/gateway.test.ts` 新增 `vm.Script` 语法编译断言，确保 `GET /__auth/login` 渲染出的内联 `<script>` 始终可正常解析。

## 0.4.4

### ✨ 新增功能
- **npm OIDC 自动发布流水线**：新增 `.github/workflows/publish.yml`，通过 GitHub OIDC Trusted Publishing（无需长期 `NPM_TOKEN`）自动执行类型检查、构建、单测并以 `npm stage publish --access public` 暂存发布至 npmjs，同时在 `build-ios.yml` 中自动提取 `CHANGELOG.md` 生成结构化中文 Release Notes。
- **DSH 第三方插件运行域（`IFrameScriptRealm`）全量桥接**：在主页面入口同步注入 `__DSH_RM_REALM_BRIDGE__`，为 DSH 的隐藏插件域 `<iframe data-realm="...">` 初始化与顶层一致的 `https:` 基准地址，并将 `fetch` / `EventSource` / `XMLHttpRequest` / `WebSocket`（含跨 Realm `AbortSignal` 与 `Headers`）透明桥接到已鉴权顶层上下文，完整兼容便签墙、设计台、影音架、插件市场等全部第三方插件。
- **上游回环长连接与并发换票去重**：`DshUpstreamResolver` 新增 `inflight` 并发去重锁与 `generation` 代际保护；`RemoteMirrorGateway` 启用本地回环 `keepAlive` 长连接池并对幂等 `GET`/`HEAD` 遇上游 `401` 自动重签 Cookie 透明重试一次，同时为 SSE 响应即时 `flushHeaders()`。

### 🐛 问题修复
- **修复与 `ds-harness-remote` 共存时第三方插件报 403 / 无法连接**：精准放行 `ds-harness-remote` 的 3 个只读路由探测接口（`/ds-harness-remote/plugin.route.resolve`、`/ds-harness-remote/status`、`/ds-harness-remote/status.events`），彻底解决手机端访问「便签墙」提示「登录状态已失效」与「设计台」提示「连不上预览」的问题。
- **修复 SPA 主页 304 缓存与插件 HTML 误注入**：主入口 HTML 剥离 `If-None-Match` / `If-Modified-Since` 并返回 `Cache-Control: no-cache` 避免 iOS `WKWebView` 命中旧缓存；排除 `/dsh-design-studio/api/*` 等插件 HTML 接口，避免向设计台预览画布误注入运行时脚本。

### 🔒 安全加固
- **跨站子资源读防护（纵深防御）**：网关入口拦截 `Sec-Fetch-Site: cross-site` 且非 `navigate` 模式的子资源读请求（`403`），仅在通过网关同源与会话校验后才向本地回环剥离 `Sec-Fetch-*` 头。
- **严格隔离未受信任沙盒 iframe**：`isRealmIframe` 显式排除所有 `sandbox` 与 `srcdoc` iframe，确保设计台预览沙盒等不受信任内容绝不会获得顶层鉴权桥接；同时在 `dsh-upstream.ts` 补齐 `inflight` 异常 `.catch()/.finally()` 清理，防止换票异常导致状态卡死。
- **保持敏感管理接口严格封锁**：`/plugins/dsh-remote-mirror/api/*`、`/__remote/*` 以及 `ds-harness-remote` 的所有写操作/配对/配置接口继续严格返回 `403`。

## 0.4.3

### ✨ 优化与改进
- **iOS 键盘弹出 120Hz 顺滑同步动画**：新增纯 UIKit `KeyboardAvoidingWebContainer`，直接跟随系统原生键盘曲线（`UIKeyboardAnimationCurveUserInfoKey`）同步调整底边约束；`WorkspaceView` 忽略 `.keyboard` 安全区，消除键盘弹出时的视口重写与缩放抖动风暴。

## 0.4.2

### 🐛 问题修复
- **消除右侧双滚动条**：iOS 控制钮默认改为隐藏（右边缘左滑呼出面板），贴边样式改为带箭头的磨砂拉耳；移动端隐藏 DSH 桌面端常驻 `::-webkit-scrollbar` 与滚动条占位槽。
- **修复长会话轻微上滑连环暴跳**：在 iOS 端屏蔽失效的原生 `overflow-anchor` 判定，并新增顶部插页锚点守卫与 UIKit 惯性刹停，彻底解决切换长会话后轻微上滑瞬间跳回早期记录的问题。

### 🔒 安全加固
- 修复登录页反射型 XSS 与 `//evil.com` 开放重定向，补充严格 CSP；新增 TOTP 单次防重放、改密自动吊销旧会话与 WS、内部双斜杠 `//` 绕过拦截、HTML 注入 5MB 上限及连接超时/死链清理。

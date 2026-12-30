export interface LoginPageOptions {
  configured: boolean;
  totpEnabled: boolean;
  tlsSelfSigned: boolean;
  errorMessage?: string;
  redirectTo?: string;
}

function esc(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeRedirectPath(raw: unknown): string {
  if (typeof raw !== 'string') return '/';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return '/';
  // Must be a single-slash relative path: disallow protocol-relative //evil.com, /\evil.com, and control chars
  if (!/^\/(?!\/|\\)/.test(trimmed) || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return '/';
  }
  return trimmed;
}

export function renderAuthPage(opts: LoginPageOptions): string {
  const redirect = sanitizeRedirectPath(opts.redirectTo);
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
  <meta name="apple-mobile-web-app-title" content="DSH Remote" />
  <meta name="theme-color" content="#0b1220" />
  <link rel="manifest" href="/__dsh_remote/manifest.webmanifest" />
  <link rel="icon" type="image/svg+xml" href="/__dsh_remote/icon.svg" />
  <title>DSH Remote Mirror · 安全认证</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #070d1a;
      --card: rgba(15, 23, 42, 0.78);
      --border: rgba(148, 163, 184, 0.22);
      --text: #f1f5f9;
      --muted: #94a3b8;
      --accent: #38bdf8;
      --accent-2: #6366f1;
      --danger: #fb7185;
    }
    * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    html, body {
      margin: 0;
      min-height: 100dvh;
      background: radial-gradient(circle at 20% 0%, #172554 0%, var(--bg) 62%);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Segoe UI", sans-serif;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: calc(20px + env(safe-area-inset-top)) 16px calc(20px + env(safe-area-inset-bottom));
    }
    .card {
      width: 100%;
      max-width: 410px;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 24px;
      padding: 26px 22px;
      backdrop-filter: blur(24px) saturate(140%);
      -webkit-backdrop-filter: blur(24px) saturate(140%);
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45);
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 12px;
      margin-bottom: 18px;
    }
    .brand img { width: 42px; height: 42px; border-radius: 12px; }
    .brand h1 { font-size: 18px; margin: 0; font-weight: 650; }
    .brand p { font-size: 12.5px; margin: 2px 0 0; color: var(--muted); }
    .tabs {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 6px;
      background: rgba(15, 23, 42, 0.7);
      padding: 4px;
      border-radius: 14px;
      margin-bottom: 16px;
    }
    .tab {
      border: 0;
      background: transparent;
      color: var(--muted);
      padding: 9px 10px;
      border-radius: 10px;
      font-size: 13.5px;
      font-weight: 600;
      cursor: pointer;
    }
    .tab.active {
      background: rgba(56, 189, 248, 0.18);
      color: #e0f2fe;
    }
    label {
      display: block;
      font-size: 12.5px;
      color: var(--muted);
      margin: 12px 0 6px;
    }
    input {
      width: 100%;
      height: 46px;
      border-radius: 13px;
      border: 1px solid var(--border);
      background: rgba(2, 6, 23, 0.65);
      color: var(--text);
      padding: 0 14px;
      font-size: 16px;
      outline: none;
    }
    input:focus { border-color: var(--accent); }
    button.submit {
      width: 100%;
      height: 48px;
      margin-top: 18px;
      border: 0;
      border-radius: 14px;
      background: linear-gradient(135deg, var(--accent), var(--accent-2));
      color: #020617;
      font-weight: 700;
      font-size: 15.5px;
      cursor: pointer;
    }
    button.submit:disabled { opacity: 0.6; cursor: wait; }
    .error {
      margin-top: 12px;
      padding: 10px 12px;
      border-radius: 12px;
      background: rgba(251, 113, 133, 0.14);
      border: 1px solid rgba(251, 113, 133, 0.35);
      color: #fecdd3;
      font-size: 13px;
      display: ${opts.errorMessage ? 'block' : 'none'};
    }
    .notice {
      padding: 14px;
      border-radius: 14px;
      background: rgba(56, 189, 248, 0.1);
      border: 1px solid rgba(56, 189, 248, 0.28);
      font-size: 13.5px;
      line-height: 1.55;
      color: #bae6fd;
    }
    .footer-links {
      margin-top: 16px;
      padding-top: 14px;
      border-top: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      gap: 8px;
      font-size: 12.5px;
      color: var(--muted);
    }
    .footer-links a {
      color: var(--accent);
      text-decoration: none;
    }
    .hidden { display: none; }
  </style>
</head>
<body>
  <main class="card" id="auth-card" data-redirect="${esc(redirect)}">
    <div class="brand">
      <img src="/__dsh_remote/icon.svg" alt="DSH Remote" />
      <div>
        <h1>DSH Remote Mirror</h1>
        <p>单端口完整 PC 端远程控制台</p>
      </div>
    </div>

    ${
      !opts.configured
        ? `<div class="notice">
            <strong>尚未完成 PC 端认证配置</strong><br/>
            为了保障安全，首次使用请先在 PC 端 DeepSeek Harness 的 <em>插件 → DSH Remote Mirror</em> 设置管理员密码或生成配对码，完成后即可从手机登录。
          </div>`
        : `<div class="tabs" role="tablist">
            <button type="button" class="tab active" data-mode="password">密码登录</button>
            <button type="button" class="tab" data-mode="pin">6 位配对码</button>
          </div>

          <form id="form-password" method="post" action="/__auth/login">
            <label for="pwd">管理员密码</label>
            <input id="pwd" name="password" type="password" autocomplete="current-password" required placeholder="输入在 PC 端设置的密码" />
            ${
              opts.totpEnabled
                ? `<label for="totp">动态验证码 (TOTP)</label>
                   <input id="totp" name="totp" type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="one-time-code" required placeholder="6 位动态口令" />`
                : ''
            }
            <label for="label-pwd">设备名称（可选）</label>
            <input id="label-pwd" name="label" type="text" placeholder="例如：iPhone 17 Pro" />
            <button class="submit" type="submit">验证并进入完整 PC 桌面</button>
          </form>

          <form id="form-pin" method="post" action="/__auth/pair" class="hidden">
            <label for="pin">PC 端一次性配对码</label>
            <input id="pin" name="pin" type="text" inputmode="numeric" maxlength="6" required placeholder="输入 6 位数字配对码" />
            <label for="label-pin">设备名称（可选）</label>
            <input id="label-pin" name="label" type="text" placeholder="例如：iPhone 17 Pro" />
            <button class="submit" type="submit">配对并进入完整 PC 桌面</button>
          </form>

          <div id="err" class="error">${opts.errorMessage ? esc(opts.errorMessage) : ''}</div>`
    }

    <div class="footer-links">
      <span>iOS 26 / iOS 27 建议在 Safari 中「添加到主屏幕」以全屏 Web App 运行。</span>
      ${
        opts.tlsSelfSigned
          ? `<a href="/__auth/ios-cert.mobileconfig">下载 iOS 本地 HTTPS 信任证书描述文件 (.mobileconfig)</a>`
          : ''
      }
    </div>
  </main>

  <script>
    (function () {
      const cardEl = document.getElementById('auth-card');
      const rawRedirect = (cardEl && cardEl.getAttribute('data-redirect')) || '/';
      const redirectTo =
        rawRedirect.startsWith('/') && !rawRedirect.startsWith('//') && rawRedirect.indexOf('\\\\') === -1
          ? rawRedirect
          : '/';
      const tabs = document.querySelectorAll('.tab');
      const formPwd = document.getElementById('form-password');
      const formPin = document.getElementById('form-pin');
      const errEl = document.getElementById('err');

      function showErr(msg) {
        if (!errEl) return;
        errEl.textContent = msg;
        errEl.style.display = 'block';
      }

      tabs.forEach((btn) => {
        btn.addEventListener('click', () => {
          tabs.forEach((b) => b.classList.remove('active'));
          btn.classList.add('active');
          const mode = btn.getAttribute('data-mode');
          formPwd?.classList.toggle('hidden', mode !== 'password');
          formPin?.classList.toggle('hidden', mode !== 'pin');
          if (errEl) errEl.style.display = 'none';
        });
      });

      async function postJson(url, payload, btn) {
        if (btn) btn.disabled = true;
        try {
          const res = await fetch(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
            credentials: 'same-origin',
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data.ok) {
            showErr(data.error || ('认证失败 (' + res.status + ')'));
            return;
          }
          window.location.replace(data.redirect || redirectTo || '/');
        } catch (e) {
          showErr('网络请求失败：' + (e && e.message ? e.message : String(e)));
        } finally {
          if (btn) btn.disabled = false;
        }
      }

      const nativeDeviceName =
        (window.__DSH_NATIVE_APP__ && typeof window.__DSH_NATIVE_APP__.deviceName === 'string'
          ? window.__DSH_NATIVE_APP__.deviceName.trim()
          : '');
      if (nativeDeviceName) {
        const lblPwd = document.getElementById('label-pwd');
        const lblPin = document.getElementById('label-pin');
        if (lblPwd && !lblPwd.value) lblPwd.value = nativeDeviceName;
        if (lblPin && !lblPin.value) lblPin.value = nativeDeviceName;
      }

      formPwd?.addEventListener('submit', (e) => {
        e.preventDefault();
        const fd = new FormData(formPwd);
        postJson('/__auth/login', {
          password: String(fd.get('password') || ''),
          totp: String(fd.get('totp') || ''),
          label: String(fd.get('label') || '').trim() || nativeDeviceName,
          redirect: redirectTo,
        }, formPwd.querySelector('button[type="submit"]'));
      });

      formPin?.addEventListener('submit', (e) => {
        e.preventDefault();
        const fd = new FormData(formPin);
        postJson('/__auth/pair', {
          pin: String(fd.get('pin') || ''),
          label: String(fd.get('label') || '').trim() || nativeDeviceName,
          redirect: redirectTo,
        }, formPin.querySelector('button[type="submit"]'));
      });
    })();
  </script>
</body>
</html>`;
}

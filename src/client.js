/* @wysl/dsh-remote-mirror — DSH Desktop Settings UI (no external runtime imports). */
window.__ModuleLoader__.load({
  id: '@wysl/dsh-remote-mirror',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback } = React;

    const NS = 'settings.remoteMirror';
    const API_BASE = '/plugins/dsh-remote-mirror/api';

    const DICT = {
      zh: {
        nav: '远程桌面镜像',
        summary: '单端口认证远程访问：在手机端（iOS 26/27 PWA & 原生壳）完整使用 PC 端 DSH 布局与全部功能',
      },
      en: {
        nav: 'Remote Mirror',
        summary: 'Single-port authenticated remote access: full PC DSH layout & features on mobile (iOS 26/27 PWA & native shell)',
      },
    };

    async function apiCall(path, opts) {
      const res = await fetch(`${API_BASE}${path}`, Object.assign({ credentials: 'same-origin' }, opts || {}));
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      return data;
    }

    function SettingsPage() {
      const [loading, setLoading] = useState(true);
      const [status, setStatus] = useState(null);
      const [cfg, setCfg] = useState(null);
      const [sessions, setSessions] = useState([]);
      const [msg, setMsg] = useState('');
      const [err, setErr] = useState('');

      const [password, setPassword] = useState('');
      const [pairData, setPairData] = useState(null);
      const [totpSetup, setTotpSetup] = useState(null);
      const [totpCode, setTotpCode] = useState('');

      const refresh = useCallback(async () => {
        setLoading(true);
        setErr('');
        try {
          const data = await apiCall('/status');
          setStatus(data.status);
          setCfg(data.config);
          setSessions(data.sessions || []);
        } catch (e) {
          setErr(e.message || String(e));
        } finally {
          setLoading(false);
        }
      }, []);

      useEffect(() => {
        refresh();
      }, [refresh]);

      const cardStyle = {
        border: '1px solid rgba(148,163,184,0.24)',
        borderRadius: 12,
        padding: 16,
        marginBottom: 14,
        background: 'rgba(15,23,42,0.03)',
      };
      const inputStyle = {
        width: '100%',
        padding: '8px 10px',
        borderRadius: 8,
        border: '1px solid rgba(148,163,184,0.35)',
        marginTop: 4,
        marginBottom: 10,
        boxSizing: 'border-box',
      };
      const btnStyle = {
        padding: '7px 14px',
        borderRadius: 8,
        border: '1px solid rgba(56,189,248,0.5)',
        background: '#0284c7',
        color: '#fff',
        cursor: 'pointer',
        fontWeight: 600,
        marginRight: 8,
      };
      const ghostBtnStyle = Object.assign({}, btnStyle, {
        background: 'transparent',
        color: 'inherit',
        border: '1px solid rgba(148,163,184,0.45)',
      });

      const handleSetPassword = async () => {
        setErr('');
        setMsg('');
        try {
          await apiCall('/auth/password', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ password }),
          });
          setPassword('');
          setMsg('管理员密码已保存，远程访问认证已激活。');
          await refresh();
        } catch (e) {
          setErr(e.message || String(e));
        }
      };

      const handleGeneratePair = async () => {
        setErr('');
        setMsg('');
        try {
          const data = await apiCall('/auth/pair', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ label: 'iPhone' }),
          });
          setPairData(data);
        } catch (e) {
          setErr(e.message || String(e));
        }
      };

      const handleSaveConfig = async () => {
        if (!cfg) return;
        setErr('');
        setMsg('');
        try {
          await apiCall('/config', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(cfg),
          });
          setMsg('网关配置已生效并重启监听。');
          await refresh();
        } catch (e) {
          setErr(e.message || String(e));
        }
      };

      const handleSetupTotp = async () => {
        setErr('');
        try {
          const data = await apiCall('/auth/totp/setup', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ label: 'DSH-PC' }),
          });
          setTotpSetup(data);
        } catch (e) {
          setErr(e.message || String(e));
        }
      };

      const handleEnableTotp = async () => {
        setErr('');
        try {
          await apiCall('/auth/totp/enable', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ code: totpCode }),
          });
          setTotpSetup(null);
          setTotpCode('');
          setMsg('TOTP 双因素认证已启用。');
          await refresh();
        } catch (e) {
          setErr(e.message || String(e));
        }
      };

      const handleDisableTotp = async () => {
        setErr('');
        try {
          await apiCall('/auth/totp/disable', { method: 'POST' });
          setMsg('TOTP 已关闭。');
          await refresh();
        } catch (e) {
          setErr(e.message || String(e));
        }
      };

      const handleRevoke = async (id) => {
        try {
          await apiCall('/sessions/revoke', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id }),
          });
          await refresh();
        } catch (e) {
          setErr(e.message || String(e));
        }
      };

      if (loading && !status) {
        return h('div', { style: { padding: 16 } }, '正在读取远程网关状态…');
      }

      return h(
        'div',
        { style: { padding: '8px 4px', maxWidth: 780 } },
        err ? h('div', { style: { color: '#ef4444', marginBottom: 12, fontWeight: 600 } }, '错误：', err) : null,
        msg ? h('div', { style: { color: '#10b981', marginBottom: 12, fontWeight: 600 } }, msg) : null,

        // Status Card
        h(
          'div',
          { style: cardStyle },
          h('h3', { style: { marginTop: 0 } }, '单端口网关状态'),
          status
            ? h(
                'div',
                { style: { fontSize: 13.5, lineHeight: 1.7 } },
                h('div', null, `监听状态：${status.running ? '运行中' : '未启动'} (${status.protocol.toUpperCase()} :${status.port})`),
                status.lastError
                  ? h('div', { style: { color: '#ef4444', fontWeight: 600 } }, `启动错误：${status.lastError}`)
                  : null,
                h('div', null, `认证初始化：${status.configured ? '已配置' : '未配置（外部访问已锁定）'}`),
                h('div', null, `DSH 上游连接：${status.upstreamReady ? status.upstreamOrigin : '等待就绪'}`),
                h('div', null, `访问地址：${(status.publicUrls || []).join('  |  ') || '暂无'}`),
                h('button', { type: 'button', style: Object.assign({}, ghostBtnStyle, { marginTop: 8 }), onClick: refresh }, '刷新状态')
              )
            : null
        ),

        // Auth Card
        h(
          'div',
          { style: cardStyle },
          h('h3', { style: { marginTop: 0 } }, '认证与扫码配对'),
          h('label', null, '设置 / 修改管理员密码（至少 8 位）'),
          h('input', {
            type: 'password',
            value: password,
            placeholder: '输入管理员密码',
            style: inputStyle,
            onChange: (e) => setPassword(e.target.value),
          }),
          h(
            'div',
            null,
            h('button', { type: 'button', style: btnStyle, onClick: handleSetPassword }, '保存密码'),
            h('button', { type: 'button', style: ghostBtnStyle, onClick: handleGeneratePair }, '生成 5 分钟配对二维码 / PIN'),
            status && status.totpEnabled
              ? h('button', { type: 'button', style: ghostBtnStyle, onClick: handleDisableTotp }, '关闭 TOTP')
              : h('button', { type: 'button', style: ghostBtnStyle, onClick: handleSetupTotp }, '配置 TOTP 二次验证')
          ),
          pairData
            ? h(
                'div',
                { style: { marginTop: 14, display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' } },
                h('img', { src: pairData.qrDataUrl, alt: 'Pair QR', style: { width: 170, height: 170, borderRadius: 10 } }),
                h(
                  'div',
                  { style: { fontSize: 13.5, lineHeight: 1.7 } },
                  h('div', { style: { fontSize: 22, fontWeight: 700, letterSpacing: 4 } }, `PIN: ${pairData.pin}`),
                  h('div', null, '使用 iPhone 相机扫码，或在登录页输入 6 位配对码。'),
                  h('div', { style: { wordBreak: 'break-all', opacity: 0.75, fontSize: 12 } }, pairData.pairUrl)
                )
              )
            : null,
          totpSetup
            ? h(
                'div',
                { style: { marginTop: 14 } },
                h('img', { src: totpSetup.qrDataUrl, alt: 'TOTP QR', style: { width: 160, height: 160 } }),
                h('div', { style: { fontSize: 12.5, margin: '6px 0' } }, `密钥：${totpSetup.secret}`),
                h('input', {
                  type: 'text',
                  value: totpCode,
                  placeholder: '输入 6 位动态验证码以启用',
                  style: inputStyle,
                  onChange: (e) => setTotpCode(e.target.value),
                }),
                h('button', { type: 'button', style: btnStyle, onClick: handleEnableTotp }, '验证并启用 TOTP')
              )
            : null
        ),

        // Network & TLS Card
        cfg
          ? h(
              'div',
              { style: cardStyle },
              h('h3', { style: { marginTop: 0 } }, '单端口、域名 HTTPS 与 IP 配置'),
              h('label', null, '统一监听端口'),
              h('input', {
                type: 'number',
                value: cfg.port,
                style: inputStyle,
                onChange: (e) => setCfg(Object.assign({}, cfg, { port: Number(e.target.value) || 8787 })),
              }),
              h('label', null, 'TLS 模式（self-signed = 自动生成支持域名+IP的本地HTTPS证书；custom = 自定义域名证书；http = 仅外部反代后使用）'),
              h(
                'select',
                {
                  value: cfg.tlsMode,
                  style: inputStyle,
                  onChange: (e) => setCfg(Object.assign({}, cfg, { tlsMode: e.target.value })),
                },
                h('option', { value: 'self-signed' }, 'self-signed (内置域名+IP HTTPS)'),
                h('option', { value: 'custom' }, 'custom (自有域名证书)'),
                h('option', { value: 'http' }, 'http (前置 Nginx/Caddy/Tunnel 反代)')
              ),
              h('label', null, '公网访问基地址（如 https://dsh.example.com:8787，用于生成扫码链接）'),
              h('input', {
                type: 'text',
                value: cfg.publicUrl || '',
                placeholder: 'https://dsh.example.com:8787',
                style: inputStyle,
                onChange: (e) => setCfg(Object.assign({}, cfg, { publicUrl: e.target.value })),
              }),
              h('label', null, '允许访问的域名（逗号分隔，可同时配合 IP）'),
              h('input', {
                type: 'text',
                value: (cfg.allowedDomains || []).join(', '),
                placeholder: 'dsh.example.com',
                style: inputStyle,
                onChange: (e) =>
                  setCfg(Object.assign({}, cfg, { allowedDomains: e.target.value.split(/[,\s]+/).filter(Boolean) })),
              }),
              h('label', null, '允许访问的额外 IP（逗号分隔，局域网 IP 已自动包含）'),
              h('input', {
                type: 'text',
                value: (cfg.allowedIps || []).join(', '),
                placeholder: '1.2.3.4, 192.168.10.20',
                style: inputStyle,
                onChange: (e) =>
                  setCfg(Object.assign({}, cfg, { allowedIps: e.target.value.split(/[,\s]+/).filter(Boolean) })),
              }),
              cfg.tlsMode === 'custom'
                ? h(
                    'div',
                    null,
                    h('label', null, '证书文件路径 (PEM)'),
                    h('input', {
                      type: 'text',
                      value: cfg.tlsCertPath || '',
                      style: inputStyle,
                      onChange: (e) => setCfg(Object.assign({}, cfg, { tlsCertPath: e.target.value })),
                    }),
                    h('label', null, '私钥文件路径 (PEM)'),
                    h('input', {
                      type: 'text',
                      value: cfg.tlsKeyPath || '',
                      style: inputStyle,
                      onChange: (e) => setCfg(Object.assign({}, cfg, { tlsKeyPath: e.target.value })),
                    })
                  )
                : null,
              h('label', null, '手机端默认 PC 逻辑视口宽度 (px)'),
              h('input', {
                type: 'number',
                value: cfg.desktopViewportWidth || 1366,
                style: inputStyle,
                onChange: (e) =>
                  setCfg(Object.assign({}, cfg, { desktopViewportWidth: Number(e.target.value) || 1366 })),
              }),
              h('button', { type: 'button', style: btnStyle, onClick: handleSaveConfig }, '保存并重启单端口网关')
            )
          : null,

        // Active Sessions Card
        h(
          'div',
          { style: cardStyle },
          h('h3', { style: { marginTop: 0 } }, `已授权设备 (${sessions.length})`),
          sessions.length === 0
            ? h('div', { style: { fontSize: 13, opacity: 0.7 } }, '暂无已登录的手机设备。')
            : sessions.map((s) =>
                h(
                  'div',
                  {
                    key: s.id,
                    style: {
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      padding: '8px 0',
                      borderBottom: '1px solid rgba(148,163,184,0.16)',
                    },
                  },
                  h(
                    'div',
                    { style: { fontSize: 13 } },
                    h('strong', null, s.label),
                    h('div', { style: { opacity: 0.7, fontSize: 12 } }, `IP: ${s.ip} · 最近活跃: ${new Date(s.lastSeenAt).toLocaleString()}`)
                  ),
                  h('button', { type: 'button', style: ghostBtnStyle, onClick: () => handleRevoke(s.id) }, '踢下线')
                )
              )
        )
      );
    }

    return {
      name: '@wysl/dsh-remote-mirror',
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, DICT), 'dsh-remote-mirror: locale');
        const t = ctx.locale.bind(NS);

        ctx.slots.inject('plugins.bundle.config', () => {
          return ctx.slots.register(
            {
              name: 'plugins.bundle.config',
              key: '@wysl/dsh-remote-mirror',
              locale: NS,
            },
            (props) => (props.view === 'summary' ? t('summary') : h(SettingsPage))
          );
        });
      },
    };
  },
});

/* @wysl/dsh-remote-mirror — DSH Desktop Settings UI (native --dsw-alias-* tokens, 4-tab layout). */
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

    const TABS = [
      { id: 'connect', label: '连接与设备' },
      { id: 'security', label: '安全认证' },
      { id: 'network', label: '网络与端口' },
      { id: 'notify', label: '手机推送' },
    ];

    async function apiCall(path, opts) {
      const res = await fetch(`${API_BASE}${path}`, Object.assign({ credentials: 'same-origin' }, opts || {}));
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      return data;
    }

    function Pill(props) {
      const tone = props.tone || 'neutral';
      const solid = props.solid === true;
      const palette = solid
        ? {
            success: { color: '#ffffff', bg: '#16a34a', border: '#15803d' },
            danger: { color: '#ffffff', bg: '#dc2626', border: '#b91c1c' },
            warn: { color: '#ffffff', bg: '#d97706', border: '#b45309' },
            brand: { color: '#ffffff', bg: '#2563eb', border: '#1d4ed8' },
            neutral: { color: '#ffffff', bg: '#475569', border: '#334155' },
          }[tone]
        : {
            success: {
              color: 'var(--dsw-alias-state-success-primary, #22c55e)',
              bg: 'rgba(34, 197, 94, 0.16)',
              border: 'rgba(34, 197, 94, 0.5)',
            },
            danger: {
              color: 'var(--dsw-alias-state-error-primary, #f87171)',
              bg: 'rgba(239, 68, 68, 0.16)',
              border: 'rgba(239, 68, 68, 0.5)',
            },
            warn: {
              color: 'var(--dsw-alias-state-warn-primary, #f59e0b)',
              bg: 'rgba(245, 158, 11, 0.18)',
              border: 'rgba(245, 158, 11, 0.52)',
            },
            brand: {
              color: 'var(--dsw-alias-label-primary, inherit)',
              bg: 'rgba(59, 130, 246, 0.16)',
              border: 'var(--dsw-alias-brand-primary, #3b82f6)',
            },
            neutral: {
              color: 'var(--dsw-alias-label-primary, inherit)',
              bg: 'rgba(148, 163, 184, 0.18)',
              border: 'rgba(148, 163, 184, 0.45)',
            },
          }[tone];

      return h(
        'span',
        {
          onClick: props.onClick,
          title: props.title,
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            fontSize: 12.5,
            fontWeight: 600,
            lineHeight: '18px',
            padding: '3px 10px',
            borderRadius: 999,
            color: palette.color,
            background: palette.bg,
            border: `1.5px solid ${palette.border}`,
            cursor: props.onClick ? 'pointer' : 'default',
            userSelect: props.onClick ? 'none' : 'text',
            transition: 'all 120ms ease',
          },
        },
        props.children
      );
    }

    function ToggleSwitch(props) {
      const checked = Boolean(props.checked);
      return h(
        'div',
        { style: { display: 'inline-flex', alignItems: 'center', gap: 8 } },
        h(
          'span',
          {
            style: {
              fontSize: 12.5,
              fontWeight: 700,
              color: checked
                ? 'var(--dsw-alias-state-success-primary, #22c55e)'
                : 'var(--dsw-alias-label-secondary, #94a3b8)',
            },
          },
          checked ? '已开启' : '已关闭'
        ),
        h(
          'button',
          {
            type: 'button',
            role: 'switch',
            'aria-checked': checked,
            onClick: () => props.onChange && props.onChange(!checked),
            style: {
              position: 'relative',
              width: 44,
              height: 24,
              borderRadius: 999,
              border: checked ? '1.5px solid #15803d' : '1.5px solid rgba(100,116,139,0.55)',
              padding: 0,
              cursor: 'pointer',
              flexShrink: 0,
              transition: 'background 160ms ease',
              background: checked ? '#16a34a' : '#94a3b8',
            },
          },
          h('span', {
            style: {
              position: 'absolute',
              top: 2,
              left: checked ? 21 : 2,
              width: 17,
              height: 17,
              borderRadius: '50%',
              background: '#fff',
              boxShadow: '0 1px 3px rgba(0,0,0,0.32)',
              transition: 'left 160ms ease',
            },
          })
        )
      );
    }

    function Field(props) {
      return h(
        'div',
        { style: Object.assign({ marginBottom: 14 }, props.style || {}) },
        props.label
          ? h(
              'div',
              {
                style: {
                  fontSize: 13,
                  fontWeight: 600,
                  color: 'var(--dsw-alias-label-primary, inherit)',
                  marginBottom: 5,
                },
              },
              props.label
            )
          : null,
        props.children,
        props.hint
          ? h(
              'div',
              {
                style: {
                  fontSize: 12,
                  color: 'var(--dsw-alias-label-secondary, #64748b)',
                  marginTop: 4,
                  lineHeight: 1.45,
                },
              },
              props.hint
            )
          : null
      );
    }

    function SettingsPage() {
      const [activeTab, setActiveTab] = useState('connect');
      const [loading, setLoading] = useState(true);
      const [status, setStatus] = useState(null);
      const [cfg, setCfg] = useState(null);
      const [notifyCfg, setNotifyCfg] = useState(null);
      const [notifyStatus, setNotifyStatus] = useState(null);
      const [notifySecretInput, setNotifySecretInput] = useState('');
      const [sessions, setSessions] = useState([]);
      const [toast, setToast] = useState(null); // { type: 'ok' | 'err', text: string }

      const [password, setPassword] = useState('');
      const [pairData, setPairData] = useState(null);
      const [totpSetup, setTotpSetup] = useState(null);
      const [totpCode, setTotpCode] = useState('');
      const [busyAction, setBusyAction] = useState('');

      const showOk = (text) => setToast({ type: 'ok', text });
      const showErr = (text) => setToast({ type: 'err', text });

      const refresh = useCallback(async () => {
        setLoading(true);
        try {
          const data = await apiCall('/status');
          setStatus(data.status);
          setCfg(data.config);
          setNotifyCfg(data.notify || null);
          setNotifyStatus(data.notifyStatus || null);
          setSessions(data.sessions || []);
        } catch (e) {
          showErr(e.message || String(e));
        } finally {
          setLoading(false);
        }
      }, []);

      useEffect(() => {
        refresh();
      }, [refresh]);

      const copyText = async (text, label) => {
        try {
          await navigator.clipboard.writeText(text);
          showOk(`已复制${label || '内容'}`);
        } catch {
          showErr('复制失败，请手动选中复制');
        }
      };

      // High-contrast, crisp DSH-native styles
      const surfaceStyle = {
        background: 'var(--dsw-alias-bg-layer-1, rgba(148,163,184,0.08))',
        border: '1.5px solid var(--dsw-alias-border-l2, rgba(100,116,139,0.36))',
        borderRadius: 12,
        padding: 16,
        marginBottom: 14,
        boxShadow: '0 2px 8px rgba(15, 23, 42, 0.05)',
      };
      const sectionTitleStyle = {
        fontSize: 15,
        fontWeight: 700,
        margin: '0 0 4px 0',
        color: 'var(--dsw-alias-label-primary, inherit)',
      };
      const sectionDescStyle = {
        fontSize: 13,
        color: 'var(--dsw-alias-label-secondary, #475569)',
        margin: '0 0 14px 0',
        lineHeight: 1.5,
      };
      const inputStyle = {
        width: '100%',
        height: 38,
        padding: '0 12px',
        fontSize: 13.5,
        borderRadius: 'var(--dsw-radius-sm, 8px)',
        border: '1.5px solid var(--dsw-alias-border-l2, rgba(100,116,139,0.5))',
        background: 'var(--dsw-alias-bg-base, rgba(255,255,255,0.9))',
        color: 'var(--dsw-alias-label-primary, inherit)',
        boxSizing: 'border-box',
        outline: 'none',
      };
      const primaryBtn = {
        height: 36,
        padding: '0 16px',
        fontSize: 13.5,
        fontWeight: 700,
        borderRadius: 'var(--dsw-radius-sm, 8px)',
        border: '1.5px solid #1d4ed8',
        background: '#2563eb',
        color: '#ffffff',
        cursor: 'pointer',
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        boxShadow: '0 2px 6px rgba(37, 99, 235, 0.28)',
      };
      const secondaryBtn = {
        height: 36,
        padding: '0 14px',
        fontSize: 13,
        fontWeight: 600,
        borderRadius: 'var(--dsw-radius-sm, 8px)',
        border: '1.5px solid var(--dsw-alias-brand-primary, #3b82f6)',
        background: 'rgba(59, 130, 246, 0.16)',
        color: 'var(--dsw-alias-label-primary, inherit)',
        cursor: 'pointer',
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
      };
      const dangerBtn = {
        height: 36,
        padding: '0 14px',
        fontSize: 13,
        fontWeight: 600,
        borderRadius: 'var(--dsw-radius-sm, 8px)',
        border: '1.5px solid rgba(239, 68, 68, 0.58)',
        background: 'rgba(239, 68, 68, 0.16)',
        color: 'var(--dsw-alias-state-error-primary, #f87171)',
        cursor: 'pointer',
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
      };
      const grid2Style = {
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
        gap: 12,
      };

      // Handlers
      const runAction = async (name, fn) => {
        setBusyAction(name);
        setToast(null);
        try {
          await fn();
        } catch (e) {
          showErr(e.message || String(e));
        } finally {
          setBusyAction('');
        }
      };

      const handleSetPassword = () =>
        runAction('pwd', async () => {
          await apiCall('/auth/password', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ password }),
          });
          setPassword('');
          showOk('管理员密码已保存，旧会话已自动失效。');
          await refresh();
        });

      const handleGeneratePair = () =>
        runAction('pair', async () => {
          const data = await apiCall('/auth/pair', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ label: 'iPhone' }),
          });
          setPairData(data);
        });

      const handleSetupTotp = () =>
        runAction('totp-setup', async () => {
          const data = await apiCall('/auth/totp/setup', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ label: 'DSH-PC' }),
          });
          setTotpSetup(data);
        });

      const handleEnableTotp = () =>
        runAction('totp-enable', async () => {
          await apiCall('/auth/totp/enable', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ code: totpCode }),
          });
          setTotpSetup(null);
          setTotpCode('');
          showOk('TOTP 双因素认证已启用。');
          await refresh();
        });

      const handleDisableTotp = () =>
        runAction('totp-disable', async () => {
          await apiCall('/auth/totp/disable', { method: 'POST' });
          showOk('TOTP 已关闭。');
          await refresh();
        });

      const handleSaveConfig = () =>
        runAction('config', async () => {
          if (!cfg) return;
          await apiCall('/config', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(cfg),
          });
          showOk('网络配置已保存并重启单端口监听。');
          await refresh();
        });

      const handleSaveNotify = (clearSecret) =>
        runAction('notify-save', async () => {
          if (!notifyCfg) return;
          const payload = Object.assign({}, notifyCfg, {
            secret: notifySecretInput.trim() || undefined,
            clearSecret: clearSecret === true,
          });
          const data = await apiCall('/notify/config', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          });
          setNotifyCfg(data.notify);
          setNotifyStatus(data.notifyStatus);
          setNotifySecretInput('');
          showOk(clearSecret ? '推送密钥已清除。' : '手机任务推送设置已保存。');
        });

      const handleTestNotify = () =>
        runAction('notify-test', async () => {
          if (!notifyCfg) return;
          const payload = Object.assign({}, notifyCfg, {
            secret: notifySecretInput.trim() || undefined,
          });
          const data = await apiCall('/notify/test', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          });
          setNotifyStatus(data.notifyStatus);
          showOk('测试推送已发出，请查看手机通知。');
        });

      const handleRevoke = (id) =>
        runAction(`revoke-${id}`, async () => {
          await apiCall('/sessions/revoke', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id }),
          });
          showOk('已将该设备踢下线。');
          await refresh();
        });

      const handleRevokeAll = () =>
        runAction('revoke-all', async () => {
          await apiCall('/sessions/revoke-all', { method: 'POST' });
          showOk('已吊销全部已授权设备会话。');
          await refresh();
        });

      if (loading && !status) {
        return h(
          'div',
          { style: { padding: '20px 8px', fontSize: 13, color: 'var(--dsw-alias-label-secondary, #64748b)' } },
          '正在读取远程网关状态…'
        );
      }

      const urls = (status && status.publicUrls) || [];

      // Tab 1: Connect & Devices
      const renderConnectTab = () =>
        h(
          'div',
          null,
          h(
            'div',
            { style: surfaceStyle },
            h(
              'div',
              { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' } },
              h(
                'div',
                null,
                h('h4', { style: sectionTitleStyle }, '扫码一键配对'),
                h(
                  'p',
                  { style: Object.assign({}, sectionDescStyle, { marginBottom: 0 }) },
                  status && !status.configured
                    ? '请先切到「安全认证」设置管理员密码，再生成 5 分钟配对二维码。'
                    : '自动打包本机全部局域网 / VPN / 域名地址（最多 3 个），iOS 端扫一次即可配完所有线路。'
                )
              ),
              h(
                'div',
                { style: { display: 'flex', gap: 8 } },
                status && !status.configured
                  ? h('button', { type: 'button', style: primaryBtn, onClick: () => setActiveTab('security') }, '去设置密码')
                  : h(
                      'button',
                      {
                        type: 'button',
                        style: primaryBtn,
                        disabled: busyAction === 'pair',
                        onClick: handleGeneratePair,
                      },
                      pairData ? '刷新配对二维码' : '生成 5 分钟配对码'
                    )
              )
            ),
            pairData
              ? h(
                  'div',
                  {
                    style: {
                      marginTop: 16,
                      paddingTop: 16,
                      borderTop: '1px solid var(--dsw-alias-border-l1, rgba(148,163,184,0.2))',
                      display: 'flex',
                      gap: 18,
                      alignItems: 'center',
                      flexWrap: 'wrap',
                    },
                  },
                  h('img', {
                    src: pairData.qrDataUrl,
                    alt: 'Pair QR',
                    style: {
                      width: 164,
                      height: 164,
                      borderRadius: 10,
                      background: '#fff',
                      padding: 6,
                      border: '1px solid var(--dsw-alias-border-l1, rgba(148,163,184,0.25))',
                    },
                  }),
                  h(
                    'div',
                    { style: { flex: 1, minWidth: 220 } },
                    h(
                      'div',
                      { style: { display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 } },
                      h(
                        'span',
                        { style: { fontSize: 24, fontWeight: 700, letterSpacing: 4, fontFamily: 'monospace' } },
                        pairData.pin
                      ),
                      h(Pill, { tone: 'warn' }, '5 分钟有效')
                    ),
                    Array.isArray(pairData.bundledUrls) && pairData.bundledUrls.length > 0
                      ? h(
                          'div',
                          { style: { marginBottom: 10 } },
                          h(
                            'div',
                            { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary, #64748b)', marginBottom: 5 } },
                            `已打包 ${pairData.bundledUrls.length} 条线路：`
                          ),
                          h(
                            'div',
                            { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                            pairData.bundledUrls.map((u) =>
                              h(Pill, { key: u, tone: 'brand', onClick: () => copyText(u, '地址'), title: '点击复制' }, u)
                            )
                          )
                        )
                      : null,
                    h(
                      'div',
                      { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                      h(
                        'button',
                        { type: 'button', style: secondaryBtn, onClick: () => copyText(pairData.pairUrl, '配对链接') },
                        '复制配对链接'
                      ),
                      h(
                        'button',
                        { type: 'button', style: secondaryBtn, onClick: () => copyText(pairData.pin, '6 位配对码') },
                        '复制 PIN'
                      )
                    )
                  )
                )
              : null
          ),

          // Active Devices Card
          h(
            'div',
            { style: surfaceStyle },
            h(
              'div',
              { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 } },
              h('h4', { style: sectionTitleStyle }, `已授权设备 (${sessions.length})`),
              sessions.length > 1
                ? h(
                    'button',
                    { type: 'button', style: Object.assign({}, dangerBtn, { height: 28, fontSize: 12 }), onClick: handleRevokeAll },
                    '全部踢下线'
                  )
                : null
            ),
            sessions.length === 0
              ? h(
                  'div',
                  {
                    style: {
                      padding: '14px 0 4px',
                      fontSize: 13,
                      color: 'var(--dsw-alias-label-secondary, #64748b)',
                    },
                  },
                  '暂无已登录的手机设备。扫码或使用密码登录后会显示在这里。'
                )
              : sessions.map((s, idx) =>
                  h(
                    'div',
                    {
                      key: s.id,
                      style: {
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 12,
                        padding: '10px 0',
                        borderTop: idx === 0 ? 'none' : '1px solid var(--dsw-alias-border-l1, rgba(148,163,184,0.16))',
                      },
                    },
                    h(
                      'div',
                      { style: { minWidth: 0 } },
                      h('div', { style: { fontSize: 13.5, fontWeight: 600 } }, s.label),
                      h(
                        'div',
                        { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary, #64748b)', marginTop: 2 } },
                        `IP ${s.ip} · 最近活跃 ${new Date(s.lastSeenAt).toLocaleString()}`
                      )
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        style: Object.assign({}, dangerBtn, { height: 30, fontSize: 12 }),
                        onClick: () => handleRevoke(s.id),
                      },
                      '踢下线'
                    )
                  )
                )
          )
        );

      // Tab 2: Security & Auth
      const renderSecurityTab = () =>
        h(
          'div',
          null,
          h(
            'div',
            { style: surfaceStyle },
            h(
              'div',
              { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 } },
              h('h4', { style: sectionTitleStyle }, '管理员密码'),
              h(Pill, { tone: status && status.configured ? 'success' : 'warn' }, status && status.configured ? '已配置' : '未配置')
            ),
            h('p', { style: sectionDescStyle }, '用于解锁远程端口与密码登录；修改密码后所有已登录设备将自动下线。'),
            h(
              'div',
              { style: { display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' } },
              h('input', {
                type: 'password',
                value: password,
                placeholder: '输入新的管理员密码（至少 8 位）',
                style: Object.assign({}, inputStyle, { flex: 1, minWidth: 220 }),
                onChange: (e) => setPassword(e.target.value),
              }),
              h(
                'button',
                {
                  type: 'button',
                  style: primaryBtn,
                  disabled: busyAction === 'pwd' || password.length < 8,
                  onClick: handleSetPassword,
                },
                '保存密码'
              )
            )
          ),

          h(
            'div',
            { style: surfaceStyle },
            h(
              'div',
              { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 } },
              h('h4', { style: sectionTitleStyle }, 'TOTP 二次验证 (2FA)'),
              h(Pill, { tone: status && status.totpEnabled ? 'success' : 'neutral' }, status && status.totpEnabled ? '已启用' : '未开启')
            ),
            h(
              'p',
              { style: sectionDescStyle },
              '开启后密码登录需同时输入 6 位 RFC 6238 动态口令（支持 Apple 密码 / Google Authenticator），单次防重放。'
            ),
            status && status.totpEnabled
              ? h('button', { type: 'button', style: dangerBtn, onClick: handleDisableTotp }, '关闭 TOTP 二次验证')
              : h(
                  'button',
                  { type: 'button', style: secondaryBtn, onClick: handleSetupTotp },
                  totpSetup ? '重新生成密钥' : '配置 TOTP 二次验证'
                ),
            totpSetup
              ? h(
                  'div',
                  {
                    style: {
                      marginTop: 14,
                      paddingTop: 14,
                      borderTop: '1px solid var(--dsw-alias-border-l1, rgba(148,163,184,0.2))',
                      display: 'flex',
                      gap: 16,
                      alignItems: 'center',
                      flexWrap: 'wrap',
                    },
                  },
                  h('img', {
                    src: totpSetup.qrDataUrl,
                    alt: 'TOTP QR',
                    style: {
                      width: 148,
                      height: 148,
                      borderRadius: 10,
                      background: '#fff',
                      padding: 6,
                      border: '1px solid var(--dsw-alias-border-l1, rgba(148,163,184,0.25))',
                    },
                  }),
                  h(
                    'div',
                    { style: { flex: 1, minWidth: 220 } },
                    h(
                      'div',
                      { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary, #64748b)', marginBottom: 4 } },
                      '请用手机验证器扫码（非 DSH Remote App），或手动输入密钥：'
                    ),
                    h(
                      'div',
                      {
                        onClick: () => copyText(totpSetup.secret, 'TOTP 密钥'),
                        title: '点击复制密钥',
                        style: {
                          fontFamily: 'monospace',
                          fontSize: 12.5,
                          padding: '6px 10px',
                          borderRadius: 8,
                          background: 'var(--dsw-alias-bg-layer-2, rgba(148,163,184,0.12))',
                          marginBottom: 10,
                          wordBreak: 'break-all',
                          cursor: 'pointer',
                        },
                      },
                      totpSetup.secret
                    ),
                    h(
                      'div',
                      { style: { display: 'flex', gap: 8 } },
                      h('input', {
                        type: 'text',
                        value: totpCode,
                        placeholder: '输入 6 位动态码',
                        maxLength: 6,
                        style: Object.assign({}, inputStyle, { flex: 1 }),
                        onChange: (e) => setTotpCode(e.target.value),
                      }),
                      h('button', { type: 'button', style: primaryBtn, onClick: handleEnableTotp }, '验证并启用')
                    )
                  )
                )
              : null
          )
        );

      // Tab 3: Network & Port
      const renderNetworkTab = () =>
        cfg
          ? h(
              'div',
              { style: surfaceStyle },
              h('h4', { style: sectionTitleStyle }, '单端口、HTTPS 与域名白名单'),
              h('p', { style: sectionDescStyle }, '所有 HTTP、SSE 与 WebSocket 共用同一个端口；修改后自动重启监听。'),
              h(
                'div',
                { style: grid2Style },
                h(
                  Field,
                  { label: '监听端口', hint: '默认 8787，需在防火墙放行此端口。' },
                  h('input', {
                    type: 'number',
                    value: cfg.port,
                    style: inputStyle,
                    onChange: (e) => setCfg(Object.assign({}, cfg, { port: Number(e.target.value) || 8787 })),
                  })
                ),
                h(
                  Field,
                  { label: 'TLS 模式', hint: '内网/VPN 直连选 self-signed，自有证书选 custom。' },
                  h(
                    'select',
                    {
                      value: cfg.tlsMode,
                      style: inputStyle,
                      onChange: (e) => setCfg(Object.assign({}, cfg, { tlsMode: e.target.value })),
                    },
                    h('option', { value: 'self-signed' }, 'self-signed（内置域名 + IP 证书）'),
                    h('option', { value: 'custom' }, 'custom（自有域名 PEM 证书）'),
                    h('option', { value: 'http' }, 'http（前置 Nginx / Caddy 反代）')
                  )
                )
              ),
              cfg.tlsMode === 'custom'
                ? h(
                    'div',
                    { style: grid2Style },
                    h(
                      Field,
                      { label: '证书文件路径 (PEM)' },
                      h('input', {
                        type: 'text',
                        value: cfg.tlsCertPath || '',
                        placeholder: '/path/to/fullchain.pem',
                        style: inputStyle,
                        onChange: (e) => setCfg(Object.assign({}, cfg, { tlsCertPath: e.target.value })),
                      })
                    ),
                    h(
                      Field,
                      { label: '私钥文件路径 (PEM)' },
                      h('input', {
                        type: 'text',
                        value: cfg.tlsKeyPath || '',
                        placeholder: '/path/to/privkey.pem',
                        style: inputStyle,
                        onChange: (e) => setCfg(Object.assign({}, cfg, { tlsKeyPath: e.target.value })),
                      })
                    )
                  )
                : null,
              h(
                Field,
                { label: '公网访问基地址（可选）', hint: '如 https://dsh.example.com:8787，将作为首选地址打包进配对二维码。' },
                h('input', {
                  type: 'text',
                  value: cfg.publicUrl || '',
                  placeholder: 'https://dsh.example.com:8787',
                  style: inputStyle,
                  onChange: (e) => setCfg(Object.assign({}, cfg, { publicUrl: e.target.value })),
                })
              ),
              h(
                'div',
                { style: grid2Style },
                h(
                  Field,
                  { label: '允许访问的域名（逗号分隔）' },
                  h('input', {
                    type: 'text',
                    value: (cfg.allowedDomains || []).join(', '),
                    placeholder: 'dsh.example.com',
                    style: inputStyle,
                    onChange: (e) =>
                      setCfg(Object.assign({}, cfg, { allowedDomains: e.target.value.split(/[,\s]+/).filter(Boolean) })),
                  })
                ),
                h(
                  Field,
                  { label: '额外允许的 IP（局域网 IP 已自动包含）' },
                  h('input', {
                    type: 'text',
                    value: (cfg.allowedIps || []).join(', '),
                    placeholder: '1.2.3.4, 192.168.10.20',
                    style: inputStyle,
                    onChange: (e) =>
                      setCfg(Object.assign({}, cfg, { allowedIps: e.target.value.split(/[,\s]+/).filter(Boolean) })),
                  })
                )
              ),
              h(
                'div',
                { style: grid2Style },
                h(
                  Field,
                  { label: '默认 PC 逻辑视口宽度 (px)', hint: '移动端「完整 PC」模式默认宽度（默认 1366）。' },
                  h('input', {
                    type: 'number',
                    value: cfg.desktopViewportWidth || 1366,
                    style: inputStyle,
                    onChange: (e) =>
                      setCfg(Object.assign({}, cfg, { desktopViewportWidth: Number(e.target.value) || 1366 })),
                  })
                ),
                h(
                  Field,
                  { label: '会话免登有效期（天）', hint: '设备认证一次后的 Cookie 保持时长（1 ~ 365 天）。' },
                  h('input', {
                    type: 'number',
                    min: 1,
                    max: 365,
                    value: cfg.sessionTtlDays || 30,
                    style: inputStyle,
                    onChange: (e) =>
                      setCfg(Object.assign({}, cfg, { sessionTtlDays: Math.min(365, Math.max(1, Number(e.target.value) || 30)) })),
                  })
                )
              ),
              h(
                'button',
                {
                  type: 'button',
                  style: primaryBtn,
                  disabled: busyAction === 'config',
                  onClick: handleSaveConfig,
                },
                '保存并重启网关'
              )
            )
          : null;

      // Tab 4: Mobile Task Push Notifications
      const renderNotifyTab = () =>
        notifyCfg
          ? h(
              'div',
              { style: surfaceStyle },
              h(
                'div',
                { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 } },
                h(
                  'div',
                  null,
                  h('h4', { style: sectionTitleStyle }, '长任务完成 & 等待授权推送'),
                  h(
                    'p',
                    { style: Object.assign({}, sectionDescStyle, { marginBottom: 0 }) },
                    '后台 Agent 执行完长任务或停在人工授权确认时，自动向手机发送推送提醒。'
                  )
                ),
                h(ToggleSwitch, {
                  checked: notifyCfg.enabled,
                  onChange: (val) => setNotifyCfg(Object.assign({}, notifyCfg, { enabled: val })),
                })
              ),
              h(
                'div',
                { style: grid2Style },
                h(
                  Field,
                  { label: '推送渠道' },
                  h(
                    'select',
                    {
                      value: notifyCfg.provider || 'bark',
                      style: inputStyle,
                      onChange: (e) => setNotifyCfg(Object.assign({}, notifyCfg, { provider: e.target.value })),
                    },
                    h('option', { value: 'bark' }, 'Bark（iOS 原生推送推荐）'),
                    h('option', { value: 'feishu' }, '飞书自定义机器人'),
                    h('option', { value: 'wecom' }, '企业微信机器人'),
                    h('option', { value: 'webhook' }, '自定义 JSON Webhook')
                  )
                ),
                h(
                  Field,
                  { label: '最短触发耗时（秒）', hint: '0 = 全部通知，推荐 10 秒过滤短对话。' },
                  h('input', {
                    type: 'number',
                    min: 0,
                    value: notifyCfg.minDurationSec ?? 10,
                    style: inputStyle,
                    onChange: (e) =>
                      setNotifyCfg(Object.assign({}, notifyCfg, { minDurationSec: Math.max(0, Number(e.target.value) || 0) })),
                  })
                )
              ),
              h(
                Field,
                { label: '推送地址 (Bark / Webhook URL)' },
                h('input', {
                  type: 'text',
                  value: notifyCfg.url || '',
                  placeholder:
                    notifyCfg.provider === 'bark'
                      ? 'https://api.day.app/你的DeviceKey'
                      : notifyCfg.provider === 'feishu'
                        ? 'https://open.feishu.cn/open-apis/bot/v2/hook/...'
                        : notifyCfg.provider === 'wecom'
                          ? 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...'
                          : 'https://your-server.example.com/hook',
                  style: inputStyle,
                  onChange: (e) => setNotifyCfg(Object.assign({}, notifyCfg, { url: e.target.value })),
                })
              ),
              h(
                Field,
                {
                  label:
                    notifyCfg.provider === 'feishu'
                      ? `飞书加签密钥（可选${notifyCfg.hasSecret ? ' · 已保存' : ''}）`
                      : `鉴权密钥 / Bearer Token（可选${notifyCfg.hasSecret ? ' · 已保存' : ''}）`,
                },
                h('input', {
                  type: 'password',
                  value: notifySecretInput,
                  placeholder: notifyCfg.hasSecret ? '已保存（留空保持不变，输入新值覆盖）' : '留空表示不使用密钥',
                  style: inputStyle,
                  onChange: (e) => setNotifySecretInput(e.target.value),
                })
              ),
              h(
                Field,
                { label: '触发事件' },
                h(
                  'div',
                  { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                  [
                    { key: 'onCompleted', label: '任务完成' },
                    { key: 'onFailed', label: '失败 / 中断' },
                    { key: 'onApproval', label: '等待授权确认' },
                  ].map((item) => {
                    const active = notifyCfg[item.key] !== false;
                    return h(
                      Pill,
                      {
                        key: item.key,
                        tone: active ? 'brand' : 'neutral',
                        solid: active,
                        onClick: () =>
                          setNotifyCfg(Object.assign({}, notifyCfg, { [item.key]: !active })),
                      },
                      `${active ? '✓ ' : '+ '}${item.label}`
                    );
                  })
                )
              ),
              h(
                'div',
                { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } },
                h(
                  'button',
                  {
                    type: 'button',
                    style: primaryBtn,
                    disabled: busyAction === 'notify-save',
                    onClick: () => handleSaveNotify(false),
                  },
                  '保存推送设置'
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    style: secondaryBtn,
                    disabled: busyAction === 'notify-test',
                    onClick: handleTestNotify,
                  },
                  '发送测试推送'
                ),
                notifyCfg.hasSecret
                  ? h(
                      'button',
                      { type: 'button', style: dangerBtn, onClick: () => handleSaveNotify(true) },
                      '清除密钥'
                    )
                  : null
              ),
              notifyStatus && (notifyStatus.lastSentAt || notifyStatus.lastError)
                ? h(
                    'div',
                    {
                      style: {
                        marginTop: 12,
                        paddingTop: 10,
                        borderTop: '1px solid var(--dsw-alias-border-l1, rgba(148,163,184,0.16))',
                        fontSize: 12,
                        color: 'var(--dsw-alias-label-secondary, #64748b)',
                      },
                    },
                    notifyStatus.lastSentAt
                      ? h('div', null, `最近推送：${new Date(notifyStatus.lastSentAt).toLocaleString()} (${notifyStatus.lastEvent || 'ok'})`)
                      : null,
                    notifyStatus.lastError
                      ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary, #dc2626)', marginTop: 2 } }, `最近报错：${notifyStatus.lastError}`)
                      : null
                  )
                : null
            )
          : null;

      return h(
        'div',
        { style: { padding: '4px 2px', maxWidth: 740, color: 'var(--dsw-alias-label-primary, inherit)' } },

        // Compact Top Status Header Bar (vivid left status stripe + solid status pills)
        status
          ? h(
              'div',
              {
                style: Object.assign({}, surfaceStyle, {
                  borderLeft: `4px solid ${status.running ? '#16a34a' : '#dc2626'}`,
                }),
              },
              h(
                'div',
                { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
                h(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                  h(
                    Pill,
                    { tone: status.running ? 'success' : 'danger', solid: true },
                    status.running ? '● 运行中' : '● 未启动'
                  ),
                  h(
                    'span',
                    { style: { fontSize: 14.5, fontWeight: 700, fontFamily: 'monospace' } },
                    `${String(status.protocol || 'https').toUpperCase()} :${status.port}`
                  ),
                  h(Pill, { tone: status.configured ? 'success' : 'warn' }, status.configured ? '密码已设' : '未初始化'),
                  status.totpEnabled ? h(Pill, { tone: 'brand', solid: true }, '2FA TOTP') : null
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    style: Object.assign({}, secondaryBtn, { height: 30, fontSize: 12.5, padding: '0 12px' }),
                    onClick: refresh,
                  },
                  '刷新状态'
                )
              ),
              status.lastError
                ? h(
                    'div',
                    {
                      style: {
                        marginTop: 10,
                        padding: '8px 12px',
                        borderRadius: 8,
                        fontSize: 13,
                        fontWeight: 600,
                        color: '#ffffff',
                        background: '#dc2626',
                      },
                    },
                    `启动错误：${status.lastError}`
                  )
                : null,
              urls.length > 0
                ? h(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 10 } },
                    h(
                      'span',
                      { style: { fontSize: 12.5, fontWeight: 600, color: 'var(--dsw-alias-label-secondary, #475569)' } },
                      '访问地址：'
                    ),
                    urls.map((u) =>
                      h(Pill, { key: u, tone: 'brand', onClick: () => copyText(u, '访问地址'), title: '点击复制' }, u)
                    )
                  )
                : null
            )
          : null,

        // Inline Toast Feedback (high-contrast banner)
        toast
          ? h(
              'div',
              {
                style: {
                  marginBottom: 12,
                  padding: '10px 14px',
                  borderRadius: 10,
                  fontSize: 13.5,
                  fontWeight: 600,
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  color: '#ffffff',
                  background: toast.type === 'err' ? '#dc2626' : '#16a34a',
                  boxShadow:
                    toast.type === 'err'
                      ? '0 2px 8px rgba(220,38,38,0.28)'
                      : '0 2px 8px rgba(22,163,74,0.28)',
                },
              },
              h('span', null, toast.text),
              h(
                'button',
                {
                  type: 'button',
                  onClick: () => setToast(null),
                  style: { border: 'none', background: 'transparent', color: '#ffffff', cursor: 'pointer', fontSize: 16, fontWeight: 700 },
                },
                '×'
              )
            )
          : null,

        // High-Contrast Segmented 4-Tab Bar (vivid solid blue active tab)
        h(
          'div',
          {
            role: 'tablist',
            style: {
              display: 'inline-flex',
              gap: 6,
              padding: 5,
              marginBottom: 16,
              borderRadius: 11,
              background: 'var(--dsw-alias-bg-layer-2, rgba(100,116,139,0.18))',
              border: '1.5px solid var(--dsw-alias-border-l2, rgba(100,116,139,0.35))',
            },
          },
          TABS.map((tab) => {
            const active = activeTab === tab.id;
            const badge =
              tab.id === 'connect' && sessions.length > 0
                ? ` (${sessions.length})`
                : tab.id === 'notify' && notifyCfg && notifyCfg.enabled
                  ? ' · 开'
                  : '';
            return h(
              'button',
              {
                key: tab.id,
                type: 'button',
                role: 'tab',
                'aria-selected': active,
                onClick: () => setActiveTab(tab.id),
                style: {
                  height: 34,
                  padding: '0 16px',
                  fontSize: 13.5,
                  fontWeight: active ? 700 : 600,
                  borderRadius: 8,
                  border: active ? '1.5px solid #1d4ed8' : '1.5px solid transparent',
                  cursor: 'pointer',
                  transition: 'all 140ms ease',
                  background: active ? '#2563eb' : 'transparent',
                  color: active ? '#ffffff' : 'var(--dsw-alias-label-primary, #334155)',
                  boxShadow: active ? '0 2px 6px rgba(37, 99, 235, 0.3)' : 'none',
                },
              },
              `${tab.label}${badge}`
            );
          })
        ),

        activeTab === 'connect'
          ? renderConnectTab()
          : activeTab === 'security'
            ? renderSecurityTab()
            : activeTab === 'network'
              ? renderNetworkTab()
              : renderNotifyTab()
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

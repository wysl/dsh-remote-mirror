import { createHmac } from 'node:crypto';
import { hostname } from 'node:os';
import type { NotifyConfig, NotifyProvider, NotifyRuntimeStatus } from '../types.js';

export type TaskNotifyEventKind = 'completed' | 'failed' | 'approval' | 'test';

export interface TaskNotifyPayload {
  kind: TaskNotifyEventKind;
  status: string;
  title: string;
  body: string;
  host: string;
  sessionId?: string;
  sessionTitle?: string;
  durationSec?: number;
  timestamp: string;
}

export function defaultNotifyConfig(): NotifyConfig {
  return {
    enabled: false,
    provider: 'bark',
    url: '',
    secret: '',
    onCompleted: true,
    onFailed: true,
    onApproval: true,
    minDurationSec: 10,
    clickUrl: '',
  };
}

export function normalizeNotifyConfig(raw: unknown, existingSecret?: string): NotifyConfig {
  const base = defaultNotifyConfig();
  if (!raw || typeof raw !== 'object') {
    return existingSecret ? { ...base, secret: existingSecret } : base;
  }
  const obj = raw as Record<string, unknown>;
  const provider: NotifyProvider =
    obj.provider === 'feishu' || obj.provider === 'wecom' || obj.provider === 'webhook' || obj.provider === 'bark'
      ? obj.provider
      : base.provider;
  const minDur = Number(obj.minDurationSec);
  let secret = existingSecret || '';
  if (obj.clearSecret === true) {
    secret = '';
  } else if (typeof obj.secret === 'string' && obj.secret.trim()) {
    secret = obj.secret.trim().slice(0, 512);
  }
  return {
    enabled: obj.enabled === true,
    provider,
    url: typeof obj.url === 'string' ? obj.url.trim().slice(0, 1024) : '',
    secret,
    onCompleted: obj.onCompleted !== false,
    onFailed: obj.onFailed !== false,
    onApproval: obj.onApproval !== false,
    minDurationSec: Number.isFinite(minDur) && minDur >= 0 && minDur <= 86400 ? Math.floor(minDur) : base.minDurationSec,
    clickUrl: typeof obj.clickUrl === 'string' ? obj.clickUrl.trim().slice(0, 1024) : '',
  };
}

function validateWebhookUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('推送地址不是合法的 URL');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('推送地址仅支持 http:// 或 https://');
  }
  return parsed;
}

function buildFeishuSignature(secret: string, timestampSec: string): string {
  const stringToSign = `${timestampSec}\n${secret}`;
  return createHmac('sha256', stringToSign).update('').digest('base64');
}

export function buildProviderRequest(
  cfg: NotifyConfig,
  payload: TaskNotifyPayload,
): { url: string; headers: Record<string, string>; body: string } {
  const parsed = validateWebhookUrl(cfg.url);
  const headers: Record<string, string> = {
    'content-type': 'application/json; charset=utf-8',
    'user-agent': 'DSH-Remote-Mirror/0.4',
  };

  if (cfg.provider === 'bark') {
    const barkBody: Record<string, unknown> = {
      title: payload.title,
      body: payload.body,
      group: 'DSH Remote',
      sound: payload.kind === 'approval' ? 'bell' : payload.kind === 'failed' ? 'alarm' : 'minuet',
      level: payload.kind === 'approval' ? 'timeSensitive' : 'active',
    };
    if (cfg.clickUrl && /^https?:\/\//i.test(cfg.clickUrl)) {
      barkBody.url = cfg.clickUrl;
    }
    if (cfg.secret) {
      headers.authorization = `Bearer ${cfg.secret}`;
    }
    return { url: parsed.toString(), headers, body: JSON.stringify(barkBody) };
  }

  if (cfg.provider === 'feishu') {
    const lines: string[] = [
      `主机：${payload.host}`,
      payload.sessionTitle ? `会话：${payload.sessionTitle}` : '',
      payload.durationSec !== undefined && payload.durationSec > 0 ? `耗时：${payload.durationSec} 秒` : '',
      payload.body,
    ].filter(Boolean);
    const feishuBody: Record<string, unknown> = {
      msg_type: 'post',
      content: {
        post: {
          zh_cn: {
            title: payload.title,
            content: lines.map((text) => [{ tag: 'text', text }]),
          },
        },
      },
    };
    if (cfg.secret) {
      const ts = String(Math.floor(Date.now() / 1000));
      feishuBody.timestamp = ts;
      feishuBody.sign = buildFeishuSignature(cfg.secret, ts);
    }
    return { url: parsed.toString(), headers, body: JSON.stringify(feishuBody) };
  }

  if (cfg.provider === 'wecom') {
    const mdLines = [
      `### ${payload.title}`,
      `> 主机：${payload.host}`,
      payload.sessionTitle ? `> 会话：${payload.sessionTitle}` : '',
      payload.durationSec !== undefined && payload.durationSec > 0 ? `> 耗时：${payload.durationSec} 秒` : '',
      '',
      payload.body,
    ].filter((line, idx, arr) => line !== '' || (idx > 0 && arr[idx - 1] !== ''));
    const wecomBody = {
      msgtype: 'markdown',
      markdown: {
        content: mdLines.join('\n'),
      },
    };
    return { url: parsed.toString(), headers, body: JSON.stringify(wecomBody) };
  }

  // Generic custom webhook
  if (cfg.secret) {
    headers.authorization = `Bearer ${cfg.secret}`;
  }
  return {
    url: parsed.toString(),
    headers,
    body: JSON.stringify(payload),
  };
}

export async function sendWebhookNotification(
  cfg: NotifyConfig,
  payload: TaskNotifyPayload,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const req = buildProviderRequest(cfg, payload);
  const res = await fetchImpl(req.url, {
    method: 'POST',
    headers: req.headers,
    body: req.body,
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status}${text ? `: ${text.slice(0, 120)}` : ''}`);
  }
}

interface SessionLike {
  id?: string;
  header?: { title?: string; origin?: string };
  snapshotEvents?: () => Array<{ type?: string; data?: Record<string, unknown> }>;
}

interface PendingTurnNotice {
  sessionId: string;
  session: SessionLike;
  status: string;
  kind: 'completed' | 'failed';
  durationSec: number;
  timer?: ReturnType<typeof setTimeout>;
}

function extractShortSummary(session: SessionLike): string {
  try {
    if (typeof session.snapshotEvents !== 'function') return '';
    const events = session.snapshotEvents();
    if (!Array.isArray(events)) return '';
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i];
      if (!ev || !ev.data) continue;
      const role = ev.data.role;
      const content = ev.data.content ?? ev.data.text ?? ev.data.message;
      if (role === 'assistant' || ev.type === 'message' || ev.type === 'assistant/message') {
        if (typeof content === 'string' && content.trim()) {
          return content.replace(/\s+/g, ' ').trim().slice(0, 120);
        }
        if (Array.isArray(content)) {
          const textPart = content
            .map((c) => (c && typeof c === 'object' && typeof (c as Record<string, unknown>).text === 'string'
              ? String((c as Record<string, unknown>).text)
              : ''))
            .filter(Boolean)
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim();
          if (textPart) return textPart.slice(0, 120);
        }
      }
    }
  } catch {
    // ignore snapshot parse failures
  }
  return '';
}

export class TaskNotificationWatcher {
  private config: NotifyConfig;
  private readonly hostLabel: string;
  private readonly fetchImpl: typeof fetch;
  private readonly logger?: { info?: (...args: unknown[]) => void; warn?: (...args: unknown[]) => void };
  private readonly turnStartedAt = new Map<string, number>();
  private readonly pending = new Map<string, PendingTurnNotice>();
  private readonly lastApprovalSentAt = new Map<string, number>();
  private disposed = false;
  private status: NotifyRuntimeStatus = {
    lastSentAt: null,
    lastEvent: null,
    lastError: null,
  };

  constructor(
    config: NotifyConfig,
    opts?: {
      hostLabel?: string;
      fetchImpl?: typeof fetch;
      logger?: { info?: (...args: unknown[]) => void; warn?: (...args: unknown[]) => void };
    },
  ) {
    this.config = config;
    this.hostLabel = opts?.hostLabel || hostname() || 'DSH-PC';
    this.fetchImpl = opts?.fetchImpl || fetch;
    this.logger = opts?.logger;
  }

  updateConfig(config: NotifyConfig): void {
    this.config = config;
  }

  getRuntimeStatus(): NotifyRuntimeStatus {
    return { ...this.status };
  }

  async sendTest(): Promise<void> {
    if (!this.config.url) {
      throw new Error('请先填写推送地址（Bark / 飞书 / 企微 / Webhook）');
    }
    const payload: TaskNotifyPayload = {
      kind: 'test',
      status: 'test',
      title: `DSH Remote 推送测试 (${this.hostLabel})`,
      body: '手机任务推送配置已连通，长任务完成或等待授权确认时会及时通知你。',
      host: this.hostLabel,
      timestamp: new Date().toISOString(),
    };
    await this.dispatch(payload);
  }

  handleSessionEvent(session: SessionLike | undefined, event: { type?: string; data?: Record<string, unknown> } | undefined): void {
    if (this.disposed || !session || !event || !this.config.enabled || !this.config.url) return;
    const origin = session.header?.origin;
    if (origin === 'subagent' || origin === 'side') return;
    const sessionId = typeof session.id === 'string' ? session.id : '';
    if (!sessionId) return;

    const evType = String(event.type || '');
    if (evType === 'turn/start') {
      this.clearPending(sessionId);
      this.turnStartedAt.set(sessionId, Date.now());
      return;
    }

    // Approval / permission / confirmation request emitted on session stream
    if (
      this.config.onApproval &&
      (/permission.*request|approval.*request|confirmation.*request|waiting_approval/i.test(evType) ||
        evType === 'tool/approval')
    ) {
      this.notifyApproval(sessionId, session.header?.title, 'Agent 正在等待你确认授权操作，请打开手机端处理。');
      return;
    }

    if (evType !== 'turn/end') return;
    const reasonObj = event.data?.reason as { kind?: string; message?: string } | undefined;
    const kindRaw = String(reasonObj?.kind || '');
    if (kindRaw !== 'completed' && kindRaw !== 'failed' && kindRaw !== 'interrupted') return;

    const isSuccess = kindRaw === 'completed';
    if (isSuccess && !this.config.onCompleted) return;
    if (!isSuccess && !this.config.onFailed) return;

    const startedAt = this.turnStartedAt.get(sessionId);
    const durationSec = startedAt ? Math.max(0, Math.round((Date.now() - startedAt) / 1000)) : 0;
    this.turnStartedAt.delete(sessionId);

    if (isSuccess && this.config.minDurationSec > 0 && startedAt && durationSec < this.config.minDurationSec) {
      return;
    }

    this.clearPending(sessionId);
    const notice: PendingTurnNotice = {
      sessionId,
      session,
      status: kindRaw,
      kind: isSuccess ? 'completed' : 'failed',
      durationSec,
    };
    notice.timer = setTimeout(() => {
      this.pending.delete(sessionId);
      if (this.disposed) return;
      const summary = extractShortSummary(session);
      const sessionTitle = session.header?.title || '';
      const label = isSuccess ? '任务已完成' : kindRaw === 'interrupted' ? '任务已中断' : '任务执行失败';
      const title = sessionTitle ? `${label} · ${sessionTitle.slice(0, 32)}` : `${label} (${this.hostLabel})`;
      const body = summary || (reasonObj?.message ? String(reasonObj.message).slice(0, 120) : `${this.hostLabel} 上的 DSH 任务${label}。`);
      void this.dispatch({
        kind: notice.kind,
        status: kindRaw,
        title,
        body,
        host: this.hostLabel,
        sessionId,
        sessionTitle: sessionTitle || undefined,
        durationSec,
        timestamp: new Date().toISOString(),
      }).catch(() => {});
    }, 1200);
    notice.timer.unref?.();
    this.pending.set(sessionId, notice);
  }

  handleAgentStatus(payload: { agent?: { id?: string; session?: SessionLike }; status?: string } | undefined): void {
    if (this.disposed || !payload || !this.config.enabled || !this.config.url) return;
    const status = String(payload.status || '');
    const session = payload.agent?.session;
    const sessionId = typeof session?.id === 'string' ? session.id : String(payload.agent?.id || '');
    if (!sessionId) return;

    if (status === 'running') {
      this.clearPending(sessionId);
      if (!this.turnStartedAt.has(sessionId)) {
        this.turnStartedAt.set(sessionId, Date.now());
      }
      return;
    }

    if (
      this.config.onApproval &&
      (status === 'waiting_approval' || status === 'approval_needed' || status === 'waiting_confirmation')
    ) {
      this.notifyApproval(sessionId, session?.header?.title, 'Agent 正等待你审批工具或命令执行，请打开 DSH Remote 确认。');
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const item of this.pending.values()) {
      if (item.timer) clearTimeout(item.timer);
    }
    this.pending.clear();
    this.turnStartedAt.clear();
  }

  private notifyApproval(sessionId: string, sessionTitle: string | undefined, defaultBody: string): void {
    const now = Date.now();
    const last = this.lastApprovalSentAt.get(sessionId) || 0;
    if (now - last < 15_000) return;
    this.lastApprovalSentAt.set(sessionId, now);
    const title = sessionTitle ? `等待授权确认 · ${sessionTitle.slice(0, 32)}` : `等待授权确认 (${this.hostLabel})`;
    void this.dispatch({
      kind: 'approval',
      status: 'waiting_approval',
      title,
      body: defaultBody,
      host: this.hostLabel,
      sessionId,
      sessionTitle: sessionTitle || undefined,
      timestamp: new Date().toISOString(),
    }).catch(() => {});
  }

  private clearPending(sessionId: string): void {
    const existing = this.pending.get(sessionId);
    if (existing?.timer) clearTimeout(existing.timer);
    this.pending.delete(sessionId);
  }

  private async dispatch(payload: TaskNotifyPayload): Promise<void> {
    try {
      await sendWebhookNotification(this.config, payload, this.fetchImpl);
      this.status = {
        lastSentAt: Date.now(),
        lastEvent: `${payload.kind}:${payload.status}`,
        lastError: null,
      };
      this.logger?.info?.(`[dsh-remote-mirror] Sent ${this.config.provider} notification (${payload.kind})`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.status = {
        ...this.status,
        lastError: msg,
      };
      this.logger?.warn?.(`[dsh-remote-mirror] Failed to send ${this.config.provider} notification: ${msg}`);
      throw err;
    }
  }
}

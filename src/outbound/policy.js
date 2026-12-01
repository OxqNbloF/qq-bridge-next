import { SENSITIVE_RE } from '../sensitive.js';
import { capabilityModeAllows, messagingScriptEnabled } from '../runtime/profile-resolver.js';

// Content audit is called only after gate and rate reservation.
export function assertOutboundPolicy(b, key, intent) {
  if ((intent.channel === 'tool' || (intent.ai && b.shouldAuditKey(key))) && SENSITIVE_RE.test(intent.text ?? intent.archiveText ?? '')) throw Object.assign(new Error('消息含敏感信息，已阻止发送'), { statusCode: 403, code: 'OUTBOUND_AUDIT' });
  if (b.hasKnownTokenFragment(intent.text ?? intent.archiveText ?? '')) throw Object.assign(new Error('发送内容包含会话令牌，已阻止发送'), { statusCode: 403, code: 'OUTBOUND_AUDIT' });
}

export function assertOutboundMode(b, key, intent) {
  const mode = b.modeForKey(key);
  const adapter = b.modeAdapterForKey(key);
  // tools-only 约束模型输出，不禁止明确的桥接系统通知或操作者发送；遵循 Profile 中 messaging 双态配置。
  const systemNotice = !intent.ai && ['system', 'console'].includes(intent.channel);
  const scriptMessaging = messagingScriptEnabled(b.cfg, key, mode);
  if (intent.channel !== 'tool' && !systemNotice && !scriptMessaging) throw new Error('当前模式只允许工具发送');
  if (!intent.ai) return;

  if (intent.channel === 'tool') {
    const voice = intent.segments?.some((segment) => segment.type === 'record');
    const group = intent.action ? 'send' : intent.segments ? (voice ? 'voice' : 'sticker') : intent.group ?? 'send';
    const tool = intent.action ? 'sendPoke' : intent.segments ? (voice ? 'sendVoice' : 'sendSticker') : intent.tool;
    const capId = intent.action ? 'interaction' : group === 'send' ? 'messaging' : group;
    const explicitCap = b.cfg?.conversations?.[key]?.capabilities?.[capId];
    const explicitPlugin = explicitCap === 'plugin' || explicitCap === 'hybrid';
    const policyAllows = Boolean(tool) && adapter.toolPolicy.groups.includes(group) && !adapter.toolPolicy.deny.includes(tool);
    if (!policyAllows && !(tool && explicitPlugin && capabilityModeAllows(b.cfg, key, mode, capId, 'agent'))) {
      throw new Error('当前模式不允许该发送工具');
    }
    if (tool && !b.v2ToolEnabled(tool)) throw new Error(`工具未启用：${tool}`);
  }
}

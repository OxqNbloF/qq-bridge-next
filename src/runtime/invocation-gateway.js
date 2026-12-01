import { z } from 'zod';
import { tokenEq } from '../infra/http/auth-console.js';
import { canonicalV2Key } from '../policy/access.js';
import { captureToolMemberGuard, projectToolMemberResult } from '../gate/tool.js';
import { modelMessageVisible } from '../gate/model-visibility.js';
import { rememberModelSources } from '../memory/model-sources.js';
import { getModeAdapter } from '../modes/registry.js';
import { createCapabilityRegistry } from './capability-registry.js';
import { capabilityModeAllows, profileBaseMode, resolveProfile, usesAgentWake } from './profile-resolver.js';
import { actionReply } from './define-capability.js';

function reject(message, statusCode = 403) {
  throw Object.assign(new Error(message), { statusCode });
}

export function createInvocationGateway(bridge, registry = createCapabilityRegistry(bridge)) {
  function assertSession(convKey, caller) {
    const [kind, id] = convKey.split(':');
    const listed = bridge.modeAllowed(convKey, kind, Number(id), bridge.cfg, bridge.currentMode, { listed: true });
    if (!listed) reject('会话已失效或不在允许范围内');
    const mode = bridge.modeForKey(convKey);
    if (caller === 'agent' && usesAgentWake(bridge.cfg, convKey, mode) && (bridge.socialV2.paused || bridge.cfg.socialV2?.enabled === false)) {
      reject('二代 AI 已暂停或关闭');
    }
    return mode;
  }

  function effectiveToolPolicy(convKey, mode) {
    const profile = resolveProfile(bridge.cfg, convKey, mode);
    const derived = profileBaseMode(profile, mode);
    const effective = derived === 'closed-agent' && profile.trustTier !== 'privileged' ? mode : derived;
    return getModeAdapter(effective)?.toolPolicy ?? bridge.modeAdapterForKey(convKey)?.toolPolicy;
  }

  function assertAction(entry, convKey, caller, mode) {
    const { capId, capability, action, services, rule } = entry;
    if (caller !== 'operator' && !capabilityModeAllows(bridge.cfg, convKey, mode, capId, caller)) {
      reject('当前会话未启用该调用方式');
    }
    if (caller === 'agent') {
      const policy = effectiveToolPolicy(convKey, mode);
      if (!policy?.groups.includes(rule[0]) || policy.deny.includes(rule[1]) || (rule[1] && !bridge.v2ToolEnabled(rule[1]))) {
        reject('当前会话未授权该工具');
      }
    }
    if (capability.enabled?.(services, caller) === false || action.available?.(services, caller) === false) {
      reject('该能力动作已关闭');
    }
    if (action.writesStore && capability.storeWritable?.(services) === false) reject('能力存储处于只读降级状态', 503);
  }

  function captureGuard(entry, convKey, caller, sessionGuard) {
    const memberGuard = caller === 'agent' ? captureToolMemberGuard(bridge, convKey, entry.rule) : undefined;
    const sendGuard = entry.action.memberSemantic === 'respond'
      ? bridge.captureSendGuard(convKey, { ai: caller === 'agent' })
      : undefined;
    return () => {
      const mode = sessionGuard();
      assertAction(entry, convKey, caller, mode);
      memberGuard?.();
      if (sendGuard) {
        try { sendGuard(); }
        catch (error) { reject(error.message); }
      }
    };
  }

  async function invoke(capId, actionId, rawInput, convKey, caller, sessionGuard, signal, token) {
    const entry = registry.get(capId, actionId);
    if (!entry || (caller === 'agent' && (!entry.action.toolName || entry.action.exposeToAgent === false))) reject('未找到能力动作', 404);
    const guard = captureGuard(entry, convKey, caller, sessionGuard);
    const assertCurrent = () => {
      if (signal?.aborted) reject('调用已取消', 499);
      guard();
    };
    assertCurrent();
    const input = entry.action.inputSchema.safeParse(rawInput);
    if (!input.success) reject('动作参数不符合输入规范', 400);
    if (caller === 'agent' && bridge.hasKnownTokenFragment(JSON.stringify(input.data))) {
      reject('动作参数包含会话令牌');
    }
    let result;
    try {
      result = await entry.action.execute({ services: entry.services, convKey, caller, agentCall: caller === 'agent', assertCurrent, signal }, input.data);
    } catch (error) {
      if (caller !== 'agent') throw error;
      const status = Number(error?.statusCode) || 500;
      const rawMessage = error?.message ?? String(error);
      if (status >= 500) {
        bridge.log(`[capability] ${capId}/${actionId}: ${sanitizeAgentResult(bridge, rawMessage)}`);
        return actionReply({ ok: false, error: '能力执行失败' }, status);
      }
      const safeError = sanitizeAgentResult(bridge, bridge.projectForModel(rawMessage, 'tool'));
      return actionReply({ ok: false, error: safeError }, status);
    }
    if (caller !== 'agent') return result;
    assertCurrent();
    if (result.status >= 500) {
      bridge.log(`[capability] ${capId}/${actionId}: ${sanitizeAgentResult(bridge, result.value?.error ?? '未知错误')}`);
      return actionReply({ ok: false, error: '能力执行失败' }, result.status);
    }
    if (entry.action.memberSemantic === 'respond' && result.status < 400 && result.value?.ok !== false) {
      bridge.backendRuntime?.noteAgentRespond?.(convKey, token);
    }
    const formatted = entry.capability.plugin?.formatForAgent
      ? entry.capability.plugin.formatForAgent(actionId, result.value, { services: entry.services, convKey, caller })
      : result.value;
    const { image, images, ...payload } = formatted && typeof formatted === 'object' ? formatted : { value: formatted };
    // 与旧工具面一致，记录已可见的会话窗口来源，然后投影工具结果。
    if (payload.ok !== false) {
      const state = bridge.socialV2.conversations.get(convKey);
      const visible = [...(state?.recentMessages ?? []), ...(state?.unread ?? [])].filter((message) =>
        modelMessageVisible(bridge, convKey, message));
      const sources = entry.action.memberSemantic === 'content' ? [payload, ...visible] : visible;
      rememberModelSources(bridge, convKey, sources);
    }
    const projected = bridge.projectForModel(projectToolMemberResult(bridge, convKey, entry.rule, payload), 'tool');
    const safePayload = sanitizeAgentResult(bridge, projected);
    return actionReply({
      ...safePayload,
      ...(image ? { image } : {}),
      ...(images ? { images: images.map(({ data, mimeType }) => ({ data, mimeType })) } : {}),
    }, result.status);
  }

  function toolsFor(convKey, sessionGuard = () => assertSession(convKey, 'agent'), includeSchema = false) {
    const tools = [];
    for (const entry of registry.list()) {
      const { capId, actionId, action } = entry;
      if (!action.toolName || action.exposeToAgent === false) continue;
      try {
        captureGuard(entry, convKey, 'agent', sessionGuard)();
      } catch (error) {
        if ([403, 503].includes(error.statusCode)) continue;
        throw error;
      }
      tools.push({ capId, action: actionId, name: action.toolName, description: action.description,
        ...(includeSchema ? { inputSchema: z.toJSONSchema(action.inputSchema) } : {}) });
    }
    return tools;
  }

  function bindAgent(token) {
    const matches = typeof token === 'string' && token
      ? [...bridge.socialV2.conversations].filter(([, state]) => tokenEq(token, state?.agentToken))
      : [];
    const transient = bridge.backendRuntime?.agentTokenKey(token);
    if (matches.length + Number(Boolean(transient)) !== 1) reject('智能体调用必须携带有效的会话令牌');
    const convKey = transient ?? matches[0][0];
    if (canonicalV2Key(convKey) !== convKey ||
        (!transient && bridge.backendRuntime && !bridge.backendRuntime.isWeb(convKey))) reject('会话令牌绑定无效');
    const mode = assertSession(convKey, 'agent');
    const epoch = bridge.conversationEpoch?.(convKey);
    function sessionGuard() {
      const valid = transient ? bridge.backendRuntime?.agentTokenKey(token) === convKey
        : (!bridge.backendRuntime || bridge.backendRuntime.isWeb(convKey)) &&
          tokenEq(token, bridge.socialV2.conversations.get(convKey)?.agentToken);
      if (!valid ||
          epoch !== bridge.conversationEpoch?.(convKey) || mode !== bridge.modeForKey(convKey)) {
        reject('等待期间会话或工具权限已变化，请重新读取会话');
      }
      return assertSession(convKey, 'agent');
    }
    return {
      manifest() {
        sessionGuard();
        return toolsFor(convKey, sessionGuard, true);
      },
      invoke: (capId, actionId, input, signal) => invoke(capId, actionId, input, convKey, 'agent', sessionGuard, signal, token),
      captureLegacyGuard: (capId, actionId) => captureGuard(registry.get(capId, actionId), convKey, 'agent', sessionGuard),
    };
  }

  return {
    bindAgent,
    toolsFor,
    invokeLocal(capId, actionId, input, { type: caller, convKey: rawKey }) {
      if (caller !== 'script' && caller !== 'operator') reject('无效的本地调用方');
      const convKey = canonicalV2Key(rawKey);
      if (!convKey) reject('无效的会话键', 400);
      const mode = assertSession(convKey, caller);
      const epoch = bridge.conversationEpoch?.(convKey);
      const guard = () => {
        const current = assertSession(convKey, caller);
        if (current !== mode || bridge.conversationEpoch?.(convKey) !== epoch) reject('会话或模式已变化');
        return current;
      };
      return invoke(capId, actionId, input, convKey, caller, guard);
    },
  };
}

export function sanitizeAgentResult(bridge, value) {
  if (typeof value === 'string') return bridge.redactSensitiveText(bridge.redactKnownTokensOnly(value));
  if (Array.isArray(value)) return value.map((child) => sanitizeAgentResult(bridge, child));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [
    sanitizeAgentResult(bridge, key), sanitizeAgentResult(bridge, child),
  ]));
}

import { z } from 'zod';
import { defineCapability } from '../../runtime/define-capability.js';
import { routeAction } from '../../runtime/route-action.js';
import { waitForMessages, markRead, setWakeConfig } from './actions.js';

const duration = z.number().nonnegative().optional();
const wakeConfig = z.strictObject({
  mode: z.enum(['active', 'diving']).optional(),
  infinite: z.boolean().optional(),
  sleepUntil: z.string().optional(),
  sleepMs: duration,
  batchWindowMs: duration,
  triggers: z.strictObject({
    atMention: z.boolean().optional(), nameMention: z.boolean().optional(), question: z.boolean().optional(),
    poke: z.boolean().optional(), anyMessage: z.boolean().optional(),
    keywords: z.array(z.string()).max(40).optional(), probability: z.number().min(0).max(1).optional(),
    speakerIds: z.array(z.union([z.string(), z.number().int()])).max(100).optional(),
  }).optional(),
});

export default defineCapability({
  id: 'wake-presence',
  version: 1,
  requires: [
    'dispatchModeMessage', 'identitySnapshot', 'identityDisplayName', 'gateDecide',
    'ACTIVE_WAIT_LEASE_MS', 'WAKE_TRIGGER_KEYS', 'acknowledgeMessagesV2', 'activeWaits', 'bot',
    'cancelPendingWakeV2', 'cancelReplyCheckV2', 'cfg', 'computeWakeSafetyV2', 'ensureWakeableV2',
    'getSocialV2State', 'isSleepingConfigV2', 'log', 'markReadCalledKeys', 'modeForKey',
    'normalizeSpeakerIdsV2', 'noteModelMessagesV2', 'onebotHttpAction', 'pickWakeTriggersV2',
    'preSleepWaitBlockedV2', 'readThroughSeqV2', 'requestedReadThroughSeqV2',
    'resolveIdentityAlias', 'saveSocialV2State', 'selfUserId', 'setupSleepTimerV2', 'sleep',
    'socialV2', 'suggestQuietMsV2', 'v2ToolEnabled', 'wakeConfigMissCount', 'wakeConfigUpdatedKeys',
  ],
  actions: {
    wait: routeAction('POST /api/agent/wait', 'qq_wait_for_messages', '等待当前会话的新消息或回复前的短静默',
      'turn', 'waitMessages', 'content', z.strictObject({ purpose: z.enum(['messages', 'reply']).optional(), timeoutMs: duration, quietMs: duration, minNewMessages: z.number().int().positive().optional() }), waitForMessages),
    'mark-read': routeAction('POST /api/agent/mark-read', 'qq_mark_read', '确认已读取的连续消息序号和下一次唤醒配置',
      'turn', 'markRead', 'session', z.strictObject({ throughSeq: z.number().int().nonnegative().optional() }), markRead),
    'set-config': routeAction('POST /api/agent/wake-config', 'qq_set_wake_config', '调整当前会话的唤醒条件和潜水时间',
      'turn', 'setWakeConfig', 'session', z.strictObject({ config: wakeConfig, throughSeq: z.number().int().nonnegative().optional() }), setWakeConfig),
  },
  script: {
    onInbound: ({ services }, input) => services.dispatchModeMessage(input),
  },
  plugin: { buildPromptHint: () => '用等待工具观察新消息，用已读和唤醒配置工具确认本轮收尾。' },
});

import { z } from 'zod';
import { defineCapability } from '../../runtime/define-capability.js';
import { listVoices, sendOperatorVoice, sendScopedVoice } from './actions.js';

export default defineCapability({
  id: 'voice',
  version: 1,
  requires: ['VoiceRateLimitError', 'appendActivity', 'cfg', 'currentMode', 'fetch', 'inspectAudio', 'log', 'modeAllowed',
    'resolveVoicePathForOperator', 'resolveVoicePathForV2', 'sendVoiceForV2', 'sendVoiceV2', 'verifyVoiceMessageSent',
    'voiceBudgetCheck', 'withVoiceBudget', 'voiceCfg'],
  enabled: (services, caller) => caller === 'operator' || services.voiceCfg().enabled,
  actions: {
    list: {
      toolName: 'qq_list_voices', description: '列出语音库中的音频及发送限制。',
      toolFlag: 'sendVoice', memberSemantic: 'session',
      legacyRoutes: ['GET /api/agent/voices'],
      inputSchema: z.strictObject({ probe: z.boolean().optional() }),
      execute: ({ services, convKey, agentCall }, input) => listVoices(services, convKey, input, { agentCall }),
    },
    send: {
      toolName: 'qq_send_voice', description: '把语音库中的音频发送到当前会话。verified 表示已确认语音送达。',
      toolFlag: 'sendVoice', memberSemantic: 'respond',
      legacyRoutes: ['POST /api/agent/send-voice'],
      inputSchema: z.strictObject({
        voice: z.string().trim().min(1).describe('语音库返回的音频名称'),
        label: z.string().optional(), verify: z.boolean().optional(), readback: z.boolean().optional(),
        volume: z.union([z.number(), z.string()]).optional(),
        normalize: z.boolean().optional(),
        loudness: z.string().optional(),
        dryRun: z.boolean().optional(),
      }),
      execute: ({ services, convKey, assertCurrent, agentCall, caller }, input) => caller === 'operator'
        ? sendOperatorVoice(services, convKey, { ...input, file: input.voice }, assertCurrent)
        : sendScopedVoice(services, convKey, input, assertCurrent, { agentCall }),
    },
  },
});

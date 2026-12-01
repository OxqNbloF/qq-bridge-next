import { z } from 'zod';
import { defineCapability } from '../../runtime/define-capability.js';
import { routeAction } from '../../runtime/route-action.js';
import { sendPoke } from './actions.js';

export default defineCapability({
  id: 'interaction',
  version: 1,
  requires: [
    'handlePokeNotice', 'handleRecallNotice',
    'appendActivity', 'captureSendGuard', 'cfg', 'currentMode', 'enqueueOutbound', 'getSocialV2State',
    'log', 'modeAllowed', 'modeForKey', 'saveSocialV2State', 'shouldBlockSilentReply', 'socialV2',
    'v2ToolEnabled',
  ],
  actions: {
    poke: routeAction('POST /api/agent/send-poke', 'qq_send_poke', '在当前会话拍一拍指定成员',
      'send', 'sendPoke', 'respond', z.strictObject({ targetUserId: z.union([z.string().min(1), z.number().int().positive()]).optional() }), sendPoke),
  },
  script: {
    onPoke: ({ services }, event) => services.handlePokeNotice(event),
    onRecall: ({ services }, event) => services.handleRecallNotice(event),
  },
  plugin: { buildPromptHint: () => '可以在当前会话拍一拍，按需使用。' },
});

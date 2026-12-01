import { z } from 'zod';
import { defineCapability } from '../../runtime/define-capability.js';
import { routeAction } from '../../runtime/route-action.js';
import { sendMessage, sendBurst, sendToTarget } from './actions.js';

const identifier = z.union([z.string().min(1), z.number().int()]);
const messages = z.union([z.string().min(1), z.array(z.string().min(1)).min(1).max(20)]);
const singleMessage = z.string().min(1);
const reply = { replyToMessageId: identifier.optional(), atUserId: identifier.optional() };

export default defineCapability({
  id: 'messaging',
  version: 1,
  requires: [
    'appendActivity', 'cfg', 'computeGapsV2', 'currentMode', 'findCjkSpaceWarning',
    'findSplitBoundaryWarning', 'getSocialV2State', 'log', 'modeAllowed', 'modeForKey',
    'recordSentMessagesV2', 'saveSocialV2State', 'scheduleReplyCheckV2', 'sendMessagesV2',
    'shouldBlockSilentReply', 'socialV2', 'v2ToolEnabled',
  ],
  actions: {
    send: routeAction('POST /api/agent/send-message', 'qq_send_message', '发送一条或多条消息到当前会话',
      'send', 'sendMessage', 'respond', z.strictObject({ messages, ...reply, gapMode: z.enum(['auto', 'fixed', 'byLength']).optional(), gapMs: z.number().optional(), gaps: z.array(z.number()).max(20).optional() }), sendMessage),
    burst: routeAction('POST /api/agent/send-burst', 'qq_send_burst', '按自动间隔连续发送多条消息到当前会话',
      'send', 'sendBurst', 'respond', z.strictObject({ messages, replyToMessageId: identifier.optional() }), sendBurst),
    reply: routeAction('POST /api/agent/send/reply', 'qq_reply', '引用当前会话的一条消息并回复',
      'send', 'reply', 'respond', z.strictObject({ message: singleMessage, ...reply, replyToMessageId: identifier }), sendToTarget),
    'send-group': routeAction('POST /api/agent/send/group', undefined, undefined,
      'send', 'sendGroup', 'respond', z.strictObject({ message: singleMessage, ...reply }), sendToTarget),
    'send-private': routeAction('POST /api/agent/send/private', undefined, undefined,
      'send', 'sendPrivate', 'respond', z.strictObject({ message: singleMessage, ...reply }), sendToTarget),
  },
  plugin: { buildPromptHint: () => '普通模型输出不会自动发送时，通过当前会话的发送工具发言。' },
});

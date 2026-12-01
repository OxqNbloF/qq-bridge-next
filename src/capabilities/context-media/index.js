import { extractForwardIds } from '../../forward.js';
import { z } from 'zod';
import { defineCapability } from '../../runtime/define-capability.js';
import { routeAction } from '../../runtime/route-action.js';
import { readUnread, readRecent, readMyRecent, readMessageDetail, readForward, readForwardMedia, readImages, readActiveMembers, readGroupMembers, readSelfImage, reportFeedback, readPrompt, readState } from './actions.js';

const identifier = z.union([z.string().min(1), z.number().int()]);
const limit = z.number().int().positive().optional();

export function recordInboundContext({ services }, { key, kind, senderName, textContent, plainContent, quoteTargetIsSelf, isOwner, event, mediaList, flags, sourceQqs }) {
  if (!flags.context && services.modeForKey(key) !== 'reserved2') return;
  services.appendSocialV2Message(key, kind === 'group' ? senderName : '私聊', textContent, plainContent,
    quoteTargetIsSelf, isOwner, event.message_id ?? event.msg_id ?? null, mediaList, event.user_id ?? null,
    extractForwardIds(event.message ?? []), { unread: flags.respond, converse: flags.converse, noContext: !flags.context, sourceQqs });
}

export default defineCapability({
  id: 'context-media',
  version: 1,
  requires: [
    'ROOT', 'appendActivity', 'appendFeedbackEntry', 'appendSocialV2Message', 'computeWakeSafetyV2',
    'currentRoleHint', 'currentRoleHintV2', 'feedbackTimes', 'formatMemoryV2', 'formatParticipationV2',
    'MAX_MEDIA_COUNT', 'bot', 'cfg', 'conversationEpoch', 'currentMode', 'fetchMediaData',
    'findMessageMedia', 'forwardMediaKey', 'forwardMediaRefs', 'gateDecide', 'getSocialV2State', 'log',
    'mimeFromBuffer', 'modeAllowed', 'modeForKey', 'noteModelMessagesV2', 'onebotHttpAction', 'readRoleState',
    'readThroughSeqV2', 'rememberForwardMedia', 'replyTimingV2', 'resolveReplyInfo', 'seenForwardIds',
    'selfDisplayName', 'selfIdentityTextV2', 'selfUserId', 'social', 'socialV2', 'stickerEnabled',
    'stickerEntries', 'syncStickerLibrary', 'terms', 'toolFlagAllowed', 'v2ToolEnabled', 'voiceCfg',
    'voiceLibrary',
  ],
  actions: {
    prompt: routeAction('GET /api/agent/prompt', 'qq_get_prompt', '获取当前会话的角色提示、推荐参数、可用工具与状态摘要',
      'read', 'getPrompt', 'content', z.strictObject({}), readPrompt),
    state: routeAction('GET /api/agent/state', 'qq_social_state', '查看当前会话的唤醒配置、未读数与最近状态',
      'read', 'socialState', 'session', z.strictObject({}), readState),
    unread: routeAction('GET /api/agent/unread', 'qq_get_unread_messages', '读取当前会话未读消息',
      'read', 'getUnread', 'content', z.strictObject({ limit, afterSeq: z.number().int().nonnegative().optional() }), readUnread),
    recent: routeAction('GET /api/agent/recent', 'qq_get_recent_messages', '读取当前会话最近消息',
      'read', 'getRecent', 'content', z.strictObject({ limit, offset: z.number().int().nonnegative().optional() }), readRecent),
    'my-recent': routeAction('GET /api/agent/my-recent', 'qq_get_my_recent_messages', '读取机器人自己最近发送的消息',
      'read', 'getMyRecent', 'content', z.strictObject({ limit }), readMyRecent),
    'message-detail': routeAction('GET /api/agent/message-detail', 'qq_get_message_detail', '读取当前会话一条消息的详情',
      'read', 'getMessageDetail', 'content', z.strictObject({ messageId: identifier }), readMessageDetail),
    forward: routeAction('GET /api/agent/forward-message', 'qq_get_forward_msg', '读取当前会话中的合并转发记录',
      'read', 'getForwardMsg', 'content', z.strictObject({ id: identifier }), readForward),
    'forward-media': routeAction('POST /api/agent/forward-media', 'qq_get_forward_media', '读取已查看的转发节点中的图片',
      'read', 'getForwardMsg', 'content', z.strictObject({ media: z.array(z.strictObject({ file: z.string().optional(), url: z.string().optional(), faceId: z.string().optional(), emojiId: z.string().optional(), kind: z.string().optional(), summary: z.string().optional(), subType: z.string().optional() })).max(20) }), readForwardMedia),
    images: routeAction('GET /api/agent/images/message', 'qq_get_message_images', '读取当前会话消息中的图片或表情',
      'read', 'getImages', 'content', z.strictObject({ messageId: identifier }), readImages),
    'active-members': routeAction('GET /api/agent/active-members', 'qq_get_active_members', '列出最近发言的群成员',
      'identity', 'getActiveMembers', 'content', z.strictObject({ limit }), readActiveMembers),
    'group-members': routeAction('GET /api/agent/group-members', 'qq_get_group_members', '列出当前群内可读取的成员',
      'identity', 'getGroupMembers', 'roster', z.strictObject({ limit }), readGroupMembers),
    'self-image': routeAction('GET /api/agent/self-image', 'qq_get_self_image', '查看机器人自己的默认 Q 版形象图片',
      'identity', 'getSelfImage', 'session', z.strictObject({}), readSelfImage),
    feedback: routeAction('POST /api/agent/feedback', 'qq_report_feedback', '向控制台报告问题、异常或反馈',
      'read', 'feedback', 'session', z.strictObject({ message: z.string().trim().min(1), level: z.enum(['info', 'warning', 'error']).optional() }), reportFeedback),
  },
  script: { onInbound: recordInboundContext },
  plugin: { buildPromptHint: () => '用未读和最近消息定位可读内容，需要时按消息号取详情或图片。' },
});

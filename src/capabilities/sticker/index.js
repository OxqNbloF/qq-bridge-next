import { z } from 'zod';
import { defineCapability } from '../../runtime/define-capability.js';
import { collectSticker, getStickerImage, listStickers, noteSticker, remarkSticker, sendSticker } from './actions.js';

const stickerId = z.string().trim().min(1).describe('收藏表情的 ID、MD5 或图片 URL');
const optionalText = z.string().optional();
const reference = z.union([z.number(), z.string()]);

export default defineCapability({
  id: 'sticker',
  version: 1,
  requires: ['stickerEnabled', 'stickerStoreWritable', 'MAX_MEDIA_BYTES', 'MAX_MEDIA_PIXELS', 'MEDIA_FETCH_ALLOW_PORTS',
    'appendActivity', 'applyStickerNoteV2', 'cfg', 'collectStickerV2', 'getImageDimensions', 'getSocialV2State',
    'getStickerImageData', 'lastForcedAgentStickerSync', 'log', 'mimeFromBuffer', 'mimeFromUrl', 'resolveReplyTargetV2',
    'safeFetchBuffer', 'saveSocialV2State', 'scheduleReplyCheckV2', 'sendStickerV2', 'setStickerRemarkV2',
    'shouldBlockSilentReply', 'stickerEntries', 'stickerSyncedAt', 'syncStickerLibrary', 'toModelMedia'],
  enabled: (services) => services.stickerEnabled(),
  storeWritable: (services) => services.stickerStoreWritable,
  actions: {
    list: {
      toolName: 'qq_list_stickers', description: '按备注、笔记及标签搜索 QQ 收藏表情。',
      toolFlag: 'listStickers', memberSemantic: 'session',
      legacyRoutes: ['GET /api/agent/sticker-list', 'POST /api/agent/sticker-list'],
      inputSchema: z.strictObject({ query: optionalText, count: z.number().int().min(1).max(500).optional(), refresh: z.boolean().optional() }),
      execute: ({ services, convKey, agentCall }, input) => listStickers(services, convKey, input, { agentCall }),
    },
    image: {
      toolName: 'qq_get_sticker_image', description: '读取收藏表情的图像。',
      toolFlag: 'getStickerImage', memberSemantic: 'session',
      legacyRoutes: ['GET /api/agent/sticker-image'],
      inputSchema: z.strictObject({ stickerId }),
      execute: ({ services, convKey }, input) => getStickerImage(services, convKey, input),
    },
    send: {
      toolName: 'qq_send_sticker', description: '向当前会话发送一个收藏表情，可引用消息或在群聊中 @ 成员。',
      toolFlag: 'sendSticker', memberSemantic: 'respond',
      legacyRoutes: ['POST /api/agent/send-sticker'],
      inputSchema: z.strictObject({ stickerId, replyToMessageId: reference.optional(), atUserId: reference.optional() }),
      execute: ({ services, convKey, assertCurrent, agentCall }, input) => sendSticker(services, convKey, input, assertCurrent, { agentCall }),
    },
    collect: {
      toolName: 'qq_collect_sticker', description: '收藏当前会话中指定消息的表情或图片。',
      toolFlag: 'collectSticker', memberSemantic: 'derive', writesStore: true,
      legacyRoutes: ['POST /api/agent/collect-sticker'],
      inputSchema: z.strictObject({ messageId: reference, remark: optionalText }),
      available: (services) => services.cfg.socialV2?.sticker?.collect?.enabled !== false,
      execute: ({ services, convKey, assertCurrent, agentCall }, { messageId, remark }) =>
        collectSticker(services, convKey, { messageRef: String(messageId).trim(), remark }, assertCurrent, { agentCall }),
    },
    note: {
      toolName: 'qq_sticker_note', description: '更新当前会话对该表情的本地笔记、标签或用法。',
      toolFlag: 'stickerNote', memberSemantic: 'derive', writesStore: true,
      legacyRoutes: ['POST /api/agent/sticker-note'],
      inputSchema: z.strictObject({ stickerId, note: optionalText, tags: z.array(z.string()).optional(), usage: optionalText }),
      execute: ({ services, convKey, assertCurrent }, input) => noteSticker(services, convKey, input, assertCurrent),
    },
    remark: {
      toolName: 'qq_set_sticker_remark', description: '修改 QQ 收藏表情的官方备注。',
      toolFlag: 'setStickerRemark', memberSemantic: 'derive', writesStore: true,
      legacyRoutes: ['POST /api/agent/sticker-remark'],
      inputSchema: z.strictObject({ stickerId, remark: z.string() }),
      execute: ({ services, convKey, assertCurrent }, input) => remarkSticker(services, convKey, input, assertCurrent),
    },
  },
});

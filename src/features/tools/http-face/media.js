import { waitForMessages } from '../../../capabilities/wake-presence/actions.js';
import { readSelfImage } from '../../../capabilities/context-media/actions.js';
// 表情包、语音、等消息、发送检查这些网页接口
// 请求进来先用 rq 装着，要用外面的功能就通过 b
// 没匹配到就返回 ROUTE_NEXT，交给后面的路由接着找
// 登录和权限在 bridge.js 前面都查过了，这里不重复也不绕过
import { ROUTE_NEXT } from '../../../infra/http/route-next.js';
import { formatStickerList } from '../../../sticker-lib.js';
import { collectSticker, getStickerImage, listStickers, noteSticker, remarkSticker, sendSticker } from '../../../capabilities/sticker/actions.js';
import { listVoices, sendOperatorVoice, sendScopedVoice } from '../../../capabilities/voice/actions.js';

function replyAction(rq, { value, status }) {
  rq.sendJson(value, status);
}

// 做出处理表情包、语音和等消息的请求处理器
export function createToolMediaRoutes(b) {
  return async function toolMediaRoutes(rq) {
    // ── 表情包相关接口 ──
    if (rq.req.method === 'GET' && rq.url.pathname === '/api/agent/sticker-image') {
      if (!b.stickerEnabled()) { rq.sendJson({ ok: false, error: '表情包体系已关闭' }, 403); return; }
      const key = String(rq.url.searchParams.get('key') ?? '').trim();
      const stickerId = String(rq.url.searchParams.get('stickerId') ?? '').trim();
      if (!key || !stickerId) { rq.sendJson({ ok: false, error: 'key 和 stickerId 不能为空' }, 400); return; }
      if (rq.req.headers['x-agent-token'] && !b.agentTokenOk(key, rq.req.headers['x-agent-token'])) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
      if (rq.req.headers['x-agent-token'] && !b.v2SessionAllowed(key)) { rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
      if (rq.req.headers['x-agent-token'] && !b.v2ToolEnabled('getStickerImage')) { rq.sendJson({ ok: false, error: '工具未启用：qq_get_sticker_image' }, 403); return; }
      return replyAction(rq, await getStickerImage(b, key, { stickerId }));
    }
    if (rq.req.method === 'GET' && rq.url.pathname === '/api/agent/self-image') {
      return readSelfImage(b, rq);
    }
    if (rq.req.method === 'POST' && rq.url.pathname === '/api/agent/sticker-note') {
      if (!b.stickerEnabled()) { rq.sendJson({ ok: false, error: '表情包体系已关闭' }, 403); return; }
      const body = await rq.readBody();
      const key = String(body.key ?? '').trim();
      const stickerId = String(body.stickerId ?? '').trim();
      if (!key || !stickerId) { rq.sendJson({ ok: false, error: 'key 和 stickerId 不能为空' }, 400); return; }
      if (rq.req.headers['x-agent-token'] && !b.agentTokenOk(key, rq.req.headers['x-agent-token'])) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
      if (rq.req.headers['x-agent-token'] && !b.v2SessionAllowed(key)) { rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
      if (rq.req.headers['x-agent-token'] && !b.v2ToolEnabled('stickerNote')) { rq.sendJson({ ok: false, error: '工具未启用：qq_sticker_note' }, 403); return; }
      return replyAction(rq, await noteSticker(b, key, { ...body, stickerId }, rq.assertCurrent));
    }
    if (rq.req.method === 'POST' && rq.url.pathname === '/api/agent/sticker-remark') {
      if (!b.stickerEnabled()) { rq.sendJson({ ok: false, error: '表情包体系已关闭' }, 403); return; }
      const body = await rq.readBody();
      const key = String(body.key ?? '').trim();
      const stickerId = String(body.stickerId ?? '').trim();
      if (!key || !stickerId) { rq.sendJson({ ok: false, error: 'key 和 stickerId 不能为空' }, 400); return; }
      if (rq.req.headers['x-agent-token'] && !b.agentTokenOk(key, rq.req.headers['x-agent-token'])) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
      if (rq.req.headers['x-agent-token'] && !b.v2SessionAllowed(key)) { rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
      if (rq.req.headers['x-agent-token'] && !b.v2ToolEnabled('setStickerRemark')) { rq.sendJson({ ok: false, error: '工具未启用：qq_set_sticker_remark' }, 403); return; }
      return replyAction(rq, await remarkSticker(b, key, { stickerId, remark: body.remark }, rq.assertCurrent));
    }
    // ── 语音发送（人在命令行或控制台里发的） ──
    // 人可能不在任何聊天里，所以不要求 key，但白名单和频率限制照旧
    if (rq.req.method === 'POST' && rq.url.pathname === '/api/console/voice/send') {
      const body = await rq.readBody();
      return replyAction(rq, await sendOperatorVoice(b, String(body.target ?? body.key ?? '').trim(), body, rq.assertCurrent));
    }

    // ── 语音发送（AI 发的，只能发自己那个聊天） ──
    if (rq.req.method === 'POST' && rq.url.pathname === '/api/agent/send-voice') {
      const body = await rq.readBody();
      const token = String(body.token ?? rq.req.headers['x-agent-token'] ?? '').trim();
      const key = String(body.key ?? body.target ?? '').trim();
      const voice = b.voiceCfg();
      if (!voice.enabled) { rq.sendJson({ ok: false, error: '语音功能已关闭' }, 403); return; }
      if (!key) { rq.sendJson({ ok: false, error: 'key 不能为空（格式 group:群号 或 private:QQ号）' }, 400); return; }
      if (!rq.toolPolicy && b.modeForKey(key) !== 'reserved2') { rq.sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403); return; }
      if (!token) { rq.sendJson({ ok: false, error: 'reserved2 模式发送必须携带 agent token' }, 403); return; }
      if (!b.agentTokenOk(key, token)) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
      if (!b.v2ToolEnabled('sendVoice')) { rq.sendJson({ ok: false, error: '工具未启用：qq_send_voice' }, 403); return; }
      if (!b.v2SessionAllowed(key)) { rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
      if (b.shouldBlockSilentReply(key)) { rq.sendJson({ ok: false, error: '静默模式已开启，当前不允许发送' }, 403); return; }
      const keyMatch = /^(group|private):(\d+)$/.exec(key);
      if (!keyMatch) { rq.sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return; }
      const kind = keyMatch[1];
      const id = Number(keyMatch[2]);
      if (!Number.isFinite(id) || id <= 0 || !b.modeAllowed(key, kind, id, b.cfg, b.currentMode)) {
        rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return;
      }
      return replyAction(rq, await sendScopedVoice(b, key, body, rq.assertCurrent));
    }

    if (rq.req.method === 'POST' && rq.url.pathname === '/api/agent/send-sticker') {
      if (!b.stickerEnabled()) { rq.sendJson({ ok: false, error: '表情包体系已关闭' }, 403); return; }
      const body = await rq.readBody();
      const key = String(body.key ?? '').trim();
      const stickerId = String(body.stickerId ?? '').trim();
      const caption = String(body.message ?? body.caption ?? '').trim();
      const replyToMessageId = body.replyToMessageId;
      const atUserId = body.atUserId ?? null;
      if (!key || !stickerId) { rq.sendJson({ ok: false, error: 'key 和 stickerId 不能为空' }, 400); return; }
      // 仿真常识：表情消息只能是一张表情，不能在同一气泡里附带文字说明。
      if (caption) {
        rq.sendJson({ ok: false, error: '表情消息不能附带文字；请先用 qq_send_message / qq_reply 把想说的话作为单独气泡发送，再单独 qq_send_sticker 发表情' }, 400);
        return;
      }
      if (rq.req.headers['x-agent-token'] && !b.agentTokenOk(key, rq.req.headers['x-agent-token'])) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
      if (rq.req.headers['x-agent-token'] && !b.v2SessionAllowed(key)) { rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
      if (rq.req.headers['x-agent-token'] && !b.v2ToolEnabled('sendSticker')) { rq.sendJson({ ok: false, error: '工具未启用：qq_send_sticker' }, 403); return; }
      if (!rq.toolPolicy && b.modeForKey(key) !== 'reserved2') { rq.sendJson({ ok: false, error: '该接口仅 reserved2 或管理员私聊模式可用' }, 403); return; }
      if (!rq.req.headers['x-agent-token']) { rq.sendJson({ ok: false, error: '发送表情必须携带 agent token' }, 403); return; }
      const keyMatch = /^(group|private):(\d+)$/.exec(key);
      if (!keyMatch) { rq.sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return; }
      const kind = keyMatch[1];
      const id = Number(keyMatch[2]);
      if (!Number.isFinite(id) || id <= 0 || !b.modeAllowed(key, kind, id, b.cfg, b.currentMode)) {
        rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return;
      }
      return replyAction(rq, await sendSticker(b, key, { stickerId, replyToMessageId, atUserId }, rq.assertCurrent));
    }
    if (rq.req.method === 'POST' && rq.url.pathname === '/api/agent/collect-sticker') {
      if (!b.stickerEnabled()) { rq.sendJson({ ok: false, error: '表情包体系已关闭' }, 403); return; }
      const body = await rq.readBody();
      const key = String(body.key ?? '').trim();
      const messageRef = String(body.messageId ?? body.seq ?? '').trim();
      const remark = String(body.remark ?? '').trim();
      if (!key || !messageRef) { rq.sendJson({ ok: false, error: 'key 和 messageId/seq 不能为空' }, 400); return; }
      if (rq.req.headers['x-agent-token'] && !b.agentTokenOk(key, rq.req.headers['x-agent-token'])) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
      if (rq.req.headers['x-agent-token'] && !b.v2SessionAllowed(key)) { rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
      if (rq.req.headers['x-agent-token'] && !b.v2ToolEnabled('collectSticker')) { rq.sendJson({ ok: false, error: '工具未启用：qq_collect_sticker' }, 403); return; }
      const keyMatch = /^(group|private):(\d+)$/.exec(key);
      if (!keyMatch) { rq.sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return; }
      return replyAction(rq, await collectSticker(b, key, { messageRef, remark }, rq.assertCurrent));
    }
    // 语音库列表：AI 调用要带 key 并检查权限，人调用不用
    // 只返回文件名、大小和时长，不暴露电脑上的完整路径
    if (rq.req.method === 'GET' && (rq.url.pathname === '/api/agent/voices' || rq.url.pathname === '/api/console/voice/list')) {
      const key = String(rq.url.searchParams.get('key') ?? '').trim();
      const voice = b.voiceCfg();
      const agentCall = Boolean(rq.req.headers['x-agent-token']);
      // voice.enabled 只关 AI 这条道，控制台仍然能查看语音库
      if (agentCall && !voice.enabled) { rq.sendJson({ ok: false, error: '语音功能已关闭' }, 403); return; }
      if (agentCall && !key) { rq.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
      if (agentCall && !b.agentTokenOk(key, rq.req.headers['x-agent-token'])) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
      if (agentCall && !b.v2SessionAllowed(key)) { rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
      if (agentCall && !b.v2ToolEnabled('sendVoice')) { rq.sendJson({ ok: false, error: '工具未启用：qq_send_voice' }, 403); return; }
      return replyAction(rq, await listVoices(b, key, { probe: rq.url.searchParams.get('probe') !== '0' }, { agentCall }));
    }

    if (rq.req.method === 'GET' && rq.url.pathname === '/api/agent/sticker-list') {
      if (!b.stickerEnabled()) { rq.sendJson({ ok: false, error: '表情包体系已关闭' }, 403); return; }
      const key = String(rq.url.searchParams.get('key') ?? '').trim();
      const query = String(rq.url.searchParams.get('query') ?? '').trim();
      const maxCount = Math.max(1, Number(b.cfg.socialV2?.sticker?.maxListCount) || 100);
      const count = Math.min(500, Math.max(1, Math.min(Number(rq.url.searchParams.get('count')) || 48, maxCount)));
      if (!key) { rq.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
      if (rq.req.headers['x-agent-token'] && !b.agentTokenOk(key, rq.req.headers['x-agent-token'])) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
      if (rq.req.headers['x-agent-token'] && !b.v2SessionAllowed(key)) { rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
      if (rq.req.headers['x-agent-token'] && !b.v2ToolEnabled('listStickers')) { rq.sendJson({ ok: false, error: '工具未启用：qq_list_stickers' }, 403); return; }
      return replyAction(rq, await listStickers(b, key, { query, count }));
    }
    if (rq.req.method === 'POST' && rq.url.pathname === '/api/agent/sticker-list') {
      if (!b.stickerEnabled()) { rq.sendJson({ ok: false, error: '表情包体系已关闭' }, 403); return; }
      const body = await rq.readBody();
      const key = String(body.key ?? '').trim();
      const query = String(body.query ?? '').trim();
      const maxCount = Math.max(1, Number(b.cfg.socialV2?.sticker?.maxListCount) || 100);
      const count = Math.min(500, Math.max(1, Math.min(Number(body.count) || 48, maxCount)));
      const force = body.refresh === true;
      if (!key) { rq.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
      if (rq.req.headers['x-agent-token'] && !b.agentTokenOk(key, rq.req.headers['x-agent-token'])) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
      if (rq.req.headers['x-agent-token'] && !b.v2SessionAllowed(key)) { rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
      if (rq.req.headers['x-agent-token'] && !b.v2ToolEnabled('listStickers')) { rq.sendJson({ ok: false, error: '工具未启用：qq_list_stickers' }, 403); return; }
      return replyAction(rq, await listStickers(b, key, { query, count, refresh: force }));
    }
    // 管理端表情库接口（控制台）
    if (rq.req.method === 'GET' && rq.url.pathname === '/api/console/stickers') {
      const query = String(rq.url.searchParams.get('query') ?? '').trim();
      const maxCount = Math.max(1, Number(b.cfg.socialV2?.sticker?.maxListCount) || 100);
      const count = Math.min(500, Math.max(1, Math.min(Number(rq.url.searchParams.get('count')) || 48, maxCount)));
      // 读取不会顺便刷新，要刷新请用 POST /api/console/stickers/sync
      try {
        const synced = await b.syncStickerLibrary(false);
        const list = formatStickerList(synced?.entries ?? b.stickerEntries, query, count);
        rq.sendJson({ ok: true, ...list, syncedAt: synced?.syncedAt ?? b.stickerSyncedAt, fromCache: synced?.fromCache ?? false, writable: b.stickerStoreWritable });
      } catch (error) {
        rq.sendJson({ ok: false, error: `获取表情失败：${error?.message ?? error}` }, 500);
      }
      return;
    }
    if (rq.req.method === 'POST' && rq.url.pathname === '/api/console/stickers/sync') {
      try {
        const synced = await b.syncStickerLibrary(true);
        rq.sendJson({ ok: true, total: synced?.entries?.length ?? b.stickerEntries.length, syncedAt: synced?.syncedAt ?? b.stickerSyncedAt });
      } catch (error) {
        rq.sendJson({ ok: false, error: `同步表情失败：${error?.message ?? error}` }, 500);
      }
      return;
    }
    if (rq.req.method === 'POST' && rq.url.pathname === '/api/console/stickers/note') {
      const body = await rq.readBody();
      const stickerId = String(body.stickerId ?? '').trim();
      const note = body.note !== undefined && body.note !== null ? String(body.note).trim().slice(0, 200) : undefined;
      const tags = body.tags !== undefined && body.tags !== null ? (Array.isArray(body.tags) ? body.tags.map(String).map((s) => s.trim()).filter(Boolean).slice(0, 20) : []) : undefined;
      const usage = body.usage !== undefined && body.usage !== null ? String(body.usage).trim().slice(0, 200) : undefined;
      if (!stickerId) { rq.sendJson({ ok: false, error: 'stickerId 不能为空' }, 400); return; }
      const entry = b.applyStickerNoteV2(stickerId, note, tags, usage);
      if (!entry) { rq.sendJson({ ok: false, error: `找不到表情 ${stickerId}` }, 404); return; }
      rq.sendJson({ ok: true, sticker: entry });
      return;
    }
    if (rq.req.method === 'POST' && rq.url.pathname === '/api/console/stickers/remark') {
      const body = await rq.readBody();
      const stickerId = String(body.stickerId ?? '').trim();
      if (!stickerId) { rq.sendJson({ ok: false, error: 'stickerId 不能为空' }, 400); return; }
      try {
        const entry = await b.setStickerRemarkV2(stickerId, String(body.remark ?? ''));
        rq.sendJson({ ok: true, sticker: entry });
      } catch (error) {
        rq.sendJson({ ok: false, error: `修改备注失败：${error?.message ?? error}` }, 500);
      }
      return;
    }
    if (rq.req.method === 'POST' && rq.url.pathname === '/api/agent/wait') {
      return waitForMessages(b, rq);
    }
    if (rq.req.method === 'POST' && rq.url.pathname === '/api/agent/check-send') {
      const body = await rq.readBody();
      const key = String(body.key ?? '').trim();
      const tool = String(body.tool ?? '').trim();
      const token = String(body.token ?? '').trim();
      if (!key || !tool || !token) {
        rq.sendJson({ ok: false, error: 'key/tool/token 不能为空' }, 400);
        return;
      }
      if (!b.agentTokenOk(key, token)) {
        rq.sendJson({ ok: false, error: 'agent token 无效' }, 403);
        return;
      }
      if (!b.v2SessionAllowed(key)) {
        rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return;
      }
      const flagMap = { sendGroup: 'sendGroup', sendPrivate: 'sendPrivate', reply: 'reply' };
      const flag = flagMap[tool];
      if (!flag) {
        rq.sendJson({ ok: false, error: 'tool 必须是 sendGroup/sendPrivate/reply' }, 400);
        return;
      }
      if (!b.v2ToolEnabled(flag)) {
        rq.sendJson({ ok: false, error: `工具未启用：qq_${tool === 'sendGroup' ? 'send_group_message' : tool === 'sendPrivate' ? 'send_private_message' : 'reply'}` }, 403);
        return;
      }
      rq.sendJson({ ok: true, key, tool });
      return;
    }
    return ROUTE_NEXT;
  };
}

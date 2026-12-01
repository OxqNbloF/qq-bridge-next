import { truncateText } from '../../md-to-plain.js';
import { stickerForScope, formatStickerList } from '../../sticker-lib.js';
import { actionReply as reply } from '../../runtime/define-capability.js';

export async function getStickerImage(b, key, { stickerId }) {
  try {
    const entry = stickerForScope(await b.getStickerImageData(stickerId), key);
    const fetched = await b.safeFetchBuffer(entry.url, b.MAX_MEDIA_BYTES, { allowPorts: b.MEDIA_FETCH_ALLOW_PORTS });
    const dims = b.getImageDimensions(fetched.buffer);
    if (dims && dims.width * dims.height > b.MAX_MEDIA_PIXELS) {
      return reply({ ok: false, error: `表情图片像素超限（${dims.width}x${dims.height}），已拒绝` }, 400);
    }
    const mimeType = b.mimeFromBuffer(fetched.buffer) || b.mimeFromUrl(entry.url);
    const prep = await b.toModelMedia(fetched.buffer, mimeType, `收藏表情 ${entry.id}`);
    if (!prep.ok) {
      return reply({ ok: false, error: `表情图片无法提供给模型：${prep.error}` }, 413);
    }
    return reply({
      ok: true,
      key,
      sticker: {
        id: entry.id,
        desc: entry.desc || '',
        localNote: entry.localNote || '',
        tags: entry.tags || [],
        url: entry.url,
        md5: entry.md5
      },
      image: { mimeType: prep.mimeType, data: prep.buffer.toString('base64') },
      ...(prep.note ? { note: prep.note } : {})
    });
  } catch (error) {
    return reply({ ok: false, error: `获取表情图片失败：${error?.message ?? error}` }, 500);
  }
}

export async function noteSticker(b, key, body, assertCurrent) {
  const { stickerId } = body;
  assertCurrent?.();
  const note = body.note !== undefined && body.note !== null ? String(body.note).trim().slice(0, 200) : undefined;
  const tags = body.tags !== undefined && body.tags !== null ? (Array.isArray(body.tags) ? body.tags.map(String).map((s) => s.trim()).filter(Boolean).slice(0, 20) : []) : undefined;
  const usage = body.usage !== undefined && body.usage !== null ? String(body.usage).trim().slice(0, 200) : undefined;
  const entry = b.applyStickerNoteV2(stickerId, note, tags, usage, key);
  if (!entry) { return reply({ ok: false, error: `找不到表情 ${stickerId}` }, 404); }
  b.log(`[sticker] 更新表情本地认知 ${key}: ${entry.id}`);
  return reply({ ok: true, key, sticker: stickerForScope(entry, key) });
}

export async function remarkSticker(b, key, { stickerId, remark }, assertCurrent) {
  try {
    const entry = await b.setStickerRemarkV2(stickerId, String(remark ?? ''), assertCurrent);
    b.log(`[sticker] 修改 QQ 收藏表情备注 ${key}: ${entry.id} -> ${entry.desc}`);
    return reply({ ok: true, key, sticker: stickerForScope(entry, key) });
  } catch (error) {
    return reply({ ok: false, error: `修改备注失败：${error?.message ?? error}` }, error?.statusCode ?? 500);
  }
}

export async function sendSticker(b, key, { stickerId, replyToMessageId, atUserId }, assertCurrent, { agentCall = true } = {}) {
  const [kind, rawId] = key.split(':');
  const id = Number(rawId);
  if (kind === 'private' && atUserId) { return reply({ ok: false, error: '私聊不需要 @' }, 400); }
  if (agentCall && b.shouldBlockSilentReply(key)) { return reply({ ok: false, error: '静默模式已开启，当前不允许发送' }, 403); }
  if (replyToMessageId !== undefined && replyToMessageId !== null && String(replyToMessageId).trim() !== '' && !/^-?[1-9]\d*$/.test(String(replyToMessageId).trim())) {
    return reply({ ok: false, error: 'replyToMessageId 必须是非零整数（消息 id 可能为负数）' }, 400);
  }
  let quotedInfo = null;
  let actualReplyToMessageId = replyToMessageId;
  if (replyToMessageId !== undefined && replyToMessageId !== null && String(replyToMessageId).trim() !== '') {
    const stForReply = b.getSocialV2State(key);
    const resolved = await b.resolveReplyTargetV2(stForReply, kind, id, String(replyToMessageId).trim());
    if (!resolved) {
      return reply({ ok: false, error: '无法解析被引用消息，请确认 message id 正确且属于当前会话（可用 qq_get_message_detail 查看）' }, 400);
    }
    quotedInfo = resolved.info;
    actualReplyToMessageId = resolved.messageId;
  }
  assertCurrent?.();
  const sendCfg = b.cfg.socialV2?.send ?? {};
  const now = Date.now();
  try {
    const st = b.getSocialV2State(key);
    const maxPerMinute = Number(sendCfg.maxSendPerMinute) || 0;
    const maxPerHour = Number(sendCfg.maxSendPerHour) || 0;
    const recentMinute = (st.sendTimes || []).filter((t) => now - t < 60000).length;
    const recentHour = (st.sendTimes || []).filter((t) => now - t < 3600000).length;
    if ((maxPerMinute > 0 && recentMinute + 1 > maxPerMinute) || (maxPerHour > 0 && recentHour + 1 > maxPerHour)) {
      return reply({ ok: false, error: '发送频率超限，请稍后再试' }, 429);
    }
    st.sendTimes.push(now);
    if (st.sendTimes.length > 500) st.sendTimes = st.sendTimes.slice(-500);
    const sent = await b.sendStickerV2(key, stickerId, {
      replyToMessageId: actualReplyToMessageId,
      atUserId,
      assertCurrent,
      agentCall
    });
    if (!agentCall) return reply({ ok: true, key, sticker: sent.entry, sent: 1, failed: 0, quoted: quotedInfo });
    // 记录到二代会话的 recentMessages，让 AI 知道自己发过这个表情
    const label = sent.entry?.desc || sent.entry?.localNote || '表情包';
    const text = `[表情包:${label}]`;
    st.recentMessages.push({
      messageId: sent.messageId ? String(sent.messageId) : null,
      sender: '我',
      text: truncateText(text, 200),
      plain: truncateText(text, 200),
      quoteTargetIsSelf: false,
      isOwner: false,
      ownerLabel: '',
      isSelf: true,
      media: [],
      hasMedia: false,
      forwardIds: [],
      hasForward: false,
      sticker: { id: sent.entry?.id || stickerId, desc: sent.entry?.desc || '', localNote: sent.entry?.localNote || '' },
      time: Date.now()
    });
    const recentLimit = Number(b.cfg.socialV2?.context?.recentLimit) || 100;
    if (st.recentMessages.length > recentLimit) st.recentMessages.splice(0, st.recentMessages.length - recentLimit);
    st.lastAiReplyAt = now;
    st.lastActionAt = now;
    st.wakeConfig.noActionCount = 0;
    st.preSleepWaitSatisfiedAt = 0;
    st.preSleepWaitObservedAt = 0;
    st.preSleepWaitAccumMs = 0;
    b.saveSocialV2State();
    b.scheduleReplyCheckV2(key);
    b.log(`[sticker] 工具发送表情 ${key}: ${sent.entry?.id || stickerId}`);
    b.appendActivity(`${key} [sticker] 工具发送表情：${label}`);
    return reply({ ok: true, key, sticker: sent.entry, sent: 1, failed: 0, quoted: quotedInfo });
  } catch (error) {
    const st = b.getSocialV2State(key);
    const idx = st.sendTimes.indexOf(now);
    if (idx >= 0) st.sendTimes.splice(idx, 1);
    if (st.sendTimes.length > 500) st.sendTimes = st.sendTimes.slice(-500);
    b.saveSocialV2State();
    b.log(`[sticker] 工具发送表情失败 ${key}: ${error?.message ?? error}`);
    return reply({ ok: false, error: `发送表情失败：${error?.message ?? error}` }, error?.statusCode ?? 500);
  }
}

export async function collectSticker(b, key, { messageRef, remark }, assertCurrent, { agentCall = true } = {}) {
  assertCurrent?.();
  const st = b.getSocialV2State(key);
  const collectCfg = b.cfg.socialV2?.sticker?.collect ?? {};
  if (collectCfg.enabled === false) { return reply({ ok: false, error: 'AI 收藏表情功能已关闭' }, 403); }
  const now = Date.now();
  const maxPerMinute = Math.max(0, Number(collectCfg.maxPerMinute) || 0);
  const maxPerHour = Math.max(0, Number(collectCfg.maxPerHour) || 0);
  const recentMinute = (st.stickerCollectTimes || []).filter((t) => now - t < 60000).length;
  const recentHour = (st.stickerCollectTimes || []).filter((t) => now - t < 3600000).length;
  if ((maxPerMinute > 0 && recentMinute + 1 > maxPerMinute) || (maxPerHour > 0 && recentHour + 1 > maxPerHour)) {
    return reply({ ok: false, error: '收藏表情太频繁了，请过一会儿再偷图' }, 429);
  }
  // 先把次数占上，免得同时点很多下绕过限制；失败再退回来
  st.stickerCollectTimes = st.stickerCollectTimes || [];
  st.stickerCollectTimes.push(now);
  if (st.stickerCollectTimes.length > 500) st.stickerCollectTimes = st.stickerCollectTimes.slice(-500);
  try {
    const result = await b.collectStickerV2(key, messageRef, remark, { assertCurrent, agentCall });
    b.saveSocialV2State();
    b.log(`[sticker] AI 收藏表情 ${key}: ${result.emojiId}${result.remark ? '（备注：' + result.remark + '）' : ''}`);
    b.appendActivity(`${key} [sticker] AI 收藏表情：${result.remark || result.emojiId}`);
    return reply({ ok: true, key, sticker: result.entry, emojiId: result.emojiId, remark: result.remark });
  } catch (error) {
    const idx = st.stickerCollectTimes.indexOf(now);
    if (idx >= 0) st.stickerCollectTimes.splice(idx, 1);
    if (st.stickerCollectTimes.length > 500) st.stickerCollectTimes = st.stickerCollectTimes.slice(-500);
    b.saveSocialV2State();
    b.log(`[sticker] AI 收藏表情失败 ${key}: ${error?.message ?? error}`);
    return reply({ ok: false, error: `收藏表情失败：${error?.message ?? error}` }, error?.statusCode ?? 500);
  }
}

export async function listStickers(b, key, { query = '', count = 48, refresh = false }, { agentCall = true } = {}) {
  const maxCount = Math.max(1, Number(b.cfg.socialV2?.sticker?.maxListCount) || 100);
  count = Math.min(500, Math.max(1, Math.min(count, maxCount)));
  let force = refresh;
  // AI 强制刷新加最小间隔，避免反复调用 OneBot 表情接口造成限频/负载。
  if (agentCall && force) {
    const now = Date.now();
    if (now - b.lastForcedAgentStickerSync < 10000) force = false;
    else b.lastForcedAgentStickerSync = now;
  }
  try {
    const synced = await b.syncStickerLibrary(force);
    const list = formatStickerList(synced?.entries ?? b.stickerEntries, query, count, key);
    return reply({ ok: true, key, ...list, syncedAt: synced?.syncedAt ?? b.stickerSyncedAt, fromCache: synced?.fromCache ?? false });
  } catch (error) {
    return reply({ ok: false, error: `获取表情列表失败：${error?.message ?? error}` }, 500);
  }
}

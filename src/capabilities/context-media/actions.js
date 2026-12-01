import fs from 'node:fs';
import path from 'node:path';
import { modelMemberVisible, modelMessageVisible } from '../../gate/model-visibility.js';
import { canonicalV2Key } from '../../policy/access.js';
import { rememberModelSources } from '../../memory/model-sources.js';
import { formatForwardResponse } from '../../forward.js';
import { truncateText } from '../../md-to-plain.js';
import { conversationGate } from '../../gate/decide.js';
import { capabilityModeAllows, resolveProfile } from '../../runtime/profile-resolver.js';
import { buildStickerContext, buildStickerStrategyHint } from '../../sticker-lib.js';

const TOOL_CAPABILITY_BY_FLAG = Object.freeze({
  getPrompt: 'context-media',
  socialState: 'context-media',
  waitMessages: 'wake-presence',
  setWakeConfig: 'wake-presence',
  markRead: 'wake-presence',
  getUnread: 'context-media',
  getRecent: 'context-media',
  getMyRecent: 'context-media',
  getMessageDetail: 'context-media',
  getActiveMembers: 'context-media',
  getGroupMembers: 'context-media',
  getImages: 'context-media',
  getForwardMsg: 'context-media',
  getSelfImage: 'context-media',
  feedback: 'context-media',
  sendGroup: 'messaging',
  sendPrivate: 'messaging',
  reply: 'messaging',
  sendBurst: 'messaging',
  sendMessage: 'messaging',
  sendPoke: 'interaction',
  memory: 'memory',
  listStickers: 'sticker',
  getStickerImage: 'sticker',
  sendSticker: 'sticker',
  setStickerRemark: 'sticker',
  stickerNote: 'sticker',
  collectSticker: 'sticker',
  sendVoice: 'voice',
});

const forwardOrigins = new WeakMap();
const originsFor = st => {
  if (!forwardOrigins.has(st)) forwardOrigins.set(st, new Map());
  return forwardOrigins.get(st);
};

function rememberOrigin(st, handle, sources) {
  const origins = originsFor(st);
  origins.set(handle, sources.map(({ userId, isSelf, noContext, sourceQqs }) => ({ userId, isSelf, noContext, sourceQqs: Array.isArray(sourceQqs) ? [...sourceQqs] : [] })));
  while (origins.size > 2000) origins.delete(origins.keys().next().value);
}

function assertForwardVisible(b, key, sources) {
  if (!sources.some(message => modelMessageVisible(b, key, message))) {
    throw Object.assign(new Error('成员策略不允许读取转发来源'), { statusCode: 403 });
  }
}

export async function readUnread(b, rq) {
  const key = String(rq.url.searchParams.get('key') ?? '').trim();
  const limit = Math.min(100, Math.max(1, Number(rq.url.searchParams.get('limit')) || 30));
  if (!key) { rq.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
  if (rq.req.headers['x-agent-token'] && !b.agentTokenOk(key, rq.req.headers['x-agent-token'])) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2SessionAllowed(key)) { rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2ToolEnabled('getUnread')) { rq.sendJson({ ok: false, error: '工具未启用：qq_get_unread_messages' }, 403); return; }
  const afterRaw = rq.url.searchParams.get('afterSeq');
  const afterSeq = afterRaw === null ? null : Number(afterRaw);
  if (afterRaw !== null && (!/^\d+$/.test(afterRaw) || !Number.isSafeInteger(afterSeq) || afterSeq < 0)) {
    rq.sendJson({ ok: false, error: 'afterSeq 必须是非负安全整数；从最早未读开始请传 0' }, 400);
    return;
  }
  const st = b.getSocialV2State(key);
  const isAgent = rq.namespace === 'agent' || Boolean(rq.req.headers['x-agent-token'] || rq.req.headers['x-agent-call']);
  const pool = isAgent ? st.unread.filter((m) => modelMessageVisible(b, key, m)) : st.unread;
  const messages = afterSeq === null ? pool.slice(-limit)
    : pool.filter((m) => Number.isSafeInteger(m.seq) && m.seq > afterSeq).slice(0, limit);
  const readThroughSeq = isAgent ? b.noteModelMessagesV2(st, messages) : b.readThroughSeqV2(st);
  rq.sendJson({ ok: true, key, unreadCount: pool.length, messages, readThroughSeq });
}

export async function readRecent(b, rq) {
  const key = String(rq.url.searchParams.get('key') ?? '').trim();
  const limit = Math.min(100, Math.max(1, Number(rq.url.searchParams.get('limit')) || 20));
  const offset = Math.max(0, Number(rq.url.searchParams.get('offset')) || 0);
  if (!key) { rq.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
  if (rq.req.headers['x-agent-token'] && !b.agentTokenOk(key, rq.req.headers['x-agent-token'])) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2SessionAllowed(key)) { rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2ToolEnabled('getRecent')) { rq.sendJson({ ok: false, error: '工具未启用：qq_get_recent_messages' }, 403); return; }
  const st = b.getSocialV2State(key);
  const pool = rq.req.headers['x-agent-token'] ? st.recentMessages.filter((m) => modelMessageVisible(b, key, m)) : st.recentMessages;
  const start = Math.max(0, pool.length - offset - limit);
  const end = Math.max(0, pool.length - offset);
  const messages = pool.slice(start, end);
  const readThroughSeq = rq.req.headers['x-agent-token'] ? b.noteModelMessagesV2(st, messages) : b.readThroughSeqV2(st);
  rq.sendJson({ ok: true, key, messages, readThroughSeq });
}

export async function readImages(b, rq) {
  const key = String(rq.url.searchParams.get('key') ?? '').trim();
  const messageId = String(rq.url.searchParams.get('messageId') ?? '').trim();
  const agentToken = rq.req.headers['x-agent-token'];
  const keyMatch = /^(group|private):(\d+)$/.exec(key);
  if (!keyMatch) { rq.sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return; }
  if (!messageId) { rq.sendJson({ ok: false, error: 'messageId 不能为空' }, 400); return; }
  if (!rq.convKey && b.modeForKey(key) === 'reserved2' && !agentToken) {
    rq.sendJson({ ok: false, error: 'reserved2 模式读取图片必须携带 agent token' }, 403);
    return;
  }
  if (!rq.convKey && !rq.toolPolicy && ['chat', 'reserved'].includes(b.modeForKey(key) ?? b.currentMode)) {
    rq.sendJson({ ok: false, error: '一代 chat/reserved 模式图片已自动内联，按需图片工具仅 reserved2 模式可用' }, 403);
    return;
  }
  if (agentToken && !b.agentTokenOk(key, agentToken)) {
    rq.sendJson({ ok: false, error: 'agent token 无效' }, 403);
    return;
  }
  const kind = keyMatch[1];
  const id = Number(keyMatch[2]);
  if (!Number.isFinite(id) || id <= 0 || !b.modeAllowed(key, kind, id, b.cfg, b.currentMode)) {
    rq.sendJson({ ok: false, error: '当前模式不允许读取该会话' }, 403);
    return;
  }
  if (agentToken && !b.v2ToolEnabled('getImages')) {
    rq.sendJson({ ok: false, error: '工具未启用：qq_get_message_images' }, 403);
    return;
  }
  if (!agentToken && b.modeForKey(key) === 'closed-agent' && !b.v2ToolEnabled('getImages')) {
    rq.sendJson({ ok: false, error: '工具未启用：qq_get_message_images' }, 403);
    return;
  }
  const isAgent = rq.namespace === 'agent' || Boolean(agentToken || rq.req.headers['x-agent-call']);
  const st = b.getSocialV2State(key);
  const epoch = b.conversationEpoch?.(key);
  const mode = b.modeForKey(key);
  const findSource = () => [...(st.recentMessages ?? []), ...(st.unread ?? []),
    ...(b.social?.recentMessages?.get(key) ?? [])].find(m => m &&
      (String(m.messageId ?? '') === messageId || String(m.seq ?? '') === messageId));
  const source = findSource();
  if (isAgent && ((source && !modelMessageVisible(b, key, source)) || !source)) {
    rq.sendJson({ ok: false, error: '成员策略不允许读取图片来源或来源已不在可验证窗口内' }, 403);
    return;
  }
  const media = b.findMessageMedia(key, messageId);
  if (!media.length) {
    rq.sendJson({ ok: true, messageId, media: [], images: [], note: '该消息没有可读取的图片/表情元数据' });
    return;
  }
  try {
    const images = await b.fetchMediaData(media);
    const currentSource = findSource();
    if (b.getSocialV2State(key) !== st || epoch !== b.conversationEpoch?.(key) ||
        mode !== b.modeForKey(key) ||
        !b.modeAllowed(key, kind, id, b.cfg, b.currentMode) ||
        (agentToken && (!b.agentTokenOk(key, agentToken) || !b.v2ToolEnabled('getImages') ||
          (b.modeForKey(key) === 'reserved2' && (b.socialV2.paused || b.cfg.socialV2?.enabled === false)))) ||
        (isAgent && ((source && !modelMessageVisible(b, key, source)) ||
          (currentSource && !modelMessageVisible(b, key, currentSource)) || !currentSource))) {
      rq.sendJson({ ok: false, error: '等待期间图片来源已不可读取，请重新读取会话' }, 403);
      return;
    }
    rq.assertCurrent?.();
    if (isAgent) rememberModelSources(b, key, [source, currentSource]);
    rq.sendJson({ ok: true, messageId, media, images });
  } catch (error) {
    b.log(`图片查询失败 ${key} ${messageId}: ${error?.message ?? error}`);
    rq.sendJson({ ok: false, error: `图片查询失败：${error?.message ?? error}` }, 500);
  }
}

export async function readMyRecent(b, rq) {
  const key = String(rq.url.searchParams.get('key') ?? '').trim();
  const limit = Math.min(50, Math.max(1, Number(rq.url.searchParams.get('limit')) || 10));
  if (!key) { rq.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
  if (rq.req.headers['x-agent-token'] && !b.agentTokenOk(key, rq.req.headers['x-agent-token'])) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2SessionAllowed(key)) { rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2ToolEnabled('getMyRecent')) { rq.sendJson({ ok: false, error: '工具未启用：qq_get_my_recent_messages' }, 403); return; }
  const st = b.getSocialV2State(key);
  const mine = st.recentMessages.filter((m) => m.isSelf).slice(-limit);
  rq.sendJson({ ok: true, key, messages: mine, readThroughSeq: b.readThroughSeqV2(st) });
}

export async function readMessageDetail(b, rq) {
  const key = String(rq.url.searchParams.get('key') ?? '').trim();
  const messageId = String(rq.url.searchParams.get('messageId') ?? '').trim();
  if (!key || !messageId) { rq.sendJson({ ok: false, error: 'key 和 messageId 不能为空' }, 400); return; }
  if (rq.req.headers['x-agent-token'] && !b.agentTokenOk(key, rq.req.headers['x-agent-token'])) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2SessionAllowed(key)) { rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2ToolEnabled('getMessageDetail')) { rq.sendJson({ ok: false, error: '工具未启用：qq_get_message_detail' }, 403); return; }
  const keyMatch = /^(group|private):(\d+)$/.exec(key);
  if (!keyMatch) { rq.sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return; }
  const kind = keyMatch[1];
  const id = Number(keyMatch[2]);
  try {
    const st = b.getSocialV2State(key);
    const found = [...(st.recentMessages || []), ...(st.unread || [])].find((m) => m && (String(m.seq) === messageId || (m.messageId && String(m.messageId) === messageId)));
    const assertReadable = (message) => {
      if (!rq.req.headers['x-agent-token'] || !message) return;
      const deny = () => { throw Object.assign(new Error('成员策略不允许读取消息详情'), { statusCode: 403 }); };
      if (!modelMessageVisible(b, key, message)) deny();
      const isSelf = message.isSelf || (b.selfUserId && String(message.userId ?? '') === String(b.selfUserId));
      if (isSelf) return;
      const decision = b.gateDecide({ kind, id, qq: message.userId ?? (kind === 'private' ? String(id) : undefined) });
      if (!decision.allowed || !decision.flags.context) deny();
      if (!decision.flags.memory && ![...(st.recentMessages || []), ...(st.unread || [])].some((m) =>
        m && String(m.userId) === String(message.userId) && (String(m.seq) === messageId || String(m.messageId) === messageId))) deny();
    };
    assertReadable(found);
    const forwardFields = found ? {
      forwardIds: Array.isArray(found.forwardIds) ? found.forwardIds : [],
      hasForward: !!found.hasForward
    } : {};
    let info = null;
    if (found && found.messageId && String(found.messageId) !== messageId) {
      info = {
        sender: String(found.sender || ''),
        text: String(found.text || found.plain || '').slice(0, 200),
        userId: found.userId ? String(found.userId) : null,
        messageId: String(found.messageId),
        seq: found.seq
      };
    } else {
      info = await b.resolveReplyInfo(kind, id, messageId);
      if (!info && found) {
        info = {
          sender: String(found.sender || ''),
          text: String(found.text || found.plain || '').slice(0, 200),
          userId: found.userId ? String(found.userId) : null,
          messageId: found.messageId ? String(found.messageId) : null,
          seq: found.seq
        };
      }
    }
    rq.assertCurrent?.();
    assertReadable(found);
    assertReadable(info);
    if (info && found) Object.assign(info, forwardFields);
    if (info) info.textTruncated = String(info.text ?? '').length >= 200;
    rq.sendJson({ ok: true, key, messageId, info });
  } catch (error) {
    rq.sendJson({ ok: false, error: `获取消息详情失败：${error?.message ?? error}` }, error?.statusCode ?? 500);
  }
}

export async function readForward(b, rq) {
  const key = String(rq.url.searchParams.get('key') ?? '').trim();
  const id = String(rq.url.searchParams.get('id') ?? '').trim();
  const agentToken = rq.req.headers['x-agent-token'];
  const keyMatch = /^(group|private):(\d+)$/.exec(key);
  if (!keyMatch) { rq.sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return; }
  if (!id) { rq.sendJson({ ok: false, error: 'id 不能为空' }, 400); return; }
  if (!rq.convKey && !rq.toolPolicy && b.modeForKey(key) !== 'reserved2') {
    rq.sendJson({ ok: false, error: '合并转发查看仅 reserved2 模式可用' }, 403);
    return;
  }
  if (!rq.convKey && !agentToken) {
    rq.sendJson({ ok: false, error: 'reserved2 模式读取合并转发必须携带 agent token' }, 403);
    return;
  }
  if (agentToken && !b.agentTokenOk(key, agentToken)) {
    rq.sendJson({ ok: false, error: 'agent token 无效' }, 403);
    return;
  }
  const kind = keyMatch[1];
  const num = Number(keyMatch[2]);
  if (!Number.isFinite(num) || num <= 0 || !b.modeAllowed(key, kind, num, b.cfg, b.currentMode)) {
    rq.sendJson({ ok: false, error: '当前模式不允许读取该会话' }, 403);
    return;
  }
  const isAgent = rq.namespace === 'agent' || Boolean(agentToken || rq.req.headers['x-agent-call']);
  if (isAgent && !b.v2ToolEnabled('getForwardMsg')) {
    rq.sendJson({ ok: false, error: '工具未启用：qq_get_forward_msg' }, 403);
    return;
  }
  const st = b.getSocialV2State(key);
  const seenInRecent = (st?.recentMessages || []).some((m) => Array.isArray(m?.forwardIds) && m.forwardIds.includes(id));
  const seenInUnread = (st?.unread || []).some((m) => Array.isArray(m?.forwardIds) && m.forwardIds.includes(id));
  const seenInMemory = b.seenForwardIds.get(key)?.has(id) === true;
  if (!seenInRecent && !seenInUnread && !seenInMemory) {
    rq.sendJson({ ok: false, error: '该转发消息 id 不在当前会话可见范围内，拒绝读取' }, 404);
    return;
  }
  const roots = [...(st.recentMessages ?? []), ...(st.unread ?? [])]
    .filter(message => message?.forwardIds?.includes(id));
  const sources = roots.length ? roots : originsFor(st).get(`forward:${id}`) ?? [];
  try {
    if (isAgent) assertForwardVisible(b, key, sources);
    const data = await b.bot.raw('get_forward_msg', { id });
    rq.assertCurrent?.();
    if (isAgent) assertForwardVisible(b, key, sources);
    const formatted = formatForwardResponse(data);
    const remember = (fid) => {
      if (!fid) return;
      let set = b.seenForwardIds.get(key);
      if (!set) {
        set = new Set();
        b.seenForwardIds.set(key, set);
      }
      set.add(fid);
      rememberOrigin(st, `forward:${fid}`, sources);
      if (set.size > 1000) {
        for (const old of set) {
          set.delete(old);
          if (set.size <= 1000) break;
        }
      }
    };
    for (const m of formatted.messages || []) {
      for (const fid of m.nestedForwardIds || []) remember(fid);
    }
    const nestedPreviews = [];
    const nestedIds = [];
    const seenNested = new Set();
    for (const m of formatted.messages || []) {
      for (const fid of m.nestedForwardIds || []) {
        if (!seenNested.has(fid) && nestedIds.length < 5) {
          seenNested.add(fid);
          nestedIds.push(fid);
        }
      }
    }
    for (const fid of nestedIds) {
      try {
        const ndata = await b.bot.raw('get_forward_msg', { id: fid });
        rq.assertCurrent?.();
        if (isAgent) assertForwardVisible(b, key, sources);
        const nfmt = formatForwardResponse(ndata, { maxMessages: 3, maxCharsPerMessage: 120 });
        for (const nm of nfmt.messages || []) {
          for (const nfid of nm.nestedForwardIds || []) remember(nfid);
        }
        nestedPreviews.push({ id: fid, ...nfmt });
      } catch (error) {
        b.log(`嵌套转发预览失败 ${key} ${fid}:`, error?.message ?? error);
        nestedPreviews.push({ id: fid, error: '嵌套转发读取失败' });
      }
    }
    if (isAgent) assertForwardVisible(b, key, sources);
    rq.assertCurrent?.();
    b.rememberForwardMedia(key, formatted.messages || []);
    for (const message of formatted.messages || []) for (const media of message.media || []) {
      const ref = b.forwardMediaKey(media);
      if (ref) rememberOrigin(st, `media:${ref}`, sources);
    }
    rq.sendJson({ ok: true, key, id, ...formatted, nestedPreviews });
  } catch (error) {
    b.log(`合并转发查询失败 ${key} ${id}: ${error?.message ?? error}`);
    rq.sendJson({ ok: false, error: `合并转发查询失败：${error?.message ?? error}` }, error?.statusCode ?? 500);
  }
}

export async function readForwardMedia(b, rq) {
  const body = await rq.readBody();
  const key = String(body.key ?? '').trim();
  const requestedMedia = Array.isArray(body.media) ? body.media : [];
  if (!key) { rq.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
  if (rq.req.headers['x-agent-token'] && !b.agentTokenOk(key, rq.req.headers['x-agent-token'])) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2SessionAllowed(key)) { rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2ToolEnabled('getForwardMsg')) { rq.sendJson({ ok: false, error: '工具未启用：qq_get_forward_msg' }, 403); return; }
  if (!rq.convKey && !rq.toolPolicy && b.modeForKey(key) !== 'reserved2') { rq.sendJson({ ok: false, error: '转发媒体读取仅 reserved2 模式可用' }, 403); return; }
  if (body.media != null && !Array.isArray(body.media)) { rq.sendJson({ ok: false, error: 'media 必须是数组' }, 400); return; }
  if (requestedMedia.length > b.MAX_MEDIA_COUNT) { rq.sendJson({ ok: false, error: `media 数量超限（最多 ${b.MAX_MEDIA_COUNT} 项）` }, 400); return; }
  const refs = b.forwardMediaRefs.get(canonicalV2Key(key));
  const media = [];
  const mediaOrigins = [];
  const st = b.getSocialV2State(key);
  for (const requested of requestedMedia) {
    const ref = b.forwardMediaKey(requested);
    const record = ref && refs?.get(ref);
    if (!record || record.until <= Date.now()) {
      rq.sendJson({ ok: false, error: '媒体不在当前会话已读取的转发节点中' }, 403);
      return;
    }
    const isAgent = rq.namespace === 'agent' || Boolean(rq.req.headers['x-agent-token'] || rq.req.headers['x-agent-call']);
    const sources = originsFor(st).get(`media:${ref}`) ?? [];
    if (isAgent) {
      try { assertForwardVisible(b, key, sources); }
      catch (error) { rq.sendJson({ ok: false, error: error.message }, error.statusCode); return; }
    }
    mediaOrigins.push(sources);
    media.push({ ...record.media });
  }
  if (!media.length) { rq.sendJson({ ok: true, key, media: [], images: [] }); return; }
  const isAgent = rq.namespace === 'agent' || Boolean(rq.req.headers['x-agent-token'] || rq.req.headers['x-agent-call']);
  try {
    const images = await b.fetchMediaData(media);
    rq.assertCurrent?.();
    if (isAgent) for (const sources of mediaOrigins) assertForwardVisible(b, key, sources);
    rq.sendJson({ ok: true, key, media, images });
  } catch (error) {
    b.log(`转发媒体读取失败 ${key}:`, error?.message ?? error);
    rq.sendJson({ ok: false, error: `转发媒体读取失败：${error?.message ?? error}` }, error?.statusCode ?? 500);
  }
}

export async function readActiveMembers(b, rq) {
  const key = String(rq.url.searchParams.get('key') ?? '').trim();
  const limit = Math.min(20, Math.max(1, Number(rq.url.searchParams.get('limit')) || 10));
  if (!key) { rq.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
  if (rq.req.headers['x-agent-token'] && !b.agentTokenOk(key, rq.req.headers['x-agent-token'])) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2SessionAllowed(key)) { rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2ToolEnabled('getActiveMembers')) { rq.sendJson({ ok: false, error: '工具未启用：qq_get_active_members' }, 403); return; }
  const st = b.getSocialV2State(key);
  const map = new Map();
  for (const m of st.recentMessages) {
    if (!m || m.isSelf || (rq.req.headers['x-agent-token'] && !modelMessageVisible(b, key, m))) continue;
    const uid = m.userId ? String(m.userId) : '';
    const key2 = uid || String(m.sender || '未知');
    const cur = map.get(key2) || { sender: m.sender || key2, userId: uid || undefined, count: 0, lastTime: 0, isOwner: !!m.isOwner };
    if (!cur.userId && uid) cur.userId = uid;
    cur.count += 1;
    if (m.time > cur.lastTime) cur.lastTime = m.time;
    if (m.isOwner) cur.isOwner = true;
    map.set(key2, cur);
  }
  const members = [...map.values()].sort((a, b) => b.count - a.count || b.lastTime - a.lastTime).slice(0, limit);
  rq.sendJson({ ok: true, key, members: b.agentMemberView(members, !!rq.req.headers['x-agent-token']) });
}

export async function readGroupMembers(b, rq) {
  const key = String(rq.url.searchParams.get('key') ?? '').trim();
  const limit = Math.min(100, Math.max(1, Number(rq.url.searchParams.get('limit')) || 50));
  if (!key) { rq.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
  const groupMatch = /^group:(\d+)$/.exec(key);
  if (!groupMatch) { rq.sendJson({ ok: false, error: '群成员只能按 group:群号 查询' }, 400); return; }
  if (rq.req.headers['x-agent-token'] && !b.agentTokenOk(key, rq.req.headers['x-agent-token'])) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
  const groupMembersAllowed = b.currentMode === 'closed-agent'
    ? conversationGate({ kind: 'group', id: Number(groupMatch[1]), cfg: b.cfg, mode: b.currentMode, closedAgentOk: true, listed: true }) === null
    : b.v2SessionAllowed(key);
  if (!groupMembersAllowed) { rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2ToolEnabled('getGroupMembers')) { rq.sendJson({ ok: false, error: '工具未启用：qq_get_group_members' }, 403); return; }
  const groupId = Number(groupMatch[1]);
  try {
    let response;
    try {
      response = await b.bot.request('get_group_member_list', { group_id: groupId });
    } catch (wsError) {
      response = await b.onebotHttpAction('get_group_member_list', { group_id: groupId });
    }
    const payload = response && typeof response === 'object' && response.data !== undefined ? response.data : response;
    const raw = Array.isArray(payload) ? payload : (Array.isArray(payload?.data) ? payload.data : null);
    if (!raw) { rq.sendJson({ ok: false, error: '网关返回的成员列表格式异常，已拒绝' }, 502); return; }
    const members = raw.slice(0, limit).map((m) => ({
      userId: m?.user_id != null ? String(m.user_id) : '',
      nickname: truncateText(String(m?.nickname ?? ''), 40),
      card: truncateText(String(m?.card ?? ''), 40),
      ...(m?.role ? { role: String(m.role) } : {})
    })).filter((m) => m.userId);
    rq.sendJson({ ok: true, key, count: raw.length, returned: members.length, truncated: raw.length > members.length, members });
  } catch (error) {
    b.log(`群成员查询失败 ${key}: ${error?.message ?? error}`);
    rq.sendJson({ ok: false, error: `获取群成员失败：${error?.message ?? error}` }, 500);
  }
}

export async function readSelfImage(b, rq) {
  const key = String(rq.url.searchParams.get('key') ?? '').trim();
  if (!key) { rq.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
  if (rq.req.headers['x-agent-token'] && !b.agentTokenOk(key, rq.req.headers['x-agent-token'])) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2SessionAllowed(key)) { rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2ToolEnabled('getSelfImage')) { rq.sendJson({ ok: false, error: '工具未启用：qq_get_self_image' }, 403); return; }
  const selfPath = path.join(b.ROOT, 'assets', 'deepseek娘.png');
  try {
    if (!fs.existsSync(selfPath)) { rq.sendJson({ ok: false, error: '未找到 AI 形象图片 assets/deepseek娘.png' }, 404); return; }
    const buf = fs.readFileSync(selfPath);
    const mimeType = b.mimeFromBuffer(buf) || 'image/png';
    rq.sendJson({ ok: true, key, image: { mimeType, data: buf.toString('base64') } });
  } catch (error) {
    rq.sendJson({ ok: false, error: `读取 AI 形象图片失败：${error?.message ?? error}` }, 500);
  }
}

export async function reportFeedback(b, rq) {
  const body = await rq.readBody();
  const key = String(body.key ?? '').trim();
  const level = body.level === 'warning' || body.level === 'error' ? body.level : 'info';
  const rawMessage = String(body.message ?? '').trim();
  if (!key || !rawMessage) { rq.sendJson({ ok: false, error: 'key 和 message 不能为空' }, 400); return; }
  if (rq.req.headers['x-agent-token'] && !b.agentTokenOk(key, rq.req.headers['x-agent-token'])) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2SessionAllowed(key)) { rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2ToolEnabled('feedback')) { rq.sendJson({ ok: false, error: '工具未启用：qq_report_feedback' }, 403); return; }
  const fNow = Date.now();
  const fTimes = b.feedbackTimes.get(key) || [];
  const fRecentMinute = fTimes.filter((t) => fNow - t < 60000).length;
  const fRecentHour = fTimes.filter((t) => fNow - t < 3600000).length;
  if (fRecentMinute >= 5 || fRecentHour >= 20) {
    rq.sendJson({ ok: false, error: '反馈过于频繁，请稍后再试' }, 429);
    return;
  }
  fTimes.push(fNow);
  b.feedbackTimes.set(key, fTimes.slice(-100));
  const maxLength = Math.max(1, Number(b.cfg.socialV2?.feedback?.maxLength) || 500);
  const message = truncateText(rawMessage, maxLength);
  b.appendFeedbackEntry({ id: Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8), key, level, message, time: new Date().toISOString() });
  b.log(`[reserved2] AI 反馈 (${key}) [${level}]: ${message.slice(0, 80)}`);
  b.appendActivity(`${key} [reserved2] AI 反馈 [${level}]：${message.slice(0, 80)}`);
  if (b.cfg.socialV2?.feedback?.notifyOwnerOnError && level === 'error' && b.cfg.ownerQQ) {
    b.log(`[reserved2] 错误级反馈，可通知 owner ${b.cfg.ownerQQ}（当前仅记录日志）`);
  }
  rq.sendJson({ ok: true, key, level, message });
}

export async function readState(b, rq) {
  const key = String(rq.url.searchParams.get('key') ?? '').trim();
  if (!key) { rq.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
  if (rq.req.headers['x-agent-token'] && !b.agentTokenOk(key, rq.req.headers['x-agent-token'])) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2SessionAllowed(key)) { rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2ToolEnabled('socialState')) { rq.sendJson({ ok: false, error: '工具未启用：qq_social_state' }, 403); return; }
  const st = b.getSocialV2State(key);
  const isAgent = rq.namespace === 'agent' || Boolean(rq.req.headers['x-agent-token'] || rq.req.headers['x-agent-call']);
  rq.sendJson({
    ok: true,
    key,
    wakeConfig: st.wakeConfig,
    wakeSafety: b.computeWakeSafetyV2(st.wakeConfig),
    unreadCount: isAgent ? st.unread.filter((m) => modelMessageVisible(b, key, m)).length : st.unread.length,
    recentCount: isAgent ? st.recentMessages.filter((m) => modelMessageVisible(b, key, m)).length : st.recentMessages.length,
    lastWakeReason: st.lastWakeReason,
    lastAiReplyAt: st.lastAiReplyAt,
  });
}

export async function readPrompt(b, rq) {
  const key = String(rq.url.searchParams.get('key') ?? '').trim();
  if (!key) { rq.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
  if (rq.req.headers['x-agent-token'] && !b.agentTokenOk(key, rq.req.headers['x-agent-token'])) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2SessionAllowed(key)) { rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2ToolEnabled('getPrompt')) { rq.sendJson({ ok: false, error: '工具未启用：qq_get_prompt' }, 403); return; }
  const st = b.getSocialV2State(key);
  const isAgent = rq.namespace === 'agent' || Boolean(rq.req.headers['x-agent-token'] || rq.req.headers['x-agent-call']);
  const mode = b.modeForKey(key);
  const visibleCapability = (id) => !isAgent || capabilityModeAllows(b.cfg, key, mode, id, 'agent');
  const memoryEnabled = !isAgent || resolveProfile(b.cfg, key, mode).capabilities.memory !== 'off';
  const stickersEnabled = visibleCapability('sticker') && b.cfg.socialV2?.sticker?.enabled !== false;
  if (stickersEnabled) {
    try { await b.syncStickerLibrary(false); } catch {}
  }
  const roleState = b.readRoleState();
  const toolMap = {
    getPrompt: 'qq_get_prompt',
    getUnread: 'qq_get_unread_messages',
    getRecent: 'qq_get_recent_messages',
    socialState: 'qq_social_state',
    sendGroup: 'qq_send_group_message',
    sendPrivate: 'qq_send_private_message',
    reply: 'qq_reply',
    sendBurst: 'qq_send_burst',
    sendMessage: 'qq_send_message',
    waitMessages: 'qq_wait_for_messages',
    feedback: 'qq_report_feedback',
    getMyRecent: 'qq_get_my_recent_messages',
    getMessageDetail: 'qq_get_message_detail',
    getActiveMembers: 'qq_get_active_members',
    setWakeConfig: 'qq_set_wake_config',
    markRead: 'qq_mark_read',
    memory: 'qq_memory_append / qq_memory_query / qq_memory_remove / qq_memory_clear',
    getImages: 'qq_get_message_images',
    getForwardMsg: 'qq_get_forward_msg',
    sendPoke: 'qq_send_poke',
    listStickers: 'qq_list_stickers',
    getStickerImage: 'qq_get_sticker_image',
    sendSticker: 'qq_send_sticker',
    setStickerRemark: 'qq_set_sticker_remark',
    stickerNote: 'qq_sticker_note',
    collectSticker: 'qq_collect_sticker',
    getSelfImage: 'qq_get_self_image',
    sendVoice: 'qq_send_voice / qq_list_voices',
  };
  const tools = b.cfg.socialV2?.tools ?? {};
  const stickerToolFlags = new Set(['listStickers', 'getStickerImage', 'sendSticker', 'setStickerRemark', 'stickerNote', 'collectSticker']);
  const enabledTools = [];
  for (const [flag, name] of Object.entries(toolMap)) {
    const capId = TOOL_CAPABILITY_BY_FLAG[flag];
    if (capId && !visibleCapability(capId)) continue;
    if (tools[flag] !== false && (!rq.toolPolicy || b.toolFlagAllowed(key, flag)) && !(stickerToolFlags.has(flag) && !b.stickerEnabled())) enabledTools.push(name);
  }
  rq.sendJson({
    ok: true,
    key,
    time: new Date().toISOString(),
    self: {
      nickname: b.selfDisplayName || null,
      userId: b.selfUserId || null,
      line: b.selfIdentityTextV2().trim() || null,
    },
    role: { name: roleState.role ?? null, hint: b.modeForKey(key) === 'reserved2' ? b.currentRoleHintV2() : b.currentRoleHint() },
    recommended: b.cfg.socialV2?.provideRecommendations === false ? null : {
      wake: b.cfg.socialV2?.wake ?? {},
      send: b.cfg.socialV2?.send ?? {},
      wait: b.cfg.socialV2?.wait ?? {},
      proactive: b.cfg.socialV2?.proactive ?? {},
    },
    enabledTools,
    replyTiming: b.replyTimingV2(st, key),
    unreadCount: isAgent ? st.unread.filter((m) => modelMessageVisible(b, key, m)).length : st.unread.length,
    recentCount: isAgent ? st.recentMessages.filter((m) => modelMessageVisible(b, key, m)).length : st.recentMessages.length,
    currentWakeConfig: st.wakeConfig,
    wakeSafety: b.computeWakeSafetyV2(st.wakeConfig),
    memory: memoryEnabled ? b.formatMemoryV2(st, key, { filterVisibility: isAgent }) : '',
    participation: b.formatParticipationV2(st, key, { filterVisibility: isAgent }),
    terms: (() => {
      if (!memoryEnabled) return { enabled: false, entries: [], block: '' };
      const termKey = isAgent && canonicalV2Key(key)?.startsWith('private:') && !modelMemberVisible(b, key) ? 'global' : key;
      return { enabled: b.cfg.memory.terms?.enabled !== false, entries: b.terms.query(termKey), block: b.terms.buildContext(termKey) };
    })(),
    stickers: stickersEnabled ? {
      enabled: true,
      total: b.stickerEntries.length,
      context: b.cfg.socialV2?.sticker?.includeInPrompt !== false ? buildStickerContext(b.stickerEntries, b.cfg.socialV2?.sticker?.promptMaxStickers ?? 8, key) : '',
      strategy: b.cfg.socialV2?.sticker?.includeInPrompt !== false ? buildStickerStrategyHint() : '',
    } : { enabled: false, total: 0, context: '', strategy: '' },
    voices: !visibleCapability('voice') || b.cfg.socialV2?.voice?.enabled === false ? { enabled: false } : {
      enabled: true,
      total: b.voiceLibrary().length,
      names: b.voiceLibrary().slice(0, 12).map((v) => v.name),
      maxSeconds: b.voiceCfg().maxSeconds,
      hint: '可用 qq_list_voices 查看语音库，再用 qq_send_voice 把其中一个当语音发出去',
    },
  });
}

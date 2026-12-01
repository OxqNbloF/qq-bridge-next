import { unquoteJsonString } from '../../policy/audit.js';

export async function sendBurst(b, rq) {
  const body = await rq.readBody();
  const key = String(body.key ?? '').trim();
  let rawMessages = body.messages;
  if (typeof rawMessages === 'string') {
    const trimmed = rawMessages.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) rawMessages = parsed.map(String);
      } catch {}
    } else if (trimmed.startsWith('"')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (typeof parsed === 'string') rawMessages = parsed;
        else if (Array.isArray(parsed)) rawMessages = parsed.map(String);
      } catch {}
    }
  }
  const messages = Array.isArray(rawMessages)
    ? rawMessages.map((m) => String(m ?? '').trim()).filter(Boolean)
    : (typeof rawMessages === 'string' ? [String(rawMessages).trim()].filter(Boolean) : []);
  const replyToMessageId = body.replyToMessageId;
  if (!key || !messages.length) {
    rq.sendJson({ ok: false, error: 'key 和 messages 不能为空' }, 400);
    return;
  }
  const isAgent = rq.toolPolicy || Boolean(rq.req.headers['x-agent-token'] || rq.req.headers['x-agent-call']);
  if (rq.req.headers['x-agent-token'] && !b.agentTokenOk(key, rq.req.headers['x-agent-token'])) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2SessionAllowed(key)) { rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2ToolEnabled('sendBurst')) { rq.sendJson({ ok: false, error: '工具未启用：qq_send_burst' }, 403); return; }
  if (!rq.convKey && !rq.toolPolicy && b.modeForKey(key) !== 'reserved2') {
    rq.sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403);
    return;
  }
  if (!rq.convKey && !rq.req.headers['x-agent-token']) { rq.sendJson({ ok: false, error: 'reserved2 模式发送必须携带 agent token' }, 403); return; }
  const keyMatch = /^(group|private):(\d+)$/.exec(key);
  if (!keyMatch) {
    rq.sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400);
    return;
  }
  const kind = keyMatch[1];
  const id = Number(keyMatch[2]);
  if (!Number.isFinite(id) || id <= 0 || !b.modeAllowed(key, kind, id, b.cfg, b.currentMode)) {
    rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
    return;
  }
  if (isAgent && b.shouldBlockSilentReply(key)) {
    rq.sendJson({ ok: false, error: '静默模式已开启，当前不允许发送' }, 403);
    return;
  }
  const sendCfg = b.cfg.socialV2?.send ?? {};
  const st = b.getSocialV2State(key);
  const now = Date.now();
  try {
    const delays = b.computeGapsV2(messages, 'auto', undefined, undefined, sendCfg);
    const sentMessages = await b.sendMessagesV2(key, messages, delays, replyToMessageId, null, 'sendBurst', {
      noReply: true,
      assertSendAllowed: rq.assertCurrent,
      ...(isAgent ? {} : { ai: false, channel: 'console' }),
    });
    if (!isAgent) {
      rq.sendJson({ ok: true, key, sent: sentMessages.length, failed: messages.length - sentMessages.length });
      return;
    }
    b.recordSentMessagesV2(key, sentMessages);
    st.lastAiReplyAt = now;
    st.lastActionAt = now;
    st.wakeConfig.noActionCount = 0;
    b.saveSocialV2State();
    b.log(`[reserved2] 工具分条发送 ${key}: 成功 ${sentMessages.length}/${messages.length} 条`);
    b.appendActivity(`${key} [reserved2] 工具分条发送：成功 ${sentMessages.length}/${messages.length} 条`);
    if (sentMessages.length > 0) b.scheduleReplyCheckV2(key);
    const burstHint = messages.length >= 3 ? '你已经连发了多条，确认是必要的吗？真人很少一口气补完。' : undefined;
    const spaceWarn = b.findCjkSpaceWarning(messages);
    const splitWarn = b.findSplitBoundaryWarning(messages);
    rq.sendJson({ ok: true, key, sent: sentMessages.length, failed: messages.length - sentMessages.length, ...(burstHint ? { hint: burstHint } : {}), ...(spaceWarn ? { warn: spaceWarn } : {}), ...(splitWarn ? { splitWarn } : {}) });
  } catch (error) {
    if (error?.sent?.length) {
      b.recordSentMessagesV2(key, error.sent);
      b.log(`[reserved2] 工具分条发送部分成功 ${error.sent.length}/${messages.length} 条，已记录已发消息`);
    }
    b.saveSocialV2State();
    rq.sendJson({ ok: false, error: error?.message ?? String(error) }, error?.statusCode ?? 500);
  }
}

export async function sendMessage(b, rq) {
  const body = await rq.readBody();
  const key = String(body.key ?? '').trim();
  let rawMessages = body.messages;
  if (typeof rawMessages === 'string') {
    const trimmed = rawMessages.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) rawMessages = parsed.map(String);
      } catch {}
    } else if (trimmed.startsWith('"')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (typeof parsed === 'string') rawMessages = parsed;
        else if (Array.isArray(parsed)) rawMessages = parsed.map(String);
      } catch {}
    }
  }
  const isRawString = typeof rawMessages === 'string';
  const messages = Array.isArray(rawMessages)
    ? rawMessages.map((m) => String(m ?? '').trim()).filter(Boolean)
    : (isRawString ? [String(rawMessages).trim()].filter(Boolean) : []);
  const replyToMessageId = body.replyToMessageId;
  const atUserId = body.atUserId ?? null;
  const gapMode = (body.gapMode === 'fixed' || body.gapMode === 'byLength') ? body.gapMode : 'auto';
  const gapMs = Number(body.gapMs);
  const gaps = Array.isArray(body.gaps) ? body.gaps.map(Number) : [];
  if (!key || !messages.length) {
    rq.sendJson({ ok: false, error: 'key 和 messages 不能为空' }, 400);
    return;
  }
  const isAgent = rq.toolPolicy || Boolean(rq.req.headers['x-agent-token'] || rq.req.headers['x-agent-call']);
  if (rq.req.headers['x-agent-token'] && !b.agentTokenOk(key, rq.req.headers['x-agent-token'])) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2SessionAllowed(key)) { rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2ToolEnabled('sendMessage')) { rq.sendJson({ ok: false, error: '工具未启用：qq_send_message' }, 403); return; }
  if (!rq.convKey && !rq.toolPolicy && b.modeForKey(key) !== 'reserved2') { rq.sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403); return; }
  if (!rq.convKey && !rq.req.headers['x-agent-token']) { rq.sendJson({ ok: false, error: 'reserved2 模式发送必须携带 agent token' }, 403); return; }
  const keyMatch = /^(group|private):(\d+)$/.exec(key);
  if (!keyMatch) { rq.sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return; }
  const kind = keyMatch[1];
  const id = Number(keyMatch[2]);
  if (!Number.isFinite(id) || id <= 0 || !b.modeAllowed(key, kind, id, b.cfg, b.currentMode)) {
    rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
    return;
  }
  if (isAgent && b.shouldBlockSilentReply(key)) {
    rq.sendJson({ ok: false, error: '静默模式已开启，当前不允许发送' }, 403);
    return;
  }
  const sendCfg = b.cfg.socialV2?.send ?? {};
  const delays = b.computeGapsV2(messages, gapMode, gapMs, gaps, sendCfg);
  const st = b.getSocialV2State(key);
  const now = Date.now();
  try {
    const sentMessages = await b.sendMessagesV2(key, messages, delays, replyToMessageId, atUserId, 'sendMessage', {
      resolveReply: true,
      assertSendAllowed: rq.assertCurrent,
      ...(isAgent ? {} : { ai: false, channel: 'console' }),
    });
    if (!isAgent) {
      rq.sendJson({ ok: true, key, sent: sentMessages.length, failed: messages.length - sentMessages.length, delays, quoted: sentMessages.quoted });
      return;
    }
    b.recordSentMessagesV2(key, sentMessages);
    st.lastAiReplyAt = now;
    st.lastActionAt = now;
    st.wakeConfig.noActionCount = 0;
    b.saveSocialV2State();
    b.log(`[reserved2] 工具统一发送 ${key}: 成功 ${sentMessages.length}/${messages.length} 条`);
    b.appendActivity(`${key} [reserved2] 工具统一发送：成功 ${sentMessages.length}/${messages.length} 条`);
    if (sentMessages.length > 0) b.scheduleReplyCheckV2(key);
    const burstHint = messages.length >= 3 ? '你已经连发了多条，确认是必要的吗？真人很少一口气补完。' : undefined;
    const spaceWarn = b.findCjkSpaceWarning(messages);
    const splitWarn = b.findSplitBoundaryWarning(messages);
    rq.sendJson({ ok: true, key, sent: sentMessages.length, failed: messages.length - sentMessages.length, delays, quoted: sentMessages.quoted, ...(burstHint ? { hint: burstHint } : {}), ...(spaceWarn ? { warn: spaceWarn } : {}), ...(splitWarn ? { splitWarn } : {}) });
  } catch (error) {
    if (error?.sent?.length) {
      b.recordSentMessagesV2(key, error.sent);
      b.log(`[reserved2] 工具统一发送部分成功 ${error.sent.length}/${messages.length} 条，已记录已发消息`);
    }
    b.saveSocialV2State();
    rq.sendJson({ ok: false, error: error?.message ?? String(error) }, error?.statusCode ?? 500);
  }
}

export async function sendToTarget(b, rq) {
  const body = await rq.readBody();
  const token = rq.convKey ? rq.req.headers['x-agent-token'] : String((rq.toolPolicy || rq.req.headers['x-agent-token'] !== undefined ? rq.req.headers['x-agent-token'] : body.token) ?? '').trim();
  const isReply = rq.url.pathname === '/api/agent/send/reply';
  const isPrivate = rq.convKey && isReply ? rq.convKey.startsWith('private:') : rq.url.pathname === '/api/agent/send/private';
  if (rq.convKey && (isPrivate !== rq.convKey.startsWith('private:'))) {
    rq.sendJson({ ok: false, error: '目标会话类型不匹配' }, 400);
    return;
  }
  const targetId = rq.convKey ? rq.convKey.split(':')[1] : isPrivate ? String(body.userId ?? '').trim() : String(body.groupId ?? '').trim();
  const message = unquoteJsonString(String(body.message ?? '').trim());
  const replyToMessageId = body.replyToMessageId;
  const atUserId = body.atUserId ?? null;
  const key = isPrivate ? `private:${targetId}` : `group:${targetId}`;
  const isAgent = rq.toolPolicy || Boolean(token || rq.req.headers['x-agent-call']);
  if (!rq.convKey && !rq.toolPolicy && ['chat', 'reserved'].includes(b.modeForKey(key) ?? b.currentMode)) {
    rq.sendJson({ ok: false, error: '发送工具仅限 closed-agent / reserved2 模式使用' }, 403);
    return;
  }
  if (b.socialV2.paused && token && (!rq.toolPolicy || b.modeForKey(key) === 'reserved2')) {
    rq.sendJson({ ok: false, error: 'AI 已暂停，当前不允许执行发送工具' }, 403);
    return;
  }
  if (!targetId || !message) { rq.sendJson({ ok: false, error: '目标 id 和 message 不能为空' }, 400); return; }
  if (!rq.convKey && b.modeForKey(key) === 'reserved2' && !token) { rq.sendJson({ ok: false, error: 'reserved2 模式发送必须携带 agent token' }, 403); return; }
  if ((rq.toolPolicy || token) && !b.agentTokenOk(key, token)) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
  if (body.token !== undefined && String(body.token).trim() !== token) { rq.sendJson({ ok: false, error: '请求体与请求头令牌不一致' }, 403); return; }
  const flag = isReply ? 'reply' : isPrivate ? 'sendPrivate' : 'sendGroup';
  if (token && !b.v2ToolEnabled(flag)) { rq.sendJson({ ok: false, error: `工具未启用：${flag}` }, 403); return; }
  if (isAgent && b.shouldBlockSilentReply(key)) {
    rq.sendJson({ ok: false, error: '静默模式已开启，当前不允许发送' }, 403);
    return;
  }
  const keyMatch = /^(group|private):(\d+)$/.exec(key);
  if (!keyMatch) { rq.sendJson({ ok: false, error: 'key 格式无效' }, 400); return; }
  const kind = keyMatch[1];
  const id = Number(keyMatch[2]);
  if (!Number.isFinite(id) || id <= 0 || !b.modeAllowed(key, kind, id, b.cfg, b.currentMode)) {
    rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
    return;
  }
  const st = b.getSocialV2State(key);
  const now = Date.now();
  try {
    const sentMessages = await b.sendMessagesV2(key, [message], [], replyToMessageId, atUserId, flag, {
      resolveReply: true,
      requireReply: isReply,
      assertSendAllowed: rq.assertCurrent,
      ...(isAgent ? {} : { ai: false, channel: 'console' }),
    });
    if (!isAgent) {
      rq.sendJson({ ok: true, key, sent: sentMessages.length, failed: sentMessages.length ? 0 : 1, quoted: sentMessages.quoted });
      return;
    }
    b.recordSentMessagesV2(key, sentMessages);
    st.lastAiReplyAt = now;
    st.lastActionAt = now;
    st.wakeConfig.noActionCount = 0;
    b.saveSocialV2State();
    b.log(`[send] ${rq.url.pathname} ${key}: 成功 ${sentMessages.length}/1 条`);
    b.appendActivity(`${key} [send] 成功 ${sentMessages.length}/1 条：${message.slice(0, 80)}`);
    if (sentMessages.length > 0) b.scheduleReplyCheckV2(key);
    rq.sendJson({ ok: true, key, sent: sentMessages.length, failed: sentMessages.length ? 0 : 1, quoted: sentMessages.quoted });
  } catch (error) {
    if (error?.sent?.length) {
      b.recordSentMessagesV2(key, error.sent);
      b.log(`[send] ${rq.url.pathname} ${key} 部分成功 ${error.sent.length}/1 条，已记录已发消息`);
    }
    b.saveSocialV2State();
    rq.sendJson({ ok: false, error: error?.message ?? String(error) }, error?.statusCode ?? 500);
  }
}

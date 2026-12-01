

export async function sendPoke(b, rq) {
  const body = await rq.readBody();
  const key = String(body.key ?? '').trim();
  const targetUserId = String(body.targetUserId ?? body.userId ?? '').trim();
  const isAgent = rq.toolPolicy || Boolean(rq.req.headers['x-agent-token'] || rq.req.headers['x-agent-call']);
  if (!key) { rq.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
  if (!rq.convKey && !rq.toolPolicy && b.modeForKey(key) !== 'reserved2') { rq.sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403); return; }
  if (!rq.convKey && !rq.req.headers['x-agent-token']) { rq.sendJson({ ok: false, error: 'reserved2 模式发送拍一拍必须携带 agent token' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.agentTokenOk(key, rq.req.headers['x-agent-token'])) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
  if (!b.v2SessionAllowed(key)) { rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
  if (isAgent && !b.v2ToolEnabled('sendPoke')) { rq.sendJson({ ok: false, error: '工具未启用：qq_send_poke' }, 403); return; }
  if (isAgent && b.socialV2.paused && (!rq.toolPolicy || b.modeForKey(key) === 'reserved2')) { rq.sendJson({ ok: false, error: '二代 AI 已暂停，不能发送拍一拍' }, 403); return; }
  const keyMatch = /^(group|private):(\d+)$/.exec(key);
  if (!keyMatch) { rq.sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return; }
  const kind = keyMatch[1];
  const id = Number(keyMatch[2]);
  if (!Number.isFinite(id) || id <= 0 || !b.modeAllowed(key, kind, id, b.cfg, b.currentMode)) {
    rq.sendJson({ ok: false, error: '当前模式不允许操作该会话' }, 403);
    return;
  }
  if (isAgent && b.shouldBlockSilentReply(key)) { rq.sendJson({ ok: false, error: '静默模式已开启，当前不允许拍一拍' }, 403); return; }
  const sendGuard = b.captureSendGuard(key, { ai: isAgent });
  const st = b.getSocialV2State(key);
  const now = Date.now();
  try {
    sendGuard();
    if (isAgent && b.shouldBlockSilentReply(key)) {
      const blocked = new Error('静默模式已开启，当前不允许拍一拍');
      blocked.statusCode = 403;
      throw blocked;
    }
    const pokeIntent = {
      ai: isAgent, channel: isAgent ? 'tool' : 'console', assertSendAllowed: () => { rq.assertCurrent?.(); sendGuard(); }, rateScope: 'tool', pokeTarget: targetUserId,
      action: kind === 'group' ? 'group_poke' : 'send_poke',
      params: kind === 'group' ? { group_id: id, user_id: /^[1-9]\d*$/.test(targetUserId) ? Number(targetUserId) : 0 } : { user_id: id },
      archiveText: kind === 'group' ? `[拍一拍] 我拍了拍 ${targetUserId}` : '[拍一拍] 我拍了拍你',
      archiveOptions: { media: [{ kind: 'poke', summary: String(targetUserId || id) }] },
    };
    await b.enqueueOutbound(key, pokeIntent);
    const resolvedTarget = pokeIntent.pokeTarget || targetUserId;
    if (!isAgent) {
      rq.sendJson({ ok: true, key, kind, targetUserId: resolvedTarget || String(id) });
      return;
    }
    const pokeText = kind === 'group' ? `[拍一拍] 我拍了拍 ${resolvedTarget}` : '[拍一拍] 我拍了拍你';
    st.lastActionAt = now;
    st.lastAiReplyAt = now;
    st.wakeConfig.noActionCount = 0;
    st.recentMessages.push({
      messageId: null,
      sender: '我',
      text: pokeText,
      plain: pokeText,
      tail: pokeText,
      kind: 'poke',
      quoteTargetIsSelf: false,
      isOwner: false,
      ownerLabel: '',
      isSelf: true,
      media: [],
      hasMedia: false,
      forwardIds: [],
      hasForward: false,
      poke: { targetId: resolvedTarget || String(id), targetIsSelf: false, groupId: kind === 'group' ? String(id) : null },
      time: Date.now()
    });
    const recentLimit = Number(b.cfg.socialV2?.context?.recentLimit) || 100;
    if (st.recentMessages.length > recentLimit) st.recentMessages.splice(0, st.recentMessages.length - recentLimit);
    st.preSleepWaitSatisfiedAt = 0;
    st.preSleepWaitObservedAt = 0;
    st.preSleepWaitAccumMs = 0;
    b.saveSocialV2State();
    b.log(`[reserved2] 工具拍一拍 ${key}${kind === 'group' ? ' -> ' + resolvedTarget : ''}`);
    b.appendActivity(`${key} [reserved2] 工具拍一拍${kind === 'group' ? ' -> ' + resolvedTarget : ''}`);
    rq.sendJson({ ok: true, key, kind, targetUserId: resolvedTarget || String(id) });
  } catch (error) {
    b.log(`[reserved2] 工具拍一拍失败 ${key}:`, error?.message ?? error);
    rq.sendJson({ ok: false, error: `拍一拍失败：${error?.message ?? error}` }, error?.statusCode ?? 500);
  }
}

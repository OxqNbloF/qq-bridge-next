import { modelMessageVisible } from '../../gate/model-visibility.js';
import { resolveMemberTarget } from '../../identity/target.js';
import { canonicalV2Key } from '../../policy/access.js';
import { looksLikeUnfinished } from '../../v2-wait.js';

export async function markRead(b, rq) {
  const body = await rq.readBody();
  const key = String(body.key ?? '').trim();
  if (!key) { rq.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
  if (rq.req.headers['x-agent-token'] && !b.agentTokenOk(key, rq.req.headers['x-agent-token'])) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2SessionAllowed(key)) { rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2ToolEnabled('markRead')) { rq.sendJson({ ok: false, error: '工具未启用：qq_mark_read' }, 403); return; }
  const st = b.getSocialV2State(key);
  const isAgent = rq.namespace === 'agent' || Boolean(rq.req.headers['x-agent-token'] || rq.req.headers['x-agent-call']);
  const throughSeq = b.requestedReadThroughSeqV2(st, body, isAgent);
  if (b.isSleepingConfigV2(st.wakeConfig) && b.preSleepWaitBlockedV2(st)) {
    const preSleepMs = Math.max(0, Number(b.cfg.socialV2?.wake?.preSleepWaitMs) || 300000);
    const remaining = Math.max(0, preSleepMs - ((st.lastIncomingAt || 0) ? Date.now() - st.lastIncomingAt : 0));
    const remainMin = Math.ceil(remaining / 60000);
    rq.sendJson({
      ok: false,
      error: `还不能通过 qq_mark_read 直接回到潜水：还需等待约 ${remainMin} 分钟无新消息，或调用 qq_wait_for_messages(timeoutMs=${preSleepMs}) 完成一次沉睡前观察。如果等待期间有人发新消息，请先查看返回的 newMessages；判断不需要你参与就可以直接收尾沉睡，若你参与了则需下次再等观察窗口。`,
      preSleepWaitMs: preSleepMs,
      preSleepWaitRemainingMs: remaining
    }, 400);
    return;
  }
  const markedCount = b.acknowledgeMessagesV2(st, throughSeq);
  st.lastActionAt = Date.now();
  st.wakeConfig.noActionCount = 0;
  if (!st.wakeConfig.infinite && !st.wakeConfig.sleepUntil) {
    st.wakeConfig.infinite = true;
  }
  b.ensureWakeableV2(st, { key });
  st.wakeConfig.confirmedAt = Date.now();
  st.wakeConfig.confirmedBy = 'mark_read';
  b.markReadCalledKeys.add(key);
  b.saveSocialV2State();
  b.log(`[reserved2] 控制台/工具标记 ${key} 未读已读：${markedCount} 条，已确认下一次唤醒配置`);
  const unreadCount = isAgent ? st.unread.filter((m) => modelMessageVisible(b, key, m)).length : st.unread.length;
  rq.sendJson({ ok: true, key, markedCount, unreadCount, readThroughSeq: b.readThroughSeqV2(st), wakeGuaranteed: b.computeWakeSafetyV2(st.wakeConfig).guaranteed, wakeSafety: b.computeWakeSafetyV2(st.wakeConfig), wakeConfig: st.wakeConfig });
}

export async function setWakeConfig(b, rq) {
  const body = await rq.readBody();
  const key = String(body.key ?? '').trim();
  if (!key) { rq.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
  if (rq.req.headers['x-agent-token'] && !b.agentTokenOk(key, rq.req.headers['x-agent-token'])) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2SessionAllowed(key)) { rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2ToolEnabled('setWakeConfig')) { rq.sendJson({ ok: false, error: '工具未启用：qq_set_wake_config' }, 403); return; }
  const st = b.getSocialV2State(key);
  const throughSeq = Object.prototype.hasOwnProperty.call(body, 'throughSeq')
    ? b.requestedReadThroughSeqV2(st, body, !!rq.req.headers['x-agent-token'])
    : null;
  const acknowledgeOnClose = throughSeq !== null && b.v2ToolEnabled('markRead');
  const input = body.config && typeof body.config === 'object' && !Array.isArray(body.config) ? body.config : {};
  const current = st.wakeConfig;
  const inputTriggers = input.triggers && typeof input.triggers === 'object' && !Array.isArray(input.triggers) ? input.triggers : {};
  const configFields = ['mode', 'infinite', 'sleepUntil', 'sleepMs', 'triggers', 'batchWindowMs'];
  const unknownFields = [
    ...Object.keys(input).filter((name) => !configFields.includes(name)).map((name) => `config.${name}`),
    ...Object.keys(inputTriggers).filter((name) => !b.WAKE_TRIGGER_KEYS.includes(name)).map((name) => `triggers.${name}`)
  ];
  if (unknownFields.length) { rq.sendJson({ ok: false, error: `未知唤醒配置字段：${unknownFields.join('、')}` }, 400); return; }
  if (input.mode !== undefined && !['diving', 'active'].includes(input.mode)) {
    rq.sendJson({ ok: false, error: 'mode 必须是 diving（潜水）或 active（活跃）' }, 400); return;
  }
  if (input.triggers !== undefined && (!input.triggers || typeof input.triggers !== 'object' || Array.isArray(input.triggers))) {
    rq.sendJson({ ok: false, error: 'triggers 必须是对象' }, 400); return;
  }
  if (inputTriggers.keywords !== undefined && typeof inputTriggers.keywords !== 'string' && !Array.isArray(inputTriggers.keywords)) {
    rq.sendJson({ ok: false, error: 'keywords 必须是字符串或关键词数组，未修改原配置' }, 400); return;
  }
  const normalizeTriggerBool = (name, fallback) => {
    if (name in inputTriggers) return inputTriggers[name] === true;
    return fallback;
  };
  const rawKeywords = inputTriggers.keywords;
  const nextKeywords = rawKeywords !== undefined
    ? (typeof rawKeywords === 'string' ? rawKeywords.split(/[,，、\s]+/) : rawKeywords)
        .map((k) => String(k ?? '').trim()).filter(Boolean).slice(0, 50).map((k) => k.slice(0, 100))
    : (Array.isArray(current.triggers.keywords) ? current.triggers.keywords.slice(0, 50).map((k) => String(k).slice(0, 100)) : []);
  const next = {
    ...current,
    mode: input.mode === 'active' ? 'active' : input.mode === 'diving' ? 'diving' : current.mode,
    infinite: typeof input.infinite === 'boolean' ? input.infinite : current.infinite,
    sleepUntil: current.sleepUntil,
    triggers: {
      ...b.pickWakeTriggersV2(inputTriggers, current.triggers),
      atMention: normalizeTriggerBool('atMention', current.triggers.atMention === true),
      nameMention: normalizeTriggerBool('nameMention', current.triggers.nameMention === true),
      question: normalizeTriggerBool('question', current.triggers.question === true),
      anyMessage: normalizeTriggerBool('anyMessage', current.triggers.anyMessage === true),
      poke: normalizeTriggerBool('poke', current.triggers.poke === true),
      keywords: nextKeywords
    },
    batchWindowMs: Number.isFinite(Number(input.batchWindowMs)) && Number(input.batchWindowMs) >= 1000
      ? Math.min(3600000, Math.round(Number(input.batchWindowMs)))
      : (Number(b.cfg.socialV2?.wake?.batchWindowMs) >= 1000
        ? Math.min(3600000, Math.round(Number(b.cfg.socialV2.wake.batchWindowMs)))
        : current.batchWindowMs)
  };
  if (next.mode === 'diving' && !('anyMessage' in inputTriggers)) {
    next.triggers.anyMessage = false;
  }
  if (next.mode === 'active') {
    next.infinite = true;
    next.sleepUntil = null;
    next.triggers.anyMessage = true;
  }
  if (typeof input.infinite === 'boolean' && next.mode !== 'active') next.infinite = input.infinite;
  if (next.infinite) {
    next.sleepUntil = null;
  } else if (input.sleepUntil) {
    const d = new Date(String(input.sleepUntil));
    if (!Number.isNaN(d.getTime())) next.sleepUntil = d.toISOString();
  } else if (Number.isFinite(Number(input.sleepMs))) {
    let ms = Math.max(0, Math.round(Number(input.sleepMs)));
    const minMs = Math.max(0, Number(b.cfg.socialV2?.wake?.sleepMinMs) || 0);
    const maxMs = Number(b.cfg.socialV2?.wake?.sleepMaxMs) || 0;
    if (ms < minMs) ms = minMs;
    if (maxMs > 0 && ms > maxMs) ms = maxMs;
    next.sleepUntil = new Date(Date.now() + ms).toISOString();
  } else if (!next.sleepUntil && !next.infinite) {
    const recMin = Number(b.cfg.socialV2?.wake?.recommendedSleepMinMs) || 300000;
    const recMax = Number(b.cfg.socialV2?.wake?.recommendedSleepMaxMs) || 7200000;
    const ms = recMin + Math.random() * Math.max(0, recMax - recMin);
    next.sleepUntil = new Date(Date.now() + Math.round(ms)).toISOString();
  }
  if (!next.infinite && next.sleepUntil) {
    const maxMs = Number(b.cfg.socialV2?.wake?.sleepMaxMs) || 0;
    const minMs = Math.max(0, Number(b.cfg.socialV2?.wake?.sleepMinMs) || 0);
    let until = Date.parse(next.sleepUntil);
    if (Number.isFinite(until)) {
      if (minMs > 0 && until < Date.now() + minMs) until = Date.now() + minMs;
      if (maxMs > 0 && until > Date.now() + maxMs) until = Date.now() + maxMs;
      next.sleepUntil = new Date(until).toISOString();
    }
  }
  if (next.triggers.probability !== undefined) {
    next.triggers.probability = Math.min(1, Math.max(0, Number(next.triggers.probability) || 0));
  }
  if (input.triggers && typeof input.triggers === 'object' && 'poke' in input.triggers) {
    next.triggers.poke = input.triggers.poke === true;
  }
  if (key.startsWith('private:')) {
    next.triggers.speakerIds = [];
  } else {
    const rawSpeakers = Array.isArray(next.triggers.speakerIds)
      ? next.triggers.speakerIds
      : String(next.triggers.speakerIds ?? '').split(/[,，\s]+/);
    const resolvedSpeakers = [];
    for (const item of rawSpeakers) {
      const raw = String(item ?? '').trim();
      if (!raw) continue;
      if (/^[1-9]\d*$/.test(raw)) { resolvedSpeakers.push(raw); continue; }
      try { resolvedSpeakers.push(await resolveMemberTarget(b, key, raw, { fieldName: 'speakerIds', state: st })); } catch {}
    }
    next.triggers.speakerIds = b.normalizeSpeakerIdsV2(resolvedSpeakers);
  }
  if (next.infinite) {
    const tr = next.triggers ?? {};
    const hasTrigger = tr.atMention || tr.nameMention || tr.poke || (Array.isArray(tr.keywords) && tr.keywords.length > 0) || tr.question || tr.anyMessage || (Number(tr.probability) > 0) || (Array.isArray(tr.speakerIds) && tr.speakerIds.length > 0);
    if (!hasTrigger) {
      rq.sendJson({ ok: false, error: '无限期潜水必须至少保留一个唤醒条件（@/名字/拍一拍/关键词/提问/anyMessage/概率>0），否则 AI 可能永眠' }, 400);
      return;
    }
  }
  if (b.isSleepingConfigV2(next) && b.preSleepWaitBlockedV2(st)) {
    const preSleepMs = Math.max(0, Number(b.cfg.socialV2?.wake?.preSleepWaitMs) || 300000);
    const remaining = Math.max(0, preSleepMs - ((st.lastIncomingAt || 0) ? Date.now() - st.lastIncomingAt : 0));
    const remainMin = Math.ceil(remaining / 60000);
    rq.sendJson({
      ok: false,
      error: `还不能立刻设置潜水/下一次唤醒：还需等待约 ${remainMin} 分钟无新消息，或调用 qq_wait_for_messages(timeoutMs=${preSleepMs}) 完成一次沉睡前观察。如果等待期间有人发新消息，请先查看返回的 newMessages；判断不需要你参与就可以直接设置并沉睡，若你参与了则需下次再等观察窗口。`,
      preSleepWaitMs: preSleepMs,
      preSleepWaitRemainingMs: remaining
    }, 400);
    return;
  }
  const markedCount = acknowledgeOnClose ? b.acknowledgeMessagesV2(st, throughSeq) : 0;
  rq.assertCurrent?.();
  st.wakeConfig = next;
  st.wakeConfig.lastWakeAt = st.wakeConfig.lastWakeAt || 0;
  st.wakeConfig.wakeCount = st.wakeConfig.wakeCount || 0;
  st.wakeConfig.noActionCount = 0;
  st.wakeConfig.confirmedAt = Date.now();
  st.wakeConfig.confirmedBy = 'set_wake_config';
  st.lastActionAt = Date.now();
  st.preSleepWaitSatisfiedAt = 0;
  st.preSleepWaitObservedAt = 0;
  st.preSleepWaitAccumMs = 0;
  b.saveSocialV2State();
  b.wakeConfigUpdatedKeys.add(key);
  b.wakeConfigMissCount.delete(key);
  b.cancelPendingWakeV2(key, st);
  b.cancelReplyCheckV2(key); // AI 已设置新唤醒配置，取消回复检查
  b.setupSleepTimerV2(key);
  b.log(`[reserved2] 更新唤醒配置 ${key}: mode=${next.mode} infinite=${next.infinite} sleepUntil=${next.sleepUntil ?? 'null'}`);
  const isAgent = rq.namespace === 'agent' || Boolean(rq.req.headers['x-agent-token'] || rq.req.headers['x-agent-call']);
  const unreadCount = isAgent ? st.unread.filter((m) => modelMessageVisible(b, key, m)).length : st.unread.length;
  rq.sendJson({ ok: true, key, markedCount, unreadCount, readThroughSeq: b.readThroughSeqV2(st), wakeConfig: next, wakeSafety: b.computeWakeSafetyV2(next) });
}

export async function waitForMessages(b, rq) {
  const body = await rq.readBody();
  const key = String(body.key ?? '').trim();
  if (!key) { rq.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
  if (body.purpose !== undefined && !['messages', 'reply'].includes(body.purpose)) {
    rq.sendJson({ ok: false, error: 'purpose 必须是 messages（等后续消息）或 reply（回复前短静默）' }, 400);
    return;
  }
  const replyWait = body.purpose === 'reply';
  if (rq.req.headers['x-agent-token'] && !b.agentTokenOk(key, rq.req.headers['x-agent-token'])) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2SessionAllowed(key)) { rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2ToolEnabled('waitMessages')) { rq.sendJson({ ok: false, error: '工具未启用：qq_wait_for_messages' }, 403); return; }
  const isAgent = rq.namespace === 'agent' || Boolean(rq.req.headers['x-agent-token'] || rq.req.headers['x-agent-call']);
  const visibleUnreadCount = (state) => isAgent ? state.unread.filter((m) => modelMessageVisible(b, key, m)).length : state.unread.length;
  if (b.socialV2.paused && (!rq.toolPolicy || b.modeForKey(key) === 'reserved2')) {
    const st = b.getSocialV2State(key);
    rq.sendJson({ ok: true, key, paused: true, arrived: false, timeout: false, waitedMs: 0, newMessages: [], readThroughSeq: b.readThroughSeqV2(st), unreadCount: visibleUnreadCount(st) });
    return;
  }
  const waitCfg = b.cfg.socialV2?.wait ?? {};
  const minNew = Math.max(1, Math.round(Number(body.minNewMessages) || 1));
  const defaultMs = Number(waitCfg.defaultMs) || 30000;
  const minMs = Math.max(100, Number(waitCfg.minMs) || 5000);
  const maxMs = Math.max(minMs, Number(waitCfg.maxMs) || 600000);
  const timeoutMs = Math.min(maxMs, Math.max(minMs, Math.round(Number(body.timeoutMs) || defaultMs)));
  const st = b.getSocialV2State(key);
  const leaseKey = canonicalV2Key(key) ?? key;
  if (b.activeWaits.has(leaseKey) && Date.now() - b.activeWaits.get(leaseKey) < b.ACTIVE_WAIT_LEASE_MS) {
    const waitUntil = b.activeWaits.get(leaseKey) + b.ACTIVE_WAIT_LEASE_MS;
    rq.sendJson({
      ok: false,
      error: '该会话已有一个等待中的 qq_wait_for_messages，请等待它结束；不要立刻重试（重试只会再拿到同样的拒绝）。',
      retryAfterMs: Math.max(0, waitUntil - Date.now()),
      hint: '若你只是要完成沉睡前观察：静候即可，观察窗口会随时间自然届满，不需要再发等待。'
    }, 429);
    return;
  }
  const leaseStamp = Date.now();
  b.activeWaits.set(leaseKey, leaseStamp);
  const finishWait = () => { if (b.activeWaits.get(leaseKey) === leaseStamp) b.activeWaits.delete(leaseKey); };
  let aborted = false;
  const abort = () => { aborted = true; finishWait(); };
  rq.req.on('close', abort);
  rq.res.on('close', abort);
  try {
    const minQuietAfterNewMs = Number.isFinite(Number(waitCfg.minQuietAfterNewMs)) ? Math.max(0, Number(waitCfg.minQuietAfterNewMs)) : 10000;
    const suggestedQuietMs = Math.max(b.suggestQuietMsV2(st, key), minQuietAfterNewMs);
    const rawQuietMs = body.quietMs != null ? Number(body.quietMs) : suggestedQuietMs;
    const maxQuietMs = Math.max(minQuietAfterNewMs, Math.min(120000, Number(waitCfg.maxMs) || 600000));
    const quietMs = Math.min(maxQuietMs, Math.max(minQuietAfterNewMs, Math.round(rawQuietMs) || 0));
    b.cancelPendingWakeV2(key, st);
    b.cancelReplyCheckV2(key);
    const requestSeq = st.lastUnreadSeq || 0;
    const baseline = replyWait && (b.v2ToolEnabled('getUnread') || b.v2ToolEnabled('getRecent')) ? b.readThroughSeqV2(st) : requestSeq;
    const start = Date.now();
    let arrived = false;
    let lastNewAt = 0;
    if (replyWait) {
      const incomingAt = () => {
        const value = Number(st.lastIncomingAt);
        return Number.isFinite(value) && value > 0 ? Math.min(value, Date.now()) : start;
      };
      lastNewAt = incomingAt();
      let observedSeq = st.lastUnreadSeq || 0;
      while (!aborted && Date.now() - start < timeoutMs) {
        if ((st.lastUnreadSeq || 0) !== observedSeq) {
          observedSeq = st.lastUnreadSeq || 0;
          lastNewAt = incomingAt();
        }
        const remaining = quietMs - (Date.now() - lastNewAt);
        if (remaining <= 0) break;
        await b.sleep(Math.max(1, Math.min(100, remaining, timeoutMs - (Date.now() - start))));
      }
      lastNewAt = incomingAt();
      arrived = (st.lastUnreadSeq || 0) > baseline;
    } else while (Date.now() - start < timeoutMs && !aborted) {
      let nowSeq = st.lastUnreadSeq || 0;
      if (nowSeq - baseline >= minNew) {
        arrived = true;
        lastNewAt = Date.now();
        while (Date.now() - lastNewAt < quietMs && Date.now() - start < timeoutMs + maxQuietMs + 5000 && !aborted) {
          if ((st.lastUnreadSeq || 0) > nowSeq) {
            nowSeq = st.lastUnreadSeq || 0;
            lastNewAt = Date.now();
          }
          await b.sleep(200);
        }
        break;
      }
      await b.sleep(Math.min(300, timeoutMs - (Date.now() - start)));
    }
    const waitedMs = Date.now() - start;
    if (b.socialV2.conversations.get(canonicalV2Key(key)) !== st ||
        (rq.req.headers['x-agent-token'] && ((!rq.toolPolicy && b.modeForKey(key) !== 'reserved2') || ((!rq.toolPolicy || b.modeForKey(key) === 'reserved2') && (b.socialV2.paused || b.cfg.socialV2?.enabled === false))
          || !b.agentTokenOk(key, rq.req.headers['x-agent-token']) || !b.v2SessionAllowed(key) || !b.v2ToolEnabled('waitMessages')))) {
      rq.sendJson({ ok: false, error: '等待期间会话已重置或权限已变化，请重新读取会话' }, 403);
      return;
    }
    if (aborted) {
      rq.sendJson({ ok: false, error: '等待已取消' }, 499);
      return;
    }
    rq.assertCurrent?.();
    const preSleepWaitMs = Math.max(0, Number(b.cfg.socialV2?.wake?.preSleepWaitMs) || 300000);
    const preSleepBlocked = b.preSleepWaitBlockedV2(st);
    const preSleepRemainingMs = preSleepBlocked
      ? Math.max(0, preSleepWaitMs - ((st.lastIncomingAt || 0) ? Date.now() - st.lastIncomingAt : 0))
      : 0;
    const preSleepCountsAsObservation = !replyWait && timeoutMs >= preSleepWaitMs;
    const quiet = (replyWait || (arrived && quietMs > 0)) && (Date.now() - lastNewAt >= quietMs);
    const preSleepAttempt = !replyWait && timeoutMs >= preSleepWaitMs;
    const preSleepSatisfiedNow = !replyWait && (!arrived
      ? waitedMs >= preSleepWaitMs
      : (quiet && (Date.now() - lastNewAt) >= preSleepWaitMs));
    if (preSleepSatisfiedNow) {
      st.preSleepWaitSatisfiedAt = Date.now();
      st.preSleepWaitObservedAt = 0;
      st.preSleepWaitAccumMs = 0;
    } else if (!replyWait && !arrived) {
      st.preSleepWaitAccumMs = 0;
    } else if (!replyWait) {
      if (preSleepAttempt) {
        st.preSleepWaitObservedAt = Date.now();
      }
      st.preSleepWaitAccumMs = 0;
    }
    if (!replyWait) b.saveSocialV2State();
    const history = replyWait
      ? [...(b.v2ToolEnabled('getUnread') ? st.unread : []),
        ...(b.v2ToolEnabled('getRecent') ? st.recentMessages : [])]
      : (Array.isArray(st.recentMessages) ? st.recentMessages : []);
    const watermarkAtRequest = b.readThroughSeqV2(st);
    const pendingFloor = Math.min(baseline, watermarkAtRequest);
    const fullPending = [...new Map(history
      .filter((m) => m && !m.isSelf && modelMessageVisible(b, key, m) && (m.seq || 0) > pendingFloor)
      .map((m) => [m.seq, m])).values()].sort((a, b) => a.seq - b.seq);
    const waitCap = Math.min(50, Math.max(12, Number(b.cfg.socialV2?.context?.unreadLimit) || 30));
    const pending = fullPending.length > waitCap ? fullPending.slice(0, waitCap) : fullPending;
    const pendingTruncated = fullPending.length > pending.length;
    const newMessages = replyWait ? pending : (arrived ? pending : []);
    const readThroughSeq = rq.req.headers['x-agent-token'] ? b.noteModelMessagesV2(st, newMessages) : b.readThroughSeqV2(st);
    const lastNew = newMessages.length ? newMessages[newMessages.length - 1]
      : replyWait ? [...st.recentMessages].reverse().find((m) => m && !m.isSelf && modelMessageVisible(b, key, m)) : null;
    const lastMessageUnfinished = lastNew ? looksLikeUnfinished(String(lastNew.tail || lastNew.plain || lastNew.text || '')) : false;
    rq.sendJson({
      ok: true,
      key,
      purpose: replyWait ? 'reply' : 'messages',
      arrived,
      quiet,
      quietMs,
      suggestedQuietMs,
      speakerLikelyDone: quiet,
      lastMessageUnfinished,
      timeout: replyWait ? !quiet : !arrived || (quietMs > 0 && !quiet && Date.now() - start >= timeoutMs),
      waitedMs,
      preSleepWaitSatisfied: preSleepSatisfiedNow,
      preSleepWaitObserved: !replyWait && !!st.preSleepWaitObservedAt,
      ...(pendingTruncated ? { partial: true } : {}),
      ...(!replyWait ? { preSleepWaitMs, preSleepWaitRemainingMs: preSleepRemainingMs } : {}),
      ...(!replyWait ? {
        canSleepNow: !preSleepBlocked,
        countsAsObservation: preSleepCountsAsObservation,
        hint: preSleepBlocked
          ? `还不能收尾：还需约 ${Math.ceil(preSleepRemainingMs / 1000)} 秒没有新消息。要完成沉睡前观察，请用 qq_wait_for_messages(timeoutMs=${preSleepWaitMs}) 一次等满——更短的 timeoutMs 不算观察，满足不了闸门（本次 ${Math.round(timeoutMs)}ms ${preSleepCountsAsObservation ? '达标' : '不达标'}）。`
          : '现在可以直接收尾：qq_mark_read(throughSeq=已读水位) 或 qq_set_wake_config(throughSeq=已读水位, config=…)。不用再等一轮。'
      } : {}),
      newMessages,
      readThroughSeq,
      unreadCount: visibleUnreadCount(st)
    });
  } finally {
    finishWait();
    rq.req.off?.('close', abort);
    rq.res.off?.('close', abort);
  }
}

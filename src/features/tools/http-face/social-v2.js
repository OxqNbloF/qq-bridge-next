import { sendPoke } from '../../../capabilities/interaction/actions.js';
import { sendBurst, sendMessage } from '../../../capabilities/messaging/actions.js';
import { markRead, setWakeConfig } from '../../../capabilities/wake-presence/actions.js';
import { readUnread, readRecent, readPrompt, readState } from '../../../capabilities/context-media/actions.js';
import { adaptLegacyConfig, syncConfigAliases } from '../../../infra/legacy-config.js';
// 二代仿真内部 Agent API：配置、状态、未读、唤醒、发送
import { ROUTE_NEXT } from '../../../infra/http/route-next.js';
import path from 'node:path';
import { canonicalV2Key } from '../../../policy/access.js';
import { readConfigObject, atomicWriteJson } from '../../../store/fs-atomic.js';

// 注册二代仿真 Agent API 路由
export function createToolSocialV2Routes(b) {
  return async function toolSocialV2Routes(rq) {
    // 二代仿真内部 Agent API
    if (rq.req.method === 'GET' && rq.url.pathname === '/api/agent/config') {
      rq.sendJson({ ok: true, config: b.cfg.socialV2 ?? {} });
      return;
    }
    if (rq.req.method === 'POST' && rq.url.pathname === '/api/agent/config') {
      const body = await rq.readBody();
      const configFile = path.join(b.ROOT, 'config.json');
      const file = adaptLegacyConfig(readConfigObject(configFile));
      // 没有保存过就用现在生效的配置打底，否则会把默认关的工具打开
      const fileV2 = (file.socialV2 && typeof file.socialV2 === 'object' && !Array.isArray(file.socialV2))
        ? file.socialV2
        : null;
      const current = fileV2 ? { ...fileV2, tools: { ...b.cfg.socialV2?.tools, ...fileV2.tools } } : b.cfg.socialV2 ?? {};
      const merged = { ...current, ...body };
      // 子对象须为非 null 对象，否则保留当前值，防绕过工具开关
      for (const sub of ['tools', 'wake', 'send', 'wait', 'proactive', 'sticker', 'feedback', 'context', 'voice']) {
        if (body[sub] !== undefined && (body[sub] === null || typeof body[sub] !== 'object' || Array.isArray(body[sub]))) {
          merged[sub] = current[sub] ?? {};
        }
      }
      // HTTP 接口不能更换可执行文件路径
      if (body.voice && typeof body.voice === 'object' && !Array.isArray(body.voice)) {
        if (Object.prototype.hasOwnProperty.call(body.voice, 'ffmpegPath')) {
          rq.sendJson({ ok: false, error: 'ffmpegPath 只能在本机 config.json 或 FFMPEG_PATH 中配置' }, 400);
          return;
        }
        const currentVoice = b.cfg.socialV2?.voice ?? {};
        merged.voice = { ...currentVoice, ...body.voice, ffmpegPath: currentVoice.ffmpegPath ?? '' };
      }
      if (merged.autoReplyCheckMs !== undefined) {
        const n = Number(merged.autoReplyCheckMs);
        merged.autoReplyCheckMs = Number.isFinite(n) ? Math.max(1000, Math.round(n)) : (current.autoReplyCheckMs ?? 30000);
      }
      // tools：只接受布尔开关
      const toolFlags = ['getPrompt', 'getUnread', 'getRecent', 'socialState', 'sendGroup', 'sendPrivate', 'reply', 'sendBurst', 'sendMessage', 'waitMessages', 'feedback', 'getMyRecent', 'getMessageDetail', 'getActiveMembers', 'setWakeConfig', 'markRead', 'memory', 'getImages', 'getForwardMsg', 'sendPoke', 'listStickers', 'getStickerImage', 'sendSticker', 'setStickerRemark', 'stickerNote', 'collectSticker', 'getSelfImage', 'sendVoice'];
      if (body.tools && typeof body.tools === 'object') {
        merged.tools = { ...(current.tools ?? {}), ...body.tools };
        for (const k of toolFlags) {
          if (typeof merged.tools[k] !== 'boolean') merged.tools[k] = current.tools?.[k] !== false;
        }
      }
      // wake：把数字和文字列表统一成一样的格式
      if (body.wake && typeof body.wake === 'object') {
        merged.wake = { ...(current.wake ?? {}), ...body.wake };
        for (const k of ['sleepMinMs', 'sleepMaxMs', 'recommendedSleepMinMs', 'recommendedSleepMaxMs', 'recommendedProbability', 'batchWindowMs', 'maxWakePerMinute', 'maxWakePerHour', 'noActionLimit', 'maxWakeConfigReminders', 'preSleepWaitMs']) {
          if (merged.wake[k] !== undefined) {
            const n = Number(merged.wake[k]);
            merged.wake[k] = Number.isFinite(n) ? n : current.wake?.[k] ?? 0;
            // 毫秒/次数非负取整，概率单独 clamp
            if (k !== 'recommendedProbability') merged.wake[k] = Math.max(0, Math.round(merged.wake[k]));
          }
        }
        if (merged.wake.recommendedProbability !== undefined) merged.wake.recommendedProbability = Math.min(1, Math.max(0, Number(merged.wake.recommendedProbability) || 0));
        if (merged.wake.preSleepWaitEnabled !== undefined) merged.wake.preSleepWaitEnabled = merged.wake.preSleepWaitEnabled === true;
        if (merged.wake.recommendedDefaultInfinite !== undefined) merged.wake.recommendedDefaultInfinite = merged.wake.recommendedDefaultInfinite === true;
        if (merged.wake.recommendedPoke !== undefined) merged.wake.recommendedPoke = merged.wake.recommendedPoke === true;
        if (merged.wake.recommendedKeywords !== undefined) {
          merged.wake.recommendedKeywords = (Array.isArray(merged.wake.recommendedKeywords) ? merged.wake.recommendedKeywords : String(merged.wake.recommendedKeywords).split(/[,，\s]+/)).map(String).filter(Boolean);
        }
        if (merged.wake.defaultMode !== 'active') merged.wake.defaultMode = 'diving';
        if (merged.wake.recommendedHint !== undefined) merged.wake.recommendedHint = String(merged.wake.recommendedHint ?? '');
      }
      // send：把数字统一成正常数值
      if (body.send && typeof body.send === 'object') {
        merged.send = { ...(current.send ?? {}), ...body.send };
        for (const k of ['burstMaxMessages', 'burstIntervalMinMs', 'burstIntervalMaxMs', 'longGapProbability', 'longGapMinMs', 'longGapMaxMs', 'maxSendPerMinute', 'maxSendPerHour', 'maxMessageChars', 'maxGapMs', 'gapBaseMs', 'gapPerCharMs']) {
          if (merged.send[k] !== undefined) {
            const n = Number(merged.send[k]);
            merged.send[k] = Number.isFinite(n) ? n : current.send?.[k] ?? 0;
            // 次数/毫秒/字符数非负取整，概率单独 clamp
            if (k !== 'longGapProbability') merged.send[k] = Math.max(0, Math.round(merged.send[k]));
          }
        }
        if (merged.send.longGapProbability !== undefined) merged.send.longGapProbability = Math.min(1, Math.max(0, Number(merged.send.longGapProbability) || 0));
        if (merged.send.burstEnabled !== undefined) merged.send.burstEnabled = merged.send.burstEnabled === true;
        if (merged.send.recommendedHint !== undefined) merged.send.recommendedHint = String(merged.send.recommendedHint ?? '');
      }
      // wait：把数字统一成正常数值
      if (body.wait && typeof body.wait === 'object') {
        merged.wait = { ...(current.wait ?? {}), ...body.wait };
        for (const k of ['defaultMs', 'minMs', 'maxMs', 'defaultQuietMs', 'minQuietAfterNewMs']) {
          if (merged.wait[k] !== undefined) {
            const n = Number(merged.wait[k]);
            merged.wait[k] = Number.isFinite(n) ? Math.max(0, Math.round(n)) : current.wait?.[k] ?? 5000;
          }
        }
      }
      // proactive：主动机会参数
      if (body.proactive && typeof body.proactive === 'object') {
        merged.proactive = { ...(current.proactive ?? {}), ...body.proactive };
        for (const k of ['checkIntervalMinMs', 'checkIntervalMaxMs', 'idleThresholdMs', 'probability']) {
          if (merged.proactive[k] !== undefined) {
            const n = Number(merged.proactive[k]);
            merged.proactive[k] = Number.isFinite(n) ? n : current.proactive?.[k] ?? 0;
            // 毫秒非负取整，概率单独 clamp
            if (k !== 'probability') merged.proactive[k] = Math.max(0, Math.round(merged.proactive[k]));
          }
        }
        if (merged.proactive.enabled !== undefined) merged.proactive.enabled = merged.proactive.enabled === true;
        if (merged.proactive.probability !== undefined) merged.proactive.probability = Math.min(1, Math.max(0, Number(merged.proactive.probability) || 0));
      }
      // sticker：把表情参数统一成一样的格式
      if (body.sticker && typeof body.sticker === 'object') {
        merged.sticker = { ...(current.sticker ?? {}), ...body.sticker };
        if (merged.sticker.enabled !== undefined) merged.sticker.enabled = merged.sticker.enabled === true;
        for (const k of ['syncTtlMs', 'maxListCount', 'promptMaxStickers']) {
          if (merged.sticker[k] !== undefined) {
            const n = Number(merged.sticker[k]);
            merged.sticker[k] = Number.isFinite(n) ? Math.max(0, Math.round(n)) : current.sticker?.[k] ?? 0;
          }
        }
        if (merged.sticker.maxListCount !== undefined) merged.sticker.maxListCount = Math.min(500, Math.max(1, merged.sticker.maxListCount));
        if (merged.sticker.promptMaxStickers !== undefined) merged.sticker.promptMaxStickers = Math.min(30, Math.max(1, merged.sticker.promptMaxStickers));
        if (merged.sticker.includeInPrompt !== undefined) merged.sticker.includeInPrompt = merged.sticker.includeInPrompt === true;
        if (body.sticker.collect && typeof body.sticker.collect === 'object') {
          merged.sticker.collect = { ...(current.sticker?.collect ?? {}), ...body.sticker.collect };
          if (merged.sticker.collect.enabled !== undefined) merged.sticker.collect.enabled = merged.sticker.collect.enabled === true;
          for (const k of ['maxPerMinute', 'maxPerHour', 'maxRemarkChars']) {
            if (merged.sticker.collect[k] !== undefined) {
              const n = Number(merged.sticker.collect[k]);
              merged.sticker.collect[k] = Number.isFinite(n) ? Math.max(0, Math.round(n)) : current.sticker?.collect?.[k] ?? 0;
            }
          }
        }
      }
      // feedback：把数字和开关统一成正常值
      if (body.feedback && typeof body.feedback === 'object') {
        merged.feedback = { ...(current.feedback ?? {}), ...body.feedback };
        if (merged.feedback.maxLength !== undefined) {
          const n = Number(merged.feedback.maxLength);
          merged.feedback.maxLength = Number.isFinite(n) ? Math.max(1, Math.round(n)) : current.feedback?.maxLength ?? 500;
        }
        if (merged.feedback.notifyOwnerOnError !== undefined) merged.feedback.notifyOwnerOnError = merged.feedback.notifyOwnerOnError === true;
      }
      // context：把数字统一成正常数值
      if (body.context && typeof body.context === 'object') {
        merged.context = { ...(current.context ?? {}), ...body.context };
        for (const k of ['recentLimit', 'unreadLimit', 'contextWindow']) {
          if (merged.context[k] !== undefined) {
            const n = Number(merged.context[k]);
            merged.context[k] = Number.isFinite(n) ? Math.max(1, Math.round(n)) : current.context?.[k] ?? 20;
          }
        }
        for (const [name, fallback, min, max] of [['wakeMessageLimit', 12, 1, 100], ['wakeRecentLimit', 4, 0, 20], ['wakeMaxChars', 6000, 500, 20000]]) {
          const n = Number(merged.context[name] ?? fallback);
          merged.context[name] = Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
        }
        if (merged.context.inlineWakeMessages !== undefined) merged.context.inlineWakeMessages = merged.context.inlineWakeMessages === true;
      }
      if (merged.enabled !== undefined) merged.enabled = merged.enabled === true;
      if (merged.provideRecommendations !== undefined) merged.provideRecommendations = merged.provideRecommendations === true;
      if (merged.agentPreset !== undefined) merged.agentPreset = String(merged.agentPreset ?? '');
      file.socialV2 = merged;
      atomicWriteJson(configFile, syncConfigAliases(file));
      b.cfg.socialV2 = { ...(b.cfg.socialV2 ?? {}), ...merged };
      // 只有影响默认唤醒的字段变了才同步到使用默认配置的会话
      const WAKE_DEFAULT_KEYS = [
        'defaultMode', 'recommendedDefaultInfinite',
        'recommendedSleepMinMs', 'recommendedSleepMaxMs',
        'recommendedProbability', 'recommendedKeywords',
        'recommendedAtMention', 'recommendedNameMention', 'recommendedQuestion', 'recommendedPoke',
        'sleepMinMs', 'sleepMaxMs', 'batchWindowMs'
      ];
      const wakeDefaultChanged = body.wake && typeof body.wake === 'object' &&
        WAKE_DEFAULT_KEYS.some((k) => Object.prototype.hasOwnProperty.call(body.wake, k));
      if (wakeDefaultChanged) b.refreshAllDefaultWakeConfigsV2();
      b.log('控制台：二代仿真配置已更新');
      rq.sendJson({ ok: true, config: b.cfg.socialV2 });
      return;
    }
    if (rq.req.method === 'GET' && rq.url.pathname === '/api/agent/activity') {
      rq.sendJson({ ok: true, paused: b.socialV2.paused });
      return;
    }
    if (rq.req.method === 'POST' && rq.url.pathname === '/api/agent/activity') {
      const body = await rq.readBody();
      const paused = body.paused === true;
      b.socialV2.paused = paused;
      if (paused) {
        b.clearAllSocialV2Timers();
        b.log('控制台：二代 AI 已暂停（唤醒/等待任务已停止）');
      } else {
        b.log('控制台：二代 AI 已恢复');
        for (const key of b.socialV2.conversations.keys()) {
        b.setupSleepTimerV2(key);
        b.scheduleProactiveCheckV2(key);
      }
      }
      b.saveSocialV2State();
      rq.sendJson({ ok: true, paused: b.socialV2.paused });
      return;
    }
    if (rq.req.method === 'POST' && rq.url.pathname === '/api/agent/reset') {
      b.sessionEpoch++;
      b.sessionPromises.clear();
      b.clearAllSocialV2Timers();
      b.drainAllPromptQueues('二代状态已重置');
      b.forgetConversationMemory(); // 先清全部会话记忆，再删会话状态
      const allKeys = new Set([...b.socialV2.conversations.keys(), ...Object.keys(b.state.backendSessions ?? {})]);
      for (const key of allKeys) {
        b.backendRuntime?.resetSession(key);
        const sid = b.state.sessions[key];
        if (sid) {
          delete b.state.sessions[key];
          // 先让 DSH 停下该会话的工作，否则输出被丢、token 白烧
          b.stopRetiredSessionWork(sid, key);
          b.sessionModels.delete(sid);
          b.modelAppliedSessions.delete(sid);
          b.reverse.delete(sid);
          b.forgetDeliveryCursor(sid);
          b.collectors.delete(sid);
          b.v2TurnStartAt.delete(sid);
          b.turnLeaseNoted.delete(sid);
          b.toolCallNames.delete(sid);
          b.pendingSendToolCalls.delete(sid);
          b.sendToolSucceededSessions.delete(sid);
          // 退订事件，否则重连时会重新 follow
          b.api.events.forget?.(sid);
        }
        delete b.state.sessionPolicies[key];
        b.forgetAgentToken(key);
        b.socialV2.conversations.delete(key);
        b.seenForwardIds.delete(key);
      }
      b.saveState();
      b.pendingWakeKeys.clear();
      b.clearAllPendingWakeLeases();
      b.wakeConfigUpdatedKeys.clear();
      b.markReadCalledKeys.clear();
      b.wakeConfigMissCount.clear();
      b.socialV2.paused = false;
      // 统一走存储写入；只读模式下不会覆盖文件
      b.saveSocialV2State();
      b.log('控制台：二代 AI 状态已重置（会话、定时器、唤醒配置已清空，工具日志保留）');
      rq.sendJson({ ok: true });
      return;
    }
    if (rq.req.method === 'GET' && rq.url.pathname === '/api/agent/state') {
      return readState(b, rq);
    }
    if (rq.req.method === 'GET' && rq.url.pathname === '/api/agent/prompt') {
      return readPrompt(b, rq);
    }
    if (rq.req.method === 'GET' && rq.url.pathname === '/api/agent/unread') {
      return readUnread(b, rq);
    }
    if (rq.req.method === 'GET' && rq.url.pathname === '/api/agent/recent') {
      return readRecent(b, rq);
    }
    if (rq.req.method === 'POST' && rq.url.pathname === '/api/agent/mark-read') {
      return markRead(b, rq);
    }
    if (rq.req.method === 'POST' && rq.url.pathname === '/api/agent/wake-config') {
      return setWakeConfig(b, rq);
    }
    if (rq.req.method === 'GET' && rq.url.pathname === '/api/agent/states') {
      const list = [];
      for (const [key, st] of b.socialV2.conversations) {
        list.push({
          key,
          wakeConfig: st.wakeConfig,
          unreadCount: st.unread.length,
          recentCount: st.recentMessages.length,
          lastWakeReason: st.lastWakeReason,
          lastAiReplyAt: st.lastAiReplyAt,
          noActionCount: st.wakeConfig.noActionCount || 0
        });
      }
      rq.sendJson({ ok: true, conversations: list });
      return;
    }
    if (rq.req.method === 'POST' && rq.url.pathname === '/api/agent/wake') {
      const body = await rq.readBody();
      const key = String(body.key ?? '').trim();
      const reason = String(body.reason ?? 'admin').trim() || 'admin';
      if (!key) { rq.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
      if (!rq.toolPolicy && b.modeForKey(key) !== 'reserved2') { rq.sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403); return; }
      const keyMatch = /^(group|private):(\d+)$/.exec(key);
      if (!keyMatch) { rq.sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return; }
      const kind = keyMatch[1];
      const id = Number(keyMatch[2]);
      if (!Number.isFinite(id) || id <= 0 || !b.modeAllowed(key, kind, id, b.cfg, b.currentMode)) {
        rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return;
      }
      const st = b.getSocialV2State(key);
      b.cancelPendingWakeV2(key, st);
      // 首次唤醒必须走 bootstrap，否则会话永远拿不到引导
      const firstWake = !st.bootstrapSent;
      if (firstWake) st.bootstrapSent = true;
      const effectiveReason = firstWake ? 'bootstrap' : reason;
      b.saveSocialV2State();
      // 不 await，但必须挂 catch 防 unhandledRejection
      void b.sendWakePromptV2(key, effectiveReason).catch((error) => b.log(`[reserved2] 手动唤醒异常 ${key}:`, error?.message ?? error));
      b.log(`控制台：手动唤醒 ${key}（${effectiveReason}${firstWake && reason !== effectiveReason ? `，首次唤醒，请求原因 ${reason} 已升级为 bootstrap` : ''}）`);
      rq.sendJson({ ok: true, key, reason: effectiveReason, requestedReason: reason, firstWake });
      return;
    }
    // 每个聊天的初始提示词：只有控制台能改，第一次叫醒时写进去
    if (rq.url.pathname === '/api/agent/initial-prompt' && (rq.req.method === 'GET' || rq.req.method === 'POST')) {
      if (rq.req.method === 'GET') {
        const key = String(rq.url.searchParams.get('key') ?? '').trim();
        if (!key) {
          const entries = [...b.initialPrompts.entries()]
            .map(([entryKey, entry]) => ({
              key: entryKey,
              chars: entry.text.length,
              createdAt: entry.createdAt || 0,
              updatedAt: entry.updatedAt || 0,
              preview: entry.text.replace(/\s+/g, ' ').slice(0, 80)
            }))
            .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
          rq.sendJson({ ok: true, entries, maxChars: b.initialPromptMaxChars(), writable: b.initialPromptsWritable });
          return;
        }
        const canonical = canonicalV2Key(key);
        if (!canonical) { rq.sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return; }
        const entry = b.initialPrompts.get(canonical) ?? null;
        rq.sendJson({
          ok: true,
          key: canonical,
          exists: !!entry,
          text: entry?.text ?? '',
          createdAt: entry?.createdAt || 0,
          updatedAt: entry?.updatedAt || 0,
          maxChars: b.initialPromptMaxChars(),
          writable: b.initialPromptsWritable
        });
        return;
      }
      const body = await rq.readBody();
      const key = String(body.key ?? '').trim();
      const explicitDelete = body.delete === true;
      // 缺 text 不当作清空，防误删
      if (!explicitDelete && typeof body.text !== 'string') {
        rq.sendJson({ ok: false, error: 'text 必须是字符串（留空表示删除），或用 delete:true 显式删除' }, 400);
        return;
      }
      const result = b.setInitialPrompt(key, explicitDelete ? '' : body.text);
      if (!result.ok) { rq.sendJson({ ok: false, error: result.error }, result.statusCode ?? 400); return; }
      b.log(`控制台：${result.deleted ? '已删除' : '已保存'}会话初始提示词 ${result.key}${result.deleted ? '' : `（${result.chars} 字符，仅首次唤醒注入）`}`);
      rq.sendJson({
        ok: true,
        key: result.key,
        deleted: result.deleted,
        chars: result.chars,
        exists: !!result.entry,
        updatedAt: result.entry?.updatedAt || 0,
        maxChars: b.initialPromptMaxChars()
      });
      return;
    }
    if (rq.req.method === 'POST' && rq.url.pathname === '/api/agent/send-burst') {
      return sendBurst(b, rq);
    }
    if (rq.req.method === 'POST' && rq.url.pathname === '/api/agent/send-message') {
      return sendMessage(b, rq);
    }
    if (rq.req.method === 'POST' && rq.url.pathname === '/api/agent/send-poke') {
      return sendPoke(b, rq);
    }
    return ROUTE_NEXT;
  };
}

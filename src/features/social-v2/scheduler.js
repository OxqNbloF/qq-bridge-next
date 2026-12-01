import { usesAgentWake } from '../../runtime/profile-resolver.js';
// 二代仿真唤醒调度：回复检查、忙判定、合并、定时器
import { boundedTimerDelay } from '../../infra/async.js';
import { wakePriority, isDirectedReason, isTimerReason } from '../../scheduler/trigger.js';

// 创建二代唤醒调度器
export function createSchedulerV2(b) {
  const enabled = (key) => usesAgentWake(b.cfg, key, b.modeForKey(key));
  const clearTimer = b.clearSchedulerTimer ?? b.clearTimeout;
  const setTimer = (key, slot, run, delay) => b.schedulerSetTimer ? b.schedulerSetTimer(key, slot, run, delay) : b.setTimeout(run, delay);
  function cancelPendingWakeV2(key, st = b.socialV2.conversations.get(key)) {
    const runtime = b.schedulerRuntime?.(key, st) ?? st;
    if (runtime?.pendingWakeTimer) clearTimer(runtime.pendingWakeTimer);
    if (runtime) { runtime.pendingWakeTimer = null; runtime.pendingWakeReason = null; }
    b.turnEngine.cancelBatches(key);
  }

  // 取消会话的回复检查定时器
  function cancelReplyCheckV2(key) {
    const st = b.socialV2.conversations.get(key);
    const runtime = b.schedulerRuntime?.(key, st) ?? st;
    if (!st || !runtime.replyCheckTimer) return;
    clearTimer(runtime.replyCheckTimer);
    runtime.replyCheckTimer = null;
  }

  // 安排一次回复检查
  function scheduleReplyCheckV2(key) {
    if (b.cfg.socialV2?.enabled === false) return;
    if (b.socialV2.paused || !enabled(key)) return;
    const st = b.getSocialV2State(key);
    const runtime = b.schedulerRuntime?.(key, st) ?? st;
    // 已有唤醒在排队时不重复安排
    if (runtime.pendingWakeTimer || runtime.sleepTimer || runtime.replyCheckTimer || b.turnEngine.stats(key).state === 'batching') return;
    let delay = boundedTimerDelay(Number(b.cfg.socialV2?.autoReplyCheckMs) || 30000, 30000, 1000);
    const recent = Array.isArray(st.recentMessages) ? st.recentMessages : [];
    const recentSelf = recent.filter((m) => m && m.isSelf && Date.now() - Number(m.time || 0) < 15000);
    const askedQuestion = recentSelf.some((m) => /[?？吗呢怎么有没有能不能]/.test(String(m.text || m.plain || '')));
    if (askedQuestion) delay = Math.round(delay * 1.5);
    if (recentSelf.length >= 3) delay = Math.round(delay * 1.3);
    delay = boundedTimerDelay(delay, 30000, 1000);
    runtime.replyCheckTimer = setTimer(key, 'replyCheckTimer', () => {
      runtime.replyCheckTimer = null;
      void b.sendWakePromptV2(key, 'replyCheck').catch((error) => b.log(`[reserved2] replyCheck 唤醒异常 ${key}:`, error?.message ?? error));
    }, delay);
    runtime.replyCheckTimer.unref?.();
    b.log(`[reserved2] 已安排回复检查唤醒 ${key}，${Math.round(delay / 1000)}s 后检查`);
  }

  /** 会话此刻忙的原因，仅用于日志 */
  function busyReasonV2(key, st) {
    const runtime = b.schedulerRuntime?.(key, st) ?? st;
    if (b.turnEngine.isBusy(key)) return 'turnEngine';
    if (runtime?.pendingWakeTimer) return 'pendingWakeTimer';
    if (b.pendingWakeKeys.has(key)) return 'pendingWakeKey';
    const q = b.promptQueues.get(key);
    if (q?.running) return 'promptRunning';
    if (q && q.queue.length > 0) return 'promptQueued';
    const sid = b.state.sessions[key];
    if (sid) {
      const busy = b.isSessionTurnBusy ? b.isSessionTurnBusy(sid)
        : (Number.isFinite(Number(b.v2TurnStartAt.get(sid))) && Number(b.v2TurnStartAt.get(sid)) > 0 && Date.now() - Number(b.v2TurnStartAt.get(sid)) < b.TURN_BUSY_LEASE_MS);
      if (busy) return 'turn';
    }
    return 'unknown';
  }

  // 判断会话此刻是否忙
  function isConversationBusyV2(key, st) {
    const runtime = b.schedulerRuntime?.(key, st) ?? st;
    if (b.turnEngine && b.turnEngine.stats(key).state !== 'idle') return true;
    if (st && runtime.pendingWakeTimer) return true;
    if (b.pendingWakeKeys.has(key)) return true;
    const q = b.promptQueues.get(key);
    if (q && (q.running || q.queue.length > 0)) return true;
    const sid = b.state.sessions[key];
    if (!sid) return false;
    // 按起始时间 + 租约判忙；无起始或超租约不算忙
    const startedAt = Number(b.v2TurnStartAt.get(sid));
    const hasTurn = Number.isFinite(startedAt) && startedAt > 0;
    const collector = b.collectors.has(sid);
    if (!hasTurn) return false;
    if (b.isSessionTurnBusy ? b.isSessionTurnBusy(sid) : Date.now() - startedAt < b.TURN_BUSY_LEASE_MS) return true;
    if (collector && !b.turnLeaseNoted.has(sid)) {
      b.turnLeaseNoted.add(sid);
      b.log(`[reserved2] 回合判忙租约已过期（${sid}，起始 ${Math.round((Date.now() - startedAt) / 60000)} 分钟前），解除忙碌；collector 保留，迟到回复仍会 flush`);
    }
    return false;
  }

  function wakePriorityV2(reason) { return wakePriority(reason); }
  function isDirectedWakeReason(reason) { return isDirectedReason(reason); }
  function isTimerWakeReason(reason) { return isTimerReason(reason); }

  // 安排一次唤醒，合并窗口内按优先级合并
  function scheduleWakeV2(key, reason, decision = null) {
    if (b.cfg.socialV2?.enabled === false || !enabled(key)) return;
    if (b.socialV2.paused) return;
    if (!b.isSessionAllowedInCurrentMode(key)) {
      b.log(`[reserved2] 跳过计划唤醒 ${key}（${reason}）：会话已不在当前模式允许范围内`);
      return;
    }
    const st = b.getSocialV2State(key);
    const runtime = b.schedulerRuntime?.(key, st) ?? st;
    cancelReplyCheckV2(key);
    if (runtime.sleepTimer) { clearTimer(runtime.sleepTimer); runtime.sleepTimer = null; }
    const batchMs = boundedTimerDelay(Number(st.wakeConfig?.batchWindowMs) || 8000, 8000, 1000, 3600000);
    void b.scheduleWakeTurn(key, reason, batchMs, decision).catch((error) => b.log(`[scheduler] 唤醒调度失败 ${key}:`, error?.message ?? error));
  }

  /**
   * 回合结束后补发繁忙期暂存的唤醒：点名类必补，
   * 定时器类不看未读，否则到点唤醒会被吞掉
   */
  function replayPendingWakeReasonsV2(key) {
    void b.turnEngine.replay();
  }

  // 按 sleepUntil 设置有限睡眠定时器
  function setupSleepTimerV2(key) {
    if (b.cfg.socialV2?.enabled === false || !enabled(key)) return;
    if (!b.isSessionAllowedInCurrentMode(key)) return;
    const st = b.getSocialV2State(key);
    const runtime = b.schedulerRuntime?.(key, st) ?? st;
    cancelReplyCheckV2(key); // 有限睡眠已接管，取消回复检查
    if (runtime.sleepTimer) {
      clearTimer(runtime.sleepTimer);
      runtime.sleepTimer = null;
    }
    if (b.socialV2.paused) return;
    const wc = st.wakeConfig;
    if (!wc || wc.infinite || !wc.sleepUntil) return;
    const until = Date.parse(wc.sleepUntil);
    if (!Number.isFinite(until)) return;
    const delay = until - Date.now();
    if (delay <= 0) {
      void b.sendWakePromptV2(key, 'timeout').catch((error) => b.log(`[reserved2] 睡眠到期唤醒异常 ${key}:`, error?.message ?? error));
      return;
    }
    // 超长定时器分 100 秒小步续期，防溢出和时钟跳变
    runtime.sleepTimer = setTimer(key, 'sleepTimer', () => {
      runtime.sleepTimer = null;
      void b.sendWakePromptV2(key, 'timeout').catch((error) => b.log(`[reserved2] 睡眠到期唤醒异常 ${key}:`, error?.message ?? error));
    }, delay);
    runtime.sleepTimer.unref?.();
    b.log(`[reserved2] 设置有限潜水定时器 ${key}，剩余 ${Math.round(delay / 1000)}s`);
  }

  // 取消主动机会定时器
  function cancelProactiveCheckV2(key) {
    const st = b.socialV2.conversations.get(key);
    const runtime = b.schedulerRuntime?.(key, st) ?? st;
    if (!st || !runtime.proactiveTimer) return;
    clearTimer(runtime.proactiveTimer);
    runtime.proactiveTimer = null;
  }

  // 安排下一次主动机会检查
  function scheduleProactiveCheckV2(key) {
    if (b.cfg.socialV2?.proactive?.enabled === false) return;
    if (b.socialV2.paused || !enabled(key)) return;
    if (!b.isSessionAllowedInCurrentMode(key)) return;
    const st = b.getSocialV2State(key);
    const runtime = b.schedulerRuntime?.(key, st) ?? st;
    if (runtime.proactiveTimer) return;
    const p = b.cfg.socialV2?.proactive ?? {};
    const min = boundedTimerDelay(Number(p.checkIntervalMinMs) || 1800000, 1800000, 60000);
    const max = boundedTimerDelay(Number(p.checkIntervalMaxMs) || 5400000, 5400000, min);
    const delay = boundedTimerDelay(Math.floor(min + Math.random() * (max - min)), min, 60000);
    runtime.proactiveTimer = setTimer(key, 'proactiveTimer', () => {
      runtime.proactiveTimer = null;
      b.ensureWakeableV2(st, { key });
      const idleThreshold = Number(p.idleThresholdMs) || 15 * 60 * 1000;
      const idle = Date.now() - (st.lastIncomingAt || 0);
      const probBase = Number(p.probability);
      let prob = Math.min(1, Math.max(0, Number.isFinite(probBase) ? probBase : 0.4));
      const pendingThoughts = Array.isArray(st.pendingThoughts) ? st.pendingThoughts.filter((t) => t && (!t.expiresAt || Date.now() < Number(t.expiresAt))).length : 0;
      if (pendingThoughts > 0) prob = Math.min(1, prob * 1.4);
      if (st.lastAiReplyAt && Date.now() - Number(st.lastAiReplyAt) < 30 * 60 * 1000) prob *= 0.5;
      const hour = new Date().getHours();
      if (hour >= 23 || hour < 8) prob *= 0.3;
      const recent = Array.isArray(st.recentMessages) ? st.recentMessages : [];
      const aiCount = recent.filter((m) => m && m.isSelf && Date.now() - Number(m.time || 0) < 60 * 60 * 1000).length;
      if (aiCount >= 5) prob *= 0.3;
      if (idle >= idleThreshold && Math.random() < prob && !isConversationBusyV2(key, st)) {
        void b.sendWakePromptV2(key, 'proactiveCheck').catch((error) => b.log(`[reserved2] proactive 唤醒异常 ${key}:`, error?.message ?? error));
      }
      scheduleProactiveCheckV2(key);
    }, delay);
    runtime.proactiveTimer.unref?.();
    b.log(`[reserved2] 已安排主动机会检查 ${key}，约 ${Math.round(delay / 60000)}min 后`);
  }

  // 清掉某会话的全部二代定时器
  function clearSocialV2Timers(key, { skipEngineCancel = false } = {}) {
    if (!skipEngineCancel) b.cancelScheduledTurns?.(key, 'timers-cleared');
    const st = b.socialV2.conversations.get(key);
    const runtime = b.schedulerRuntime?.(key, st) ?? st;
    if (!st) return;
    if (runtime.pendingWakeTimer) {
      clearTimer(runtime.pendingWakeTimer);
      runtime.pendingWakeTimer = null;
    }
    runtime.pendingWakeReason = null;
    if (runtime.sleepTimer) {
      clearTimer(runtime.sleepTimer);
      runtime.sleepTimer = null;
    }
    if (runtime.replyCheckTimer) {
      clearTimer(runtime.replyCheckTimer);
      runtime.replyCheckTimer = null;
    }
    if (runtime.proactiveTimer) {
      clearTimer(runtime.proactiveTimer);
      runtime.proactiveTimer = null;
    }
    if (runtime.rateLimitRetryTimer) {
      clearTimer(runtime.rateLimitRetryTimer);
      runtime.rateLimitRetryTimer = null;
    }
    if (Array.isArray(runtime.pendingWakeReasons)) runtime.pendingWakeReasons.length = 0;
  }

  // 清掉所有会话的二代定时器
  function clearAllSocialV2Timers() {
    for (const key of b.socialV2.conversations.keys()) clearSocialV2Timers(key);
    b.pendingWakeKeys.clear();
    b.wakeConfigUpdatedKeys.clear();
    b.markReadCalledKeys.clear();
    b.wakeConfigMissCount.clear();
    b.messageMediaStore.clear();
  }

  return { cancelPendingWakeV2, cancelReplyCheckV2, scheduleReplyCheckV2, busyReasonV2, isConversationBusyV2, wakePriorityV2, isDirectedWakeReason, isTimerWakeReason, scheduleWakeV2, replayPendingWakeReasonsV2, setupSleepTimerV2, cancelProactiveCheckV2, scheduleProactiveCheckV2, clearSocialV2Timers, clearAllSocialV2Timers };
}

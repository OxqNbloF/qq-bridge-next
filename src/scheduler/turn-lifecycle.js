import { usesAgentWake } from '../runtime/profile-resolver.js';
import { deliverEndedTurn } from '../capabilities/messaging/delivery.js';
// 旧模式的回合收尾适配；事件泵只交付事件，不解释模式业务。

export function createTurnLifecycle(b, { v2TurnStartAt, lastEventAt, turnLeaseNoted, sendToolSucceededSessions, pendingSendToolCalls, toolCallNames, toolCallAt, pendingWakeKeys, wakeConfigUpdatedKeys, markReadCalledKeys, wakeConfigMissCount, dispatch }) {
  async function handleEndedTurn(key, sessionId, ended) {
    // 醒来什么都没做就累计一次，次数多了重置唤醒配置
    const silentQueueNow = b.social.silentTurns.get(sessionId) ?? [];
    const isSilentTurn = silentQueueNow.length > 0;
    const autonomous = key && usesAgentWake(b.cfg, key, b.modeForKey(key));
    if (autonomous && !isSilentTurn) {
      const st = b.getSocialV2State(key);
      const turnStart = v2TurnStartAt.get(sessionId) ?? 0;
      const sendToolHit = sendToolSucceededSessions.has(sessionId);
      // turn/start 丢了（重连后由快照补发的回合）就无从判断「这一轮有没有行动」：
      // 此时记 miss 会冤枉 AI，连续 3 次就把 AI 自己设的唤醒配置重置成默认值。
      if (turnStart > 0 || sendToolHit) {
        const actionTaken = sendToolHit || (turnStart > 0 && st.lastActionAt >= turnStart);
        if (actionTaken) {
          st.wakeConfig.noActionCount = 0;
        } else {
          st.wakeConfig.noActionCount = (st.wakeConfig.noActionCount || 0) + 1;
          const limit = Number(b.cfg.socialV2?.wake?.noActionLimit) || 3;
          if (st.wakeConfig.noActionCount >= limit) {
            b.log(`[reserved2] ${key} 连续 ${st.wakeConfig.noActionCount} 次唤醒无行动，重置唤醒配置`);
            st.wakeConfig = b.defaultWakeConfigV2();
            st.bootstrapSent = true;
            st.wakeConfig.noActionCount = 0;
          }
        }
        b.markSocialV2Dirty(); // 泵内不做全量同步写（MB 级，会卡住所有会话的事件）：交给合批定时器
      } else {
        b.log(`[reserved2] ${key} 回合结束但缺少 turn/start（重连补发），跳过无行动计数`);
      }
    }
    v2TurnStartAt.delete(sessionId);
    lastEventAt.delete(sessionId);
    b.collectors.delete(sessionId);
    turnLeaseNoted.delete(sessionId);
    const sendToolSucceeded = sendToolSucceededSessions.has(sessionId);
    sendToolSucceededSessions.delete(sessionId);
    pendingSendToolCalls.delete(sessionId);
    toolCallNames.delete(sessionId);
    toolCallAt.delete(sessionId);
    // 标记本次 turn 是否为“活跃超时退场”发言（用于准确回到观望，避免把旧回复误判为退场）
    const isFarewell = b.social.exitingSessions.has(sessionId);
    if (isFarewell) b.social.exitingSessions.delete(sessionId);
    // 摘要投喂触发的 turn：回复静默（不发送到 QQ）。
    // 用 FIFO 时间戳队列 + 超时回收，避免计数残留吞掉后续正常回复。
    const silentQueue = b.social.silentTurns.get(sessionId) ?? [];
    const silentNow = Date.now();
    while (silentQueue.length && silentNow - silentQueue[0].ts > b.SILENT_TURN_TIMEOUT_MS) silentQueue.shift();
    if (silentQueue.length > 0) {
      silentQueue.shift();
      if (silentQueue.length > 0) b.social.silentTurns.set(sessionId, silentQueue);
      else b.social.silentTurns.delete(sessionId);
      b.log(`摘要投喂 turn 结束，静默 (${key})`);
      b.settleScheduledTurn?.(key, sessionId, ended.turn, ended.reason.kind);
      return;
    }
    // 忘了设置下次唤醒就提醒，多次不改就恢复默认
    if (pendingWakeKeys.has(key)) {
      pendingWakeKeys.delete(key);
      b.disarmPendingWakeLease(key);
      if (!autonomous) {
        wakeConfigUpdatedKeys.delete(key);
        markReadCalledKeys.delete(key);
        wakeConfigMissCount.delete(key);
      } else if (wakeConfigUpdatedKeys.has(key) || markReadCalledKeys.has(key)) {
        b.ensureWakeableV2(b.getSocialV2State(key), { key });
        wakeConfigUpdatedKeys.delete(key);
        markReadCalledKeys.delete(key);
        wakeConfigMissCount.delete(key);
      } else {
        const currentMiss = (wakeConfigMissCount.get(key) ?? 0) + 1;
        const maxReminders = Number(b.cfg.socialV2?.wake?.maxWakeConfigReminders) || 2;
        if (currentMiss < maxReminders) {
          wakeConfigMissCount.set(key, currentMiss);
          pendingWakeKeys.add(key);
          b.deliverPrompt(key, '', { wakeReminder: true }).then((result) => {
            if (result && result.ok === false) {
              pendingWakeKeys.delete(key);
              b.disarmPendingWakeLease(key);
            }
          }).catch((error) => {
            pendingWakeKeys.delete(key);
            b.disarmPendingWakeLease(key);
            b.log(`[reserved2] ${key} 唤醒提醒投递失败: ${error?.message ?? error}`);
          });
          b.log(`[reserved2] ${key} 未设置唤醒条件，发送提醒 (${currentMiss}/${maxReminders})`);
        } else {
          const st = b.getSocialV2State(key);
          st.wakeConfig = b.defaultWakeConfigV2();
          b.markSocialV2Dirty();
          b.log(`[reserved2] ${key} 连续未设置唤醒条件，已重置为默认唤醒配置`);
        }
      }
    }
    // 忙的时候先记下叫醒原因，这一轮结束后再补一次
    b.replayPendingWakeReasonsV2(key);
    await dispatch(sessionId, true, async () => {
      // 排队期间会话可能被 /reset、重建或退役：旧会话的回复不再发到这个群。
      try {
        if (!b.isCurrentSession(key, sessionId)) { b.log(`会话 ${key} 已更换，丢弃旧会话 ${sessionId} 的回合发送`); return undefined; }
        return await deliverEndedTurn(b, key, ended, isFarewell, sendToolSucceeded);
      } finally { b.settleScheduledTurn?.(key, sessionId, ended.turn, ended.reason.kind); b.armSocialTimer?.(key); }
    }, () => b.settleScheduledTurn?.(key, sessionId, ended.turn, 'dispatch-dropped'));
  }

  return { handleEndedTurn };
}

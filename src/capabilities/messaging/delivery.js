import { getModeAdapter } from '../../modes/registry.js';
import { mdToPlain } from '../../md-to-plain.js';
import { isSilentMarker, SILENT_MARKER } from '../../policy/audit.js';
import { SENSITIVE_RE } from '../../sensitive.js';
import { resolveProfile } from '../../runtime/profile-resolver.js';

export async function deliverEndedTurn(b, key, ended, isFarewell, sendToolSucceeded) {
  const adapter = getModeAdapter(b.modeForKey(key));
  if (!adapter) return;
  const profile = resolveProfile(b.cfg, key, adapter.id);
  const mode = profile.capabilities.messaging;
  const scriptEnabled = mode === 'script' || mode === 'hybrid';
  const social = b.isSocialEnabled?.(key) === true;
  if (ended.reason.kind === 'completed' && ended.text.trim()) {
    const plain = mdToPlain(ended.text);
    if (!scriptEnabled) {
      b.log(`[${adapter.id}] AI 内部输出（不自动转发）(${key}): ${plain.slice(0, 80)}`);
      b.appendActivity(`${key} [${adapter.id}] AI 内部输出：${plain.slice(0, 80)}${plain.length > 80 ? '…' : ''}`);
      return;
    }
    if (!plain.trim()) {
      b.log(`agent 回复为空（仅格式/空白）(${key})`);
      if (isFarewell) {
        const st = b.socialState(key);
        if (st.phase === 'exiting') {
          st.phase = 'idle';
          st.activeDeadlineAt = 0;
          st.activeExitAt = 0;
          b.log(`社交模式：${key} 空退场回合，回到观望`);
        }
      }
      return;
    }
    if (isSilentMarker(plain)) {
      b.log(`社交模式：AI 选择静默（${SILENT_MARKER}）(${key})`);
      if (isFarewell) {
        const st = b.socialState(key);
        if (st.phase === 'exiting') {
          st.phase = 'idle';
          st.activeDeadlineAt = 0;
          st.activeExitAt = 0;
          b.log(`社交模式：${key} 退场选择静默，回到观望`);
        }
      }
      return;
    }
    if (sendToolSucceeded) {
      b.log(`工具已发送消息，跳过自动转发 (${key})`);
      if (isFarewell) {
        const st = b.socialState(key);
        if (st.phase === 'exiting') {
          st.phase = 'idle';
          st.activeDeadlineAt = 0;
          st.activeExitAt = 0;
          b.log(`社交模式：${key} 工具发送后退场完成，回到观望`);
        }
      }
      return;
    }
    const hasKnownToken = b.hasKnownTokenFragment(plain);
    if (b.shouldAuditKey(key) && (SENSITIVE_RE.test(plain) || hasKnownToken)) {
      b.log(`⚠️ 回复被安全策略拦截 (${key})，疑似包含敏感信息${hasKnownToken ? '（含会话令牌）' : ''}`);
      b.appendActivity(`${key} agent 回复被拦截（疑似敏感信息${hasKnownToken ? '/会话令牌' : ''}）`);
      if (b.cfg.security?.interceptNotify !== false) {
        await b.sendToQQ(key, '⚠️ 本条回复因疑似包含敏感信息（路径/凭据/会话令牌）被安全策略拦截，已记录并通知管理员。');
      }
      if (isFarewell) {
        const st = b.socialState(key);
        if (st.phase === 'exiting') {
          st.phase = 'idle';
          st.activeDeadlineAt = 0;
          st.activeExitAt = 0;
          b.log(`社交模式：${key} 退场发言被拦截，回到观望`);
        }
      }
      return;
    }
    if (social) {
      if (b.shouldBlockSilentReply(key)) {
        b.log(`静默模式，拦截在途回复 (${key})`);
        b.appendActivity(`${key} 静默模式，拦截在途回复`);
        if (isFarewell) {
          const st = b.socialState(key);
          if (st.phase === 'exiting') {
            st.phase = 'idle';
            st.activeDeadlineAt = 0;
            st.activeExitAt = 0;
            b.log(`社交模式：${key} 静默模式下退场回合被拦截，回到观望`);
          }
        }
        return;
      }
      const timeline = b.planSocialTimeline(plain, b.cfg.social);
      const messages = timeline.main;
      b.log(`agent 回复 (${key}) ${plain.length} 字 → ${messages.length} 条`);
      b.appendActivity(`${key} agent 回复：${messages[0].slice(0, 80)}${messages.length > 1 ? '（分' + messages.length + '条）' : ''}${messages[0].length > 80 ? '…' : ''}`);
      if (messages.length > 1) {
        await b.sendBurstToQQ(key, messages, b.cfg.social);
      } else {
        await b.sendToQQ(key, messages[0], { ai: true });
      }
      const st = b.socialState(key);
      if (isFarewell) {
        st.phase = 'idle';
        st.activeDeadlineAt = 0;
        st.activeExitAt = 0;
        b.log(`社交模式：${key} 退场发言完成，进入观望`);
      } else if (st.phase === 'exiting') {
        b.log(`社交模式：${key} 退场期间旧回复完成，保持退场状态`);
      } else {
        if (b.lastSendSucceeded(key)) {
          st.lastActiveMessageAt = Date.now();
          st.lastAiReplyAt = Date.now();
          b.log(`社交模式：发言完成，刷新活跃时间 (${key})`);
        } else {
          b.log(`社交模式：${key} 本轮发言未送达（QQ 发送失败），不刷新活跃时间`);
        }
      }
    } else {
      if (b.shouldBlockSilentReply(key)) {
        b.log(`静默模式，拦截在途回复 (${key})`);
        b.appendActivity(`${key} 静默模式，拦截在途回复`);
        return;
      }
      b.log(`agent 回复 (${key}) ${plain.length} 字`);
      b.appendActivity(`${key} agent 回复：${plain.slice(0, 80)}${plain.length > 80 ? '…' : ''}`);
      await b.sendToQQ(key, plain, { ai: true });
    }
  } else if (ended.reason.kind === 'error') {
    await b.reportTurnFailure(key, 'error', ended.reason.error, scriptEnabled);
    if (isFarewell) {
      const st = b.socialState(key);
      if (st.phase === 'exiting') {
        st.phase = 'idle';
        st.activeDeadlineAt = 0;
        st.activeExitAt = 0;
        b.log(`社交模式：${key} 退场发言出错，回到观望`);
      }
    }
  } else if (ended.reason.kind === 'aborted') {
    await b.reportTurnFailure(key, 'aborted', undefined, scriptEnabled);
    if (isFarewell) {
      const st = b.socialState(key);
      if (st.phase === 'exiting') {
        st.phase = 'idle';
        st.activeDeadlineAt = 0;
        st.activeExitAt = 0;
        b.log(`社交模式：${key} 退场发言中止，回到观望`);
      }
    }
  } else if (!ended.text.trim()) {
    b.log(`回合完成但无文本 (${key})`);
    if (isFarewell) {
      const st = b.socialState(key);
      if (st.phase === 'exiting') {
        st.phase = 'idle';
        st.activeDeadlineAt = 0;
        st.activeExitAt = 0;
        b.log(`社交模式：${key} 退场回合无文本，回到观望`);
      }
    }
  }
}


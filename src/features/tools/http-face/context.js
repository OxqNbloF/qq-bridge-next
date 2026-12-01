import { appendMemory, updateMemory, queryMemory, removeMemory, clearMemory } from '../../../capabilities/memory/actions.js';
import { readMyRecent, readMessageDetail, readForward, readForwardMedia, readActiveMembers, readGroupMembers, reportFeedback } from '../../../capabilities/context-media/actions.js';
// 工具日志、反馈、消息详情、合并转发、成员、记忆、词汇这些网页接口
// 请求进来先用 rq 装着，要用外面的功能就通过 b
// 没匹配到就返回 ROUTE_NEXT，交给后面的路由接着找
// 登录和权限在 bridge.js 前面都查过了，这里不重复也不绕过
import { ROUTE_NEXT } from '../../../infra/http/route-next.js';
import fs from 'node:fs';
import { atomicWriteJson } from '../../../store/fs-atomic.js';

// 做出处理日志、反馈、消息、记忆、词汇的请求处理器
export function createToolContextRoutes(b) {
  return async function toolContextRoutes(rq) {
    // ── 工具调用日志 ──
    if (rq.req.method === 'GET' && rq.url.pathname === '/api/agent/tool-log') {
      const limit = Math.min(500, Math.max(1, Number(rq.url.searchParams.get('limit')) || 200));
      rq.sendJson({ ok: true, entries: b.readToolLog(limit) });
      return;
    }
    if (rq.req.method === 'POST' && rq.url.pathname === '/api/agent/tool-log/clear') {
      if (rq.req.headers['x-agent-token']) { rq.sendJson({ ok: false, error: '该接口仅控制台可用' }, 403); return; }
      try { fs.writeFileSync(b.TOOL_LOG_FILE, '', 'utf8'); } catch {}
      b.log('控制台：工具调用日志已清空');
      rq.sendJson({ ok: true });
      return;
    }
    // ── 反馈、我发过的消息、消息详情、活跃成员 ──
    if (rq.req.method === 'GET' && rq.url.pathname === '/api/agent/feedback') {
      rq.sendJson({ ok: true, entries: b.readFeedbackEntries() });
      return;
    }
    if (rq.req.method === 'POST' && rq.url.pathname === '/api/agent/feedback-clear') {
      if (rq.req.headers['x-agent-token']) { rq.sendJson({ ok: false, error: '该接口仅控制台可用' }, 403); return; }
      atomicWriteJson(b.FEEDBACK_FILE, []);
      b.log('控制台：清空 AI 反馈');
      rq.sendJson({ ok: true });
      return;
    }
    if (rq.req.method === 'POST' && rq.url.pathname === '/api/agent/feedback') {
      return reportFeedback(b, rq);
    }
    if (rq.req.method === 'GET' && rq.url.pathname === '/api/agent/my-recent') {
      return readMyRecent(b, rq);
    }
    if (rq.req.method === 'POST' && rq.url.pathname === '/api/agent/record-sent') {
      // 内部接口不对外开放：防止持有会话 token 的调用方伪造“我说过…”的历史记录。
      rq.sendJson({ ok: false, error: '该接口仅桥接内部使用，不接受外部调用' }, 403);
      return;
    }
    if (rq.req.method === 'GET' && rq.url.pathname === '/api/agent/message-detail') {
      return readMessageDetail(b, rq);
    }
    // ── 合并转发的查询接口 ──
    if (rq.req.method === 'GET' && rq.url.pathname === '/api/agent/forward-message') {
      return readForward(b, rq);
    }
    if (rq.req.method === 'POST' && rq.url.pathname === '/api/agent/forward-media') {
      return readForwardMedia(b, rq);
    }
    if (rq.req.method === 'GET' && rq.url.pathname === '/api/agent/active-members') {
      return readActiveMembers(b, rq);
    }
    // ── 群成员列表：给 AI 一个能用的查询接口 ──
    // 旧接口在有些模式下永远报错，AI 一直被提示词引到死路上
    if (rq.req.method === 'GET' && rq.url.pathname === '/api/agent/group-members') {
      return readGroupMembers(b, rq);
    }
    if (rq.req.method === 'POST' && rq.url.pathname === '/api/agent/memory-append') {
      return appendMemory(b, rq);
    }
    if (rq.req.method === 'POST' && rq.url.pathname === '/api/agent/memory-update') {
      return updateMemory(b, rq);
    }
    if (rq.req.method === 'GET' && rq.url.pathname === '/api/agent/memory') {
      return queryMemory(b, rq);
    }
    if (rq.req.method === 'POST' && rq.url.pathname === '/api/agent/memory-remove') {
      return removeMemory(b, rq);
    }
    if (rq.req.method === 'POST' && rq.url.pathname === '/api/agent/memory-clear') {
      return clearMemory(b, rq);
    }
    if (rq.req.method === 'POST' && rq.url.pathname === '/api/agent/authorize/read') {
      const body = await rq.readBody();
      const key = String(body.key ?? '').trim();
      const token = String(body.token ?? '').trim();
      const keyMatch = /^(group|private):(\d+)$/.exec(key);
      if (!keyMatch) { rq.sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return; }
      if (!token || !b.agentTokenOk(key, token)) {
        // 没带令牌一律拒绝，不然这个接口就成了谁都能用的入口
        rq.sendJson({ ok: false, error: token ? 'agent token 无效' : '缺少会话令牌；旧只读工具在需要令牌的模式下不可用，请改用带会话令牌的 v2 读工具' }, 403);
        return;
      }
      const kind = keyMatch[1];
      const id = Number(keyMatch[2]);
      if (!Number.isFinite(id) || id <= 0 || !b.modeAllowed(key, kind, id, b.cfg, b.currentMode)) {
        rq.sendJson({ ok: false, error: '当前模式不允许读取该会话' }, 403);
        return;
      }
      rq.sendJson({ ok: true, key });
      return;
    }
    return ROUTE_NEXT;
  };
}

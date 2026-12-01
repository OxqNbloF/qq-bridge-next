import { EventEmitter } from 'node:events';
import { actionReply } from './define-capability.js';

export function routeAction(route, toolName, description, policyGroup, toolFlag, memberSemantic, inputSchema, handler) {
  const [method, pathname] = route.split(' ');
  return {
    toolName, description, policyGroup, toolFlag, memberSemantic, inputSchema,
    legacyRoutes: [route],
    routeAction: true,
    async execute({ services, convKey, agentCall, assertCurrent, signal }, input) {
      const url = new URL(pathname, 'http://localhost');
      const body = { ...input, key: convKey };
      if (method === 'GET') {
        for (const [key, value] of Object.entries(body)) if (value !== undefined) url.searchParams.set(key, value);
      }
      const token = agentCall ? Symbol() : undefined;
      const scope = Object.create(services, {
        agentTokenOk: { value: (key, supplied) => {
          if (!agentCall || key !== convKey || supplied !== token) return false;
          try { assertCurrent(); return true; }
          catch { return false; }
        } },
        v2SessionAllowed: { value: (key) => key === convKey },
        agentMemberView: { value: (value) => value },
      });
      const events = new EventEmitter();
      const close = () => events.emit('close');
      const req = Object.assign(events, { method, headers: agentCall ? { 'x-agent-call': '1', 'x-agent-token': token } : {} });
      if (signal?.aborted) throw Object.assign(new Error('调用已取消'), { statusCode: 499 });
      signal?.addEventListener('abort', close, { once: true });
      let result;
      try {
        await handler(scope, {
          req, res: events, url, convKey, assertCurrent, toolPolicy: agentCall,
          namespace: agentCall ? 'agent' : 'console',
          readBody: async () => body,
          sendJson: (value, status) => { result = actionReply(value, status); },
        });
      } finally {
        signal?.removeEventListener('abort', close);
      }
      if (!result) throw new Error('能力动作没有返回结果');
      return result;
    },
  };
}

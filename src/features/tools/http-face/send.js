import { sendToTarget } from '../../../capabilities/messaging/actions.js';
import { readImages } from '../../../capabilities/context-media/actions.js';
// 看图端点与统一发送端点 /api/agent/send/group|private|reply
import { ROUTE_NEXT } from '../../../infra/http/route-next.js';

// 注册看图与发送路由
export function createToolSendRoutes(b) {
  return async function toolSendRoutes(rq) {
    // 图片/表情查询端点
    if (rq.req.method === 'GET' && rq.url.pathname === '/api/agent/images/message') {
      return readImages(b, rq);
    }

    // 统一发送端点
    if (rq.req.method === 'POST' && (rq.url.pathname === '/api/agent/send/group' || rq.url.pathname === '/api/agent/send/private' || rq.url.pathname === '/api/agent/send/reply')) {
      return sendToTarget(b, rq);
    }
    return ROUTE_NEXT;
  };
}

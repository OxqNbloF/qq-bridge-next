import { matchParamRoute } from '../infra/http/server.js';

const invokePrefix = '/api/agent/invoke/';
const operatorPrefix = '/api/console/capabilities/invoke/';
const actionId = /^[a-z][a-z0-9-]*$/;

export function isAgentV2Path(pathname) {
  return pathname === '/api/agent/manifest' || pathname.startsWith(invokePrefix);
}

export function isCapabilityOperatorPath(pathname) {
  return pathname.startsWith(operatorPrefix);
}

export async function handleAgentV2({ gateway, req, res, url, readBody, sendJson }) {
  const session = gateway.bindAgent(req.headers['x-agent-token']);
  if (url.search) return sendJson({ ok: false, error: '该接口只接受 HTTP 请求头中的会话令牌' }, 400);
  if (req.method === 'GET' && url.pathname === '/api/agent/manifest') {
    return sendJson({ ok: true, tools: session.manifest() });
  }
  const match = matchParamRoute('/api/agent/invoke/:capId/:action', url.pathname);
  if (req.method !== 'POST' || !match || !actionId.test(match.capId) || !actionId.test(match.action)) {
    return sendJson({ ok: false, error: '未找到能力接口' }, 404);
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once('close', abort);
  try {
    const { value, status } = await session.invoke(match.capId, match.action, await readBody(), controller.signal);
    if (!controller.signal.aborted) return sendJson(value, status);
  } finally {
    res.off('close', abort);
  }
}

export async function handleCapabilityOperator({ gateway, req, url, readBody, sendJson }) {
  const match = matchParamRoute('/api/console/capabilities/invoke/:capId/:action', url.pathname);
  if (req.method !== 'POST' || !match) return sendJson({ ok: false, error: '未找到能力接口' }, 404);
  const { convKey, input } = await readBody();
  const { value, status } = await gateway.invokeLocal(match.capId, match.action, input, { type: 'operator', convKey });
  return sendJson(value, status);
}

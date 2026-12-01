import http from 'node:http';

export function createBridgeClient(base, headers) {
  const url = new URL(base);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('桥接地址必须是本机 HTTP 地址');
  }
  return async (pathname, body, { signal, timeoutMs = 180000 } = {}) => {
    const target = new URL(pathname, url);
    if (target.origin !== url.origin) throw new Error('桥接请求地址无效');
    const deadline = AbortSignal.timeout(timeoutMs);
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const response = await new Promise((resolve, reject) => {
      const request = http.request(target, {
        method: payload === undefined ? 'GET' : 'POST',
        headers: payload === undefined ? headers : { ...headers, 'content-type': 'application/json' },
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      }, resolve);
      request.on('error', reject);
      request.end(payload);
    });
    response.setEncoding('utf8');
    let raw = '';
    for await (const chunk of response) raw += chunk;
    const value = JSON.parse(raw);
    if (response.statusCode < 200 || response.statusCode >= 300 || value.ok === false) {
      throw new Error(value.error || '桥接请求失败');
    }
    return value;
  };
}

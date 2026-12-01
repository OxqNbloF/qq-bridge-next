import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { decodeSelfKey, SESSION_UNAVAILABLE } from './qq-self-key.mjs';

export const inject = ['agents'];
const root = new URL('../../', import.meta.url);
const SYSTEM_ENV_KEYS = ['PATH', 'SystemRoot', 'COMSPEC', 'WINDIR', 'TMPDIR', 'TEMP', 'TMP'];

export function apply(ctx, { stateRoot = fileURLToPath(root) } = {}) {
  const fileCache = new Map();
  const read = (name) => {
    const file = path.join(stateRoot, name);
    let lastError;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const stat = fs.statSync(file);
        const cached = fileCache.get(file);
        if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.data;
        const data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
        fileCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, data });
        return data;
      } catch (error) {
        lastError = error;
        if (error?.code === 'ENOENT' || attempt === 2) throw error;
      }
    }
    throw lastError;
  };
  const baseEnv = () => Object.fromEntries(SYSTEM_ENV_KEYS
    .filter((name) => typeof process.env[name] === 'string')
    .map((name) => [name, process.env[name]]));
  function credentials(id, key) {
    if (read('state/sessions.json').sessions?.[key] !== id) throw new Error(SESSION_UNAVAILABLE);
    const token = read('state/agent-tokens.json').conversations?.[key]?.token;
    if (!token) throw new Error(SESSION_UNAVAILABLE);
    return { ...baseEnv(), QQ_BRIDGE_AGENT_TOKEN: token, QQ_BRIDGE_URL: `http://127.0.0.1:${read('config.json').consolePort ?? 3100}` };
  }
  const sessions = new Map();
  function attach(agent) {
    const key = decodeSelfKey(agent.id);
    if (!key || sessions.has(agent.id)) return;
    let client, token, pending, disposed = false;
    const tools = new Map();
    function clearTools() {
      for (const remove of tools.values()) remove();
      tools.clear();
    }
    async function disconnect() {
      token = undefined;
      const previous = client;
      client = undefined;
      await previous?.close();
    }
    async function refresh() {
      const env = credentials(agent.id, key);
      if (token !== env.QQ_BRIDGE_AGENT_TOKEN) {
        await disconnect();
        client = new Client({ name: 'qq-dsh', version: '1.0.0' });
        await client.connect(new StdioClientTransport({ command: process.execPath,
          args: [fileURLToPath(new URL('src/mcp-snowluma-safe.js', root))], env }));
        token = env.QQ_BRIDGE_AGENT_TOKEN;
      }
      const catalog = (await client.listTools()).tools;
      if (disposed) return;
      const current = new Set(catalog.map(tool => tool.name));
      for (const [name, remove] of tools) {
        if (!current.has(name)) { remove(); tools.delete(name); }
      }
      for (const { name, description, inputSchema } of catalog) {
        if (tools.has(name)) continue;
        const remove = agent.ctx.tools.register({
          name: `mcp__snowluma__${name}`, description, parameters: inputSchema,
          output: { schema: { type: 'object', properties: { content: { type: 'array', items: {} } }, required: ['content'] },
            render: (_, result) => result.content },
          async execute(input, exec) {
            if (disposed || exec.agent?.id !== agent.id || credentials(agent.id, key).QQ_BRIDGE_AGENT_TOKEN !== token) {
              throw new Error(SESSION_UNAVAILABLE);
            }
            const result = await client.callTool({ name, arguments: input }, undefined, { signal: exec.signal, timeout: 900000 });
            if (result.isError) throw new Error(result.content.find(block => block.type === 'text')?.text ?? '工具调用失败');
            return { content: result.content };
          },
        });
        tools.set(name, remove);
      }
    }
    const unsubscribe = agent.ctx.on('agent/request', async (_, next) => {
      pending ??= refresh().catch(async error => {
        clearTools();
        await disconnect();
        throw error;
      }).finally(() => { pending = null; });
      await pending;
      return next();
    });
    sessions.set(agent.id, async () => {
      disposed = true;
      unsubscribe();
      await pending?.catch(() => {});
      clearTools();
      await disconnect();
    });
  }
  ctx.on('agent/created', ({ agent }) => attach(agent));
  ctx.on('agent/disposed', async ({ agent }) => {
    const stop = sessions.get(agent.id);
    sessions.delete(agent.id);
    await stop?.();
  });
  for (const agent of ctx.agents.list()) attach(agent);
  ctx.on('dispose', () => Promise.all([...sessions.values()].map(stop => stop())));
}

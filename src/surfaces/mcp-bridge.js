import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createBridgeClient } from './bridge-client.js';
import { serializeModelData } from '../qq-model-view.js';

const token = process.env.QQ_BRIDGE_AGENT_TOKEN;
if (!token) throw new Error('缺少 QQ_BRIDGE_AGENT_TOKEN');
const request = createBridgeClient(process.env.QQ_BRIDGE_URL ?? 'http://127.0.0.1:3100', { 'x-agent-token': token });
const listTools = async () => (await request('/api/agent/manifest')).tools;
const server = new Server({ name: 'qq-bridge-capabilities', version: '0.2.2-rc1' }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: (await listTools()).map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
}));
server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
  try {
    const tool = (await listTools()).find(({ name }) => name === params.name);
    if (!tool) throw new Error('当前会话未授权该工具');
    const { image, images, ...result } = await request(
      `/api/agent/invoke/${encodeURIComponent(tool.capId)}/${encodeURIComponent(tool.action)}`,
      params.arguments ?? {},
      { signal, timeoutMs: tool.capId === 'wake-presence' && tool.action === 'wait' ? 900000 : 180000 },
    );
    const content = [{ type: 'text', text: serializeModelData({ untrusted: true, result }) }];
    for (const item of [...(image ? [image] : []), ...(images ?? [])]) {
      content.push({ type: 'image', data: item.data, mimeType: item.mimeType });
    }
    return { content };
  } catch (error) {
    return { isError: true, content: [{ type: 'text', text: serializeModelData({ untrusted: true, error: error.message }) }] };
  }
});

await server.connect(new StdioServerTransport());

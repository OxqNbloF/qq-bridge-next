import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { bridgeHarness } from './audit-bridge-harness.mjs';

export async function capabilityClient({ mode = 'reserved2', config = {}, key = 'group:456' } = {}) {
  const h = await bridgeHarness({ config });
  h.setMode(mode);
  const state = h.getSocialV2State(key);
  state.modelSourceQqs = ['789'];
  const server = h.startConsoleServer();
  if (!server.listening) await once(server, 'listening');
  const client = new Client({ name: 'bridge-contract', version: '1' });
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [fileURLToPath(new URL('../src/mcp-snowluma-safe.js', import.meta.url))],
      env: { QQ_BRIDGE_URL: `http://127.0.0.1:${server.address().port}`, QQ_BRIDGE_AGENT_TOKEN: state.agentToken },
      stderr: 'pipe',
    }));
  } catch (error) {
    server.close(); await h.close(); throw error;
  }
  return { client, h, state, key, call: (name, args = {}) => client.callTool({ name, arguments: args }),
    async close() { await client.close(); await new Promise(resolve => server.close(resolve)); await h.close(); } };
}

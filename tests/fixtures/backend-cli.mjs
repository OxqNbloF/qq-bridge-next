import { readFile, stat, appendFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const [type, trace, ...args] = process.argv.slice(2);
if (args.includes('--version')) {
  console.log(type + ' 1.0.0');
  process.exit(0);
}

const collectInput = async () => {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
};
const input = await collectInput();
if (type === 'hang') {
  process.on('SIGTERM', () => {});
  const worker = spawn(process.execPath, ['-e', 'process.on("SIGTERM",()=>{}); setInterval(()=>{},1000)'], { stdio: 'ignore' });
  await appendFile(trace, JSON.stringify({ worker: worker.pid, parent: process.pid }) + '\n');
  setInterval(() => {}, 1000);
} else {
  let mcp;
  let configMode;
  if (type === 'codex') {
    const file = path.join(process.env.CODEX_HOME, 'config.toml');
    const settings = Object.fromEntries((await readFile(file, 'utf8')).split('\n').filter((line) => line.includes(' = ')).map((line) => {
      const [key, value] = line.split(' = ', 2);
      return [key, JSON.parse(value)];
    }));
    mcp = { command: settings.command, args: settings.args,
      env: { QQ_BRIDGE_URL: settings.QQ_BRIDGE_URL, QQ_BRIDGE_AGENT_TOKEN: settings.QQ_BRIDGE_AGENT_TOKEN } };
    configMode = (await stat(file)).mode & 0o777;
  } else if (type === 'agy') {
    const file = path.join(process.env.HOME, '.gemini', 'config', 'mcp_config.json');
    mcp = JSON.parse(await readFile(file, 'utf8')).mcpServers.qq_bridge;
    configMode = (await stat(file)).mode & 0o777;
  } else {
    const file = args[args.indexOf('--patch') + 1];
    mcp = JSON.parse(await readFile(file, 'utf8'))[0].insert[0].config;
    configMode = (await stat(file)).mode & 0o777;
  }
  const prompt = type === 'agy' ? JSON.parse(input).message.content : input;
  await appendFile(trace, JSON.stringify({
    type, args, prompt, cwd: process.cwd(), home: process.env.HOME, configMode,
    hasSecret: Boolean(process.env.QQ_BRIDGE_TEST_SECRET), hasTokenInEnv: Boolean(process.env.QQ_BRIDGE_AGENT_TOKEN),
    token: mcp.env.QQ_BRIDGE_AGENT_TOKEN,
  }) + '\n');
  const client = new Client({ name: 'test-cli', version: '1' });
  const transport = new StdioClientTransport({ ...mcp, stderr: 'pipe' });
  try {
    await client.connect(transport);
    const result = await client.callTool({ name: 'qq_list_stickers', arguments: {} });
    if (result.isError || !JSON.parse(result.content[0].text).result.ok) throw new Error('fixture MCP failed');
  } finally { await client.close(); }
  const emit = (event) => console.log(JSON.stringify(event));
  if (type === 'codex') {
    emit({ type: 'thread.started', thread_id: 'codex-thread' });
    emit({ type: 'item.started', item: { type: 'mcp_tool_call', id: '1', tool: 'qq_list_stickers' } });
    emit({ type: 'item.completed', item: { type: 'mcp_tool_call', id: '1', status: 'completed' } });
    emit({ type: 'item.completed', item: { type: 'agent_message', text: '命令行回复' } });
    emit({ type: 'turn.completed', usage: { input_tokens: 5, cached_input_tokens: 2, output_tokens: 1 } });
  } else if (type === 'agy') {
    emit({ event: 'init', conversation_id: 'agy-thread' });
    emit({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: '过渡文本' } });
    emit({ event: 'result', result: { status: 'SUCCESS', response: '命令行回复', usage: { input_tokens: 5, output_tokens: 1 } } });
  } else {
    emit({ type: 'session', sessionId: 'dsh-thread' });
    emit({ type: 'text', text: '过渡文本' });
    emit({ type: 'status', phase: 'step_end', step: 0, usage: { inputTokens: 5, outputTokens: 1 } });
    emit({ type: 'final', reason: { kind: 'completed' }, text: '命令行回复' });
  }
}

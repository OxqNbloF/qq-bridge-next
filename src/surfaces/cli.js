import { readFile } from 'node:fs/promises';
import { canonicalV2Key } from '../policy/access.js';
import { createBridgeClient } from './bridge-client.js';

async function readOptionalFile(url) {
  try { return await readFile(url, 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
}

async function main() {
  const [command, target, capId, action, ...extra] = process.argv.slice(2);
  const convKey = canonicalV2Key(target);
  const idPattern = /^[a-z][a-z0-9-]*$/;
  if (command !== 'invoke' || !convKey || !idPattern.test(capId ?? '') || !idPattern.test(action ?? '') || extra.length) {
    throw new Error('用法：node src/surfaces/cli.js invoke <convKey> <capId> <action>，从标准输入读取 JSON');
  }
  const configText = await readOptionalFile(new URL('../../config.json', import.meta.url));
  const config = configText ? JSON.parse(configText) : {};
  const configured = String(config.consoleToken ?? '').trim();
  const configuredToken = /^[A-Za-z0-9_-]{16,128}$/.test(configured) ? configured : '';
  const token = process.env.QQ_CONSOLE_TOKEN || configuredToken ||
    (await readOptionalFile(new URL('../../state/console-token', import.meta.url))).trim();
  if (!token) throw new Error('缺少控制台令牌，请启动桥接或设置 QQ_CONSOLE_TOKEN');
  const request = createBridgeClient(process.env.QQ_BRIDGE_URL ?? `http://127.0.0.1:${config.consolePort ?? 3100}`, { 'x-console-token': token });
  const chunks = [];
  let bytes = 0;
  if (!process.stdin.isTTY) {
    for await (const chunk of process.stdin) {
      bytes += chunk.length;
      if (bytes > 1_000_000) throw new Error('输入超过 1MB');
      chunks.push(chunk);
    }
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  const result = await request(`/api/console/capabilities/invoke/${capId}/${action}`, { convKey, input: raw ? JSON.parse(raw) : {} });
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}

try { await main(); }
catch (error) {
  process.stderr.write(error.message + '\n');
  process.exitCode = 1;
}

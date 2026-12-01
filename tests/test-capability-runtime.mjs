import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { get } from 'node:http';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { bridgeHarness } from './audit-bridge-harness.mjs';
import { readProfileConfig } from '../src/infra/profile-config.js';
import { resolveProfile } from '../src/runtime/profile-resolver.js';

const key = 'group:456';
const otherKey = 'group:789';
const consoleToken = 'fixture-console-token';
const imageData = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+k3ioAAAAASUVORK5CYII=';
const surface = (name) => fileURLToPath(new URL(`../src/surfaces/${name}.js`, import.meta.url));

async function runCli(base, capId, action, input) {
  const child = spawn(process.execPath, [surface('cli'), 'invoke', key, capId, action], {
    env: { ...process.env, QQ_BRIDGE_URL: base, QQ_CONSOLE_TOKEN: consoleToken },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (data) => { stdout += data; });
  child.stderr.setEncoding('utf8').on('data', (data) => { stderr += data; });
  child.stdin.end(JSON.stringify(input));
  const [code] = await once(child, 'close');
  assert.equal(code, 0, stderr);
  return JSON.parse(stdout);
}

test('Profile mappings, precedence and owner-only privileged tier', () => {
  const cfg = {
    ownerQQ: 123,
    ...readProfileConfig({
      profiles: { reserved2: { capabilities: { sticker: 'hybrid', voice: 'off' }, trustTier: 'privileged' } },
      conversations: { 'group:0456': { profile: 'reserved2', capabilities: { voice: 'script' } } },
    }),
  };
  const group = resolveProfile(cfg, key, 'reserved2');
  assert.equal(group.id, 'autonomous');
  assert.equal(group.backend, 'dsh-web');
  assert.equal(group.trustTier, 'restricted');
  assert.equal(group.capabilities.sticker, 'hybrid');
  assert.equal(group.capabilities.voice, 'script');
  assert.equal(group.capabilities.messaging, 'plugin');
  assert.equal(resolveProfile(cfg, otherKey, 'reserved2').capabilities.voice, 'off');
  assert.equal(resolveProfile(cfg, 'private:123', 'closed-agent').trustTier, 'privileged');
  assert.equal(resolveProfile(cfg, 'private:999', 'closed-agent').trustTier, 'restricted');
  assert.equal(resolveProfile({}, key, 'reserved').id, 'social-script');
  assert.equal(resolveProfile({}, key, 'reserved').capabilities.messaging, 'hybrid');
  const precedence = readProfileConfig({
    backends: { codex: { type: 'codex-cli' }, agy: { type: 'agy-cli' } },
    runtimeDefaults: { backend: 'codex', capabilities: { sticker: 'off' } },
    profiles: { custom: { backend: 'agy', capabilities: { sticker: 'plugin' } } },
    conversations: {
      'group:100': { profile: 'script-only' },
      'group:200': { profile: 'custom' },
    },
  });
  assert.equal(resolveProfile(precedence, 'group:100', 'chat').backend, null);
  assert.equal(resolveProfile(precedence, 'group:200', 'chat').backend, 'agy');
  assert.equal(resolveProfile(precedence, 'group:200', 'chat').capabilities.sticker, 'plugin');
  assert.throws(() => readProfileConfig({ conversations: { [key]: { profile: 'typo' } } }));
  assert.throws(() => readProfileConfig({ profiles: { autonomous: {}, reserved2: {} } }));
});

test('media capabilities share script, CLI, HTTP and STDIO entry points', { timeout: 15000 }, async (t) => {
  let holdImage;
  let releaseImage;
  let imageStarted;
  let holdVoice;
  let releaseVoice;
  let voiceStarted;
  const h = await bridgeHarness({
    config: {
      allow: { private: ['123'], groups: ['456', '789'] },
      sendDelayMs: 0,
      architecture: { gateV2: true },
      socialV2: { voice: { enabled: true, maxPerMinute: 10 }, tools: { sendVoice: true } },
      profiles: { autonomous: { capabilities: { sticker: 'hybrid', voice: 'hybrid' } } },
      conversations: { [key]: { capabilities: {} } },
    },
    files: { 'audio/example.amr': 'fixture audio' },
    globals: {
      safeFetchBuffer: async () => {
        imageStarted?.();
        await holdImage;
        return { buffer: Buffer.from(imageData, 'base64') };
      },
      inspectAudio: async () => {
        voiceStarted?.();
        await holdVoice;
        return { ok: true, size: 13, duration: 1, codec: 'amr', warnings: [] };
      },
      sleep: async () => {},
    },
  });
  const server = h.startConsoleServer();
  t.after(async () => {
    releaseImage?.();
    releaseVoice?.();
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
    await h.close();
  });
  if (!server.listening) await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  h.setMode('reserved2');
  await h.ensureSession(key);
  await h.ensureSession(otherKey);
  const state = h.getSocialV2State(key);
  state.recentMessages.push({ userId: 111, text: 'fixture' });
  const token = state.agentToken;
  const otherToken = h.getSocialV2State(otherKey).agentToken;
  const auth = { 'x-agent-token': token };
  const legacyAuth = { ...auth, 'x-console-token': consoleToken, 'x-agent-call': '1' };
  async function request(path, { headers = auth, input } = {}) {
    const response = await fetch(base + path, {
      method: input === undefined ? 'GET' : 'POST',
      headers: input === undefined ? headers : { ...headers, 'content-type': 'application/json' },
      body: input === undefined ? undefined : JSON.stringify(input),
    });
    return { status: response.status, body: await response.json() };
  }
  const agent = (cap, action, input) => request(`/api/agent/invoke/${cap}/${action}`, { input });
  const manifest = (headers = auth) => request('/api/agent/manifest', { headers });
  const config = h.cfg.conversations[key].capabilities;

  for (const [mode, script, plugin] of [['off', false, false], ['script', true, false], ['plugin', false, true], ['hybrid', true, true]]) {
    config.sticker = mode;
    const tools = (await manifest()).body.tools;
    assert.equal(tools.some(({ name }) => name === 'qq_list_stickers'), plugin, mode);
    assert.equal((await agent('sticker', 'list', {})).status, plugin ? 200 : 403, mode);
    assert.equal((await request(`/api/agent/sticker-list?key=${key}`, { headers: legacyAuth })).status, plugin ? 200 : 403, mode);
    if (script) assert.equal((await h.invokeCapability(key, 'sticker', 'list', {})).status, 200);
    else await assert.rejects(h.invokeCapability(key, 'sticker', 'list', {}), { statusCode: 403 });
  }
  config.sticker = 'off';
  assert.ok((await manifest({ 'x-agent-token': otherToken })).body.tools.some(({ name }) => name === 'qq_list_stickers'));
  config.sticker = 'hybrid';

  assert.equal((await manifest({ 'x-console-token': consoleToken })).status, 403);
  assert.equal((await manifest({ 'x-agent-token': 'wrong-token' })).status, 403);
  const badHost = await new Promise((resolve, reject) => {
    get(base + '/api/agent/manifest', { headers: { ...auth, host: 'example.invalid' } }, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject);
  });
  assert.equal(badHost, 403);
  assert.equal((await request('/api/agent/invoke/voice/list', { headers: { ...auth, origin: 'https://example.invalid' }, input: {} })).status, 403);
  for (const input of [{ key: otherKey }, { target: otherKey }, { convKey: key }, { token }, { probe: 'false' }]) {
    assert.equal((await agent('voice', 'list', input)).status, 400);
  }
  assert.equal((await request(`/api/agent/manifest?key=${otherKey}`)).status, 400);
  assert.equal((await request('/api/console/capabilities/invoke/voice/list', {
    headers: legacyAuth, input: { convKey: key, input: {} },
  })).status, 403);

  const listed = (await agent('voice', 'list', { probe: false })).body;
  assert.deepEqual(listed.voices, [{ name: 'example.amr' }]);
  assert.equal(Object.hasOwn(listed, 'dir'), false);
  assert.equal((await h.invokeCapability(key, 'voice', 'list', { probe: false })).value.voices[0].name, 'example.amr');
  assert.equal((await runCli(base, 'voice', 'list', { probe: false })).voices[0].name, 'example.amr');
  assert.equal((await runCli(base, 'sticker', 'list', {})).stickers[0].id, 'fixture-sticker');
  assert.equal((await h.invokeCapability(key, 'sticker', 'send', { stickerId: 'fixture-sticker' })).status, 200);
  assert.equal((await h.invokeCapability(key, 'voice', 'send', { voice: 'example.amr' })).status, 200);
  assert.equal((await runCli(base, 'voice', 'send', { voice: 'example.amr' })).verified, true);

  h.observeIdentity({ qq: '12345', group: '456', card: '群友甲' });
  const stickers = h.getStickerEntries();
  h.setStickerEntries(stickers.map((entry) => ({ ...entry, desc: `QQ:12345 ${token}` })));
  const projected = (await agent('sticker', 'list', {})).body.stickers[0].desc;
  assert.match(projected, /群友甲/);
  assert.ok(!projected.includes('12345') && !projected.includes(token));
  assert.ok(state.modelSourceQqs.includes('111'));
  h.setStickerEntries(stickers);

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [surface('mcp-bridge')],
    env: { QQ_BRIDGE_URL: base, QQ_BRIDGE_AGENT_TOKEN: token },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'capability-runtime-test', version: '1' });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    for (const tool of tools) for (const property of ['key', 'convKey', 'token']) {
      assert.equal(Object.hasOwn(tool.inputSchema.properties, property), false);
    }
    const image = await client.callTool({ name: 'qq_get_sticker_image', arguments: { stickerId: 'fixture-sticker' } });
    assert.equal(image.isError, undefined);
    assert.equal(JSON.parse(image.content[0].text).untrusted, true);
    assert.deepEqual(image.content[1], { type: 'image', mimeType: 'image/png', data: imageData });
    const sent = await client.callTool({ name: 'qq_send_sticker', arguments: { stickerId: 'fixture-sticker' } });
    assert.equal(JSON.parse(sent.content[0].text).result.sent, 1);
    const voice = await client.callTool({ name: 'qq_send_voice', arguments: { voice: 'example.amr' } });
    assert.equal(voice.isError, undefined);
    assert.equal(JSON.parse(voice.content[0].text).result.verified, true);
    assert.ok(h.calls.http.some(({ body }) => body?.message?.some(({ type }) => type === 'record')));
  } finally {
    await client.close();
  }

  const sawImage = new Promise((resolve) => { imageStarted = resolve; });
  holdImage = new Promise((resolve) => { releaseImage = resolve; });
  const pendingImage = agent('sticker', 'image', { stickerId: 'fixture-sticker' });
  await sawImage;
  config.sticker = 'script';
  releaseImage();
  assert.equal((await pendingImage).status, 403);
  const sawVoice = new Promise((resolve) => { voiceStarted = resolve; });
  holdVoice = new Promise((resolve) => { releaseVoice = resolve; });
  const sentCount = h.calls.http.filter(({ body }) => body?.message?.some(({ type }) => type === 'record')).length;
  h.cfg.socialV2.voice.maxPerMinute = 3;
  const pendingVoice = agent('voice', 'send', { voice: 'example.amr' });
  await sawVoice;
  assert.equal((await agent('voice', 'send', { voice: 'example.amr' })).status, 429);
  state.agentToken = 'rotated-fixture-token';
  releaseVoice();
  assert.equal((await pendingVoice).status, 403);
  assert.equal(h.calls.http.filter(({ body }) => body?.message?.some(({ type }) => type === 'record')).length, sentCount);
  const retry = await request('/api/agent/invoke/voice/send', {
    headers: { 'x-agent-token': state.agentToken }, input: { voice: 'example.amr' },
  });
  assert.equal(retry.status, 200, 'a cancelled send releases its reserved voice quota');
});

test('P3 capability actions share the live conversation window and honor profile switches', async (t) => {
  const h = await bridgeHarness({
    config: {
      sendDelayMs: 0,
      conversations: { [key]: { capabilities: {} } },
      socialV2: { tools: { getUnread: true, markRead: true, sendGroup: true, sendMessage: true, memory: true } },
    },
  });
  h.setMode('reserved2');
  const server = h.startConsoleServer();
  if (!server.listening) await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await h.close();
  });
  const token = h.getSocialV2State(key).agentToken;
  const base = `http://127.0.0.1:${server.address().port}`;
  const auth = { 'x-agent-token': token };
  const request = async (endpoint, input, headers = auth) => {
    const response = await fetch(base + endpoint, input === undefined ? { headers } : {
      headers: { ...headers, 'content-type': 'application/json' },
      method: 'POST',
      body: JSON.stringify(input),
    });
    return { status: response.status, body: await response.json() };
  };
  const invoke = (action, input) => request(`/api/agent/invoke/${action}`, input);
  const manifest = async () => (await request('/api/agent/manifest')).body.tools.map(({ name }) => name);

  h.appendSocialV2Message(key, '群友', '动态未读', '动态未读', false, false, 'm-1', [], '111');
  assert.ok((await manifest()).includes('qq_get_unread_messages'));
  assert.ok((await manifest()).includes('web_search'));
  const unread = await invoke('context-media/unread', { afterSeq: 0 });
  assert.equal(unread.status, 200);
  assert.equal(unread.body.messages[0].text, '动态未读');
  assert.equal((await invoke('context-media/unread', { key: otherKey })).status, 400);
  assert.equal((await invoke('memory/append', { category: 'activeTopic', content: '动态记忆' })).status, 200);
  assert.match(JSON.stringify((await invoke('memory/query', { category: 'activeTopic' })).body), /动态记忆/);
  const mark = () => invoke('wake-presence/mark-read', { throughSeq: unread.body.readThroughSeq });
  assert.equal((await mark()).status, 400);
  h.cfg.socialV2.wake.preSleepWaitEnabled = false;
  const marked = await mark();
  assert.equal(marked.status, 200, JSON.stringify(marked.body));
  assert.equal(marked.body.markedCount, 1);
  const sent = await invoke('messaging/send', { messages: '动态发送' });
  assert.equal(sent.status, 200);
  assert.equal(sent.body.sent, 1);

  const switches = h.cfg.conversations[key].capabilities;
  switches.messaging = 'script';
  switches['web-search'] = 'off';
  assert.ok(!(await manifest()).includes('web_fetch'));
  assert.ok(!(await manifest()).includes('qq_send_message'));
  assert.equal((await invoke('messaging/send', { messages: '关闭后拒绝' })).status, 403);
  assert.equal((await request('/api/agent/send/group', { groupId: '456', message: '旧入口也拒绝' }, {
    ...auth, 'x-console-token': consoleToken, 'x-agent-call': '1',
  })).status, 403);
});

test('console switches extension modes and backend overrides on the running bridge', async (t) => {
  const example = new URL('../plugins/capabilities/example-echo/index.js', import.meta.url);
  const h = await bridgeHarness({
    config: {
      capabilities: { externalAllowlist: ['example-echo'] },
      backends: { probe: { type: 'codex-cli', bin: process.execPath } },
      conversations: { 'group:0456': { profile: 'autonomous', capabilities: { 'wake-presence': 'off' } } },
    },
    files: { 'plugins/capabilities/example-echo/index.js': `export { default } from ${JSON.stringify(example.href)};` },
  });
  h.setMode('reserved2');
  const server = h.startConsoleServer();
  if (!server.listening) await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await h.close();
  });
  const request = async (path, body, headers = { 'x-console-token': consoleToken }) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      headers: { ...headers, 'content-type': 'application/json' },
      method: body === undefined ? 'GET' : 'POST', body: JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() };
  };
  const endpoint = '/api/console/capabilities';
  const echo = 'example-echo';
  assert.equal((await request(endpoint, undefined, {})).status, 401);
  const catalog = await request('/api/console/backends?convKey=' + key);
  assert.equal(catalog.status, 200, JSON.stringify(catalog.data));
  assert.equal(catalog.data.backends[0].id, 'dsh-web');
  assert.equal(typeof catalog.data.backends[0].restricted, 'boolean');
  const cli = catalog.data.backends.find(backend => backend.id === 'probe');
  assert.equal(cli.version, process.version);
  assert.equal(cli.healthy, true);
  assert.equal(cli.restricted, false);
  assert.equal((await request(endpoint)).data.capabilities[echo], 'off');
  const agent = { 'x-agent-token': h.getSocialV2State(key).agentToken };
  const invoke = () => request('/api/agent/invoke/example-echo/echo', { text: '你好' }, agent);
  assert.equal((await invoke()).status, 403);
  assert.equal((await request(endpoint, { capabilities: { [echo]: 'hybrid' } })).status, 200);
  assert.equal((await invoke()).data.text, '你好');
  assert.ok((await request('/api/agent/manifest', undefined, agent)).data.tools.some(t => t.name === 'qq_example_echo'));
  assert.equal((await request(endpoint, { convKey: key, capabilities: { [echo]: 'script' } })).data.capabilities[echo], 'script');
  assert.equal((await invoke()).status, 403);
  await h.handleIncoming('group', 456, {
    message_type: 'group', group_id: 456, user_id: 999, self_id: 888, message_id: 100,
    sender: { card: '小明' }, message: [{ type: 'text', data: { text: 'echo 你好' } }],
  }, h.cfg);
  assert.match(await readFile(path.join(h.temp, 'state', 'bridge.log'), 'utf8'), /example-echo 已处理 2 个字符/);
  assert.equal((await request(endpoint, { convKey: key, capabilities: { [echo]: null } })).data.capabilities[echo], 'hybrid');
  assert.equal((await request(endpoint, { convKey: key, backend: 'missing' })).status, 400);
  assert.equal((await request(endpoint, { backend: 'none' })).data.backend, null);
  assert.equal((await request(endpoint, { convKey: key, backend: 'dsh-web' })).data.backend, 'dsh-web');
  const stored = readProfileConfig(JSON.parse(await readFile(path.join(h.temp, 'config.json'), 'utf8')));
  assert.equal(resolveProfile(stored, key, 'chat').backend, 'dsh-web');
  assert.equal(resolveProfile(stored, otherKey, 'chat').backend, null);
  assert.equal(resolveProfile(stored, key, 'chat').capabilities[echo], 'hybrid');
  assert.equal((await request(endpoint, { convKey: key, backend: null })).data.backend, null);
});

test('DSH 会话注册动态工具并在绑定被撤销时移除工具', async () => {
  const { apply } = await import('../plugins/qq-agent-presets/session-tools.mjs');
  const { writeFile } = await import('node:fs/promises');
  const h = await bridgeHarness();
  const server = h.startConsoleServer();
  if (!server.listening) await once(server, 'listening');
  const callbacks = new Map();
  const hooks = new Map();
  const tools = new Map();
  const listen = (map, name, callback) => {
    map.set(name, callback);
    return () => map.delete(name);
  };
  try {
    h.setMode('reserved2');
    const agent = {
      id: await h.ensureSession(key),
      ctx: {
        on: (name, callback) => listen(hooks, name, callback),
        tools: { register: definition => listen(tools, definition.name, definition) },
      },
    };
    const configPath = path.join(h.temp, 'config.json');
    const config = JSON.parse(await readFile(configPath, 'utf8'));
    await writeFile(configPath, JSON.stringify({ ...config, consolePort: server.address().port }));
    apply({ agents: { list: () => [agent] }, on: (name, callback) => listen(callbacks, name, callback) }, { stateRoot: h.temp });
    const refresh = () => hooks.get('agent/request')({ agent }, () => 'ready');
    assert.equal(await refresh(), 'ready');
    const lookup = tools.get('mcp__snowluma__qq_get_unread_messages');
    assert.ok(lookup);
    assert.equal(Object.hasOwn(lookup.parameters.properties, 'token'), false);
    const result = await lookup.execute({}, { agent });
    assert.equal(JSON.parse(result.content[0].text).result.unreadCount, 0);
    await assert.rejects(lookup.execute({}, { agent: { id: 'qqb-g-789' } }), /该会话不可用/);
    h.retireSession(key);
    await assert.rejects(lookup.execute({}, { agent }), /该会话不可用/);
    await assert.rejects(refresh(), /该会话不可用/);
    assert.equal(tools.size, 0);
    await callbacks.get('agent/disposed')({ agent });
    assert.equal(hooks.size, 0);
  } finally {
    await callbacks.get('dispose')?.();
    await new Promise(resolve => server.close(resolve));
    await h.close();
  }
});

test('Audit regressions: allowlist, restored v2 tools, profile/script dual-mode, error redaction, storage fallback & schedules', async (t) => {
  const { createCapabilityRegistry, loadCapabilityRegistry } = await import('../src/runtime/capability-registry.js');
  const { createInvocationGateway } = await import('../src/runtime/invocation-gateway.js');
  const { createScriptRunner } = await import('../src/runtime/script-runner.js');
  const { defineCapability, actionReply } = await import('../src/runtime/define-capability.js');
  const { conversationDocumentPaths, readConversationState, saveConversationDocuments } = await import('../src/store/conversation-documents.js');
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const os = await import('node:os');
  const { z } = await import('zod');

  // AUDIT-001: externalAllowlist defaults to [] and external capabilities receive frozen read-only services
  const example = new URL('../plugins/capabilities/example-echo/index.js', import.meta.url);
  const hBlocked = await bridgeHarness({
    files: { 'plugins/capabilities/example-echo/index.js': `export { default } from ${JSON.stringify(example.href)};` },
  });
  t.after(() => hBlocked.close());
  const regDefault = await loadCapabilityRegistry(hBlocked);
  assert.equal(regDefault.get('example-echo', 'echo'), undefined, 'unlisted extension must not be loaded');

  const mutateCap = defineCapability({
    id: 'mutator',
    version: 1,
    requires: ['log'],
    actions: {
      tryMutate: {
        memberSemantic: 'session',
        inputSchema: z.strictObject({}),
        execute({ services }) {
          assert.throws(() => { services.log = () => {}; }, TypeError);
          return actionReply({ ok: true });
        },
      },
    },
  });
  const fakeBridge = {
    log: () => {},
    modeAllowed: () => true,
    modeForKey: () => 'chat',
    cfg: { conversations: { [key]: { capabilities: { mutator: 'script' } } } },
    conversationEpoch: () => 0,
  };
  const mutReg = createCapabilityRegistry(fakeBridge, [mutateCap]);
  const mutGw = createInvocationGateway(fakeBridge, mutReg);
  assert.equal((await mutGw.invokeLocal('mutator', 'tryMutate', {}, { type: 'script', convKey: key })).status, 200);

  // AUDIT-005 & AUDIT-011: uncaught execute() error redacted for agent + formatForAgent hook + ScriptRunner schedules/stop
  let ticks = 0;
  let stopped = false;
  const probeCap = defineCapability({
    id: 'probe-cap',
    version: 1,
    requires: ['log'],
    actions: {
      boom: {
        toolName: 'qq_probe_boom',
        description: 'throws',
        policyGroup: 'read',
        memberSemantic: 'session',
        inputSchema: z.strictObject({}),
        execute() { throw new Error('secret /Users/alice/id_rsa 123456789'); },
      },
      fmt: {
        toolName: 'qq_probe_fmt',
        description: 'formats',
        policyGroup: 'read',
        memberSemantic: 'session',
        inputSchema: z.strictObject({}),
        execute() { return actionReply({ ok: true, raw: 'hello' }); },
      },
    },
    script: {
      schedules: [{ id: 'tick', intervalMs: 25, run: () => { ticks += 1; } }],
      stop: () => { stopped = true; },
    },
    plugin: {
      formatForAgent: (actionId, value) => actionId === 'fmt' ? { ...value, formatted: true } : value,
    },
  });
  const logs = [];
  const probeBridge = {
    log: (m) => logs.push(m),
    cfg: { conversations: { [key]: { capabilities: { 'probe-cap': 'hybrid' } } } },
    currentMode: 'chat',
    modeAllowed: () => true,
    modeForKey: () => 'chat',
    modeAdapterForKey: () => ({ toolPolicy: { groups: ['read'], deny: [] } }),
    v2ToolEnabled: () => true,
    hasKnownTokenFragment: () => false,
    projectForModel: (v) => v,
    redactSensitiveText: (s) => String(s).replace(/\/Users\/\S+/g, '[REDACTED]'),
    redactKnownTokensOnly: (s) => s,
    socialV2: { paused: false, conversations: new Map([[key, { agentToken: 'tok-probe', recentMessages: [], unread: [] }]]) },
    conversationEpoch: () => 0,
  };
  const probeReg = createCapabilityRegistry(probeBridge, [probeCap]);
  const probeGw = createInvocationGateway(probeBridge, probeReg);
  const bound = probeGw.bindAgent('tok-probe');
  const boomRes = await bound.invoke('probe-cap', 'boom', {});
  assert.equal(boomRes.status, 500);
  assert.equal(boomRes.value.error, '能力执行失败');
  assert.ok(!JSON.stringify(boomRes.value).includes('id_rsa'));
  const fmtRes = await bound.invoke('probe-cap', 'fmt', {});
  assert.equal(fmtRes.value.formatted, true);
  const runner = createScriptRunner(probeBridge, probeReg, probeGw);
  runner.start();
  await new Promise((r) => setTimeout(r, 70));
  runner.stop();
  assert.ok(ticks >= 1 && stopped, 'ScriptRunner schedules should tick and stop cleanly');

  // AUDIT-009: missing wake-presence.json / agent-tokens.json degrades gracefully when windows.json exists
  const docDir = mkdtempSync(path.join(os.tmpdir(), 'qq-docs-'));
  t.after(() => rmSync(docDir, { recursive: true, force: true }));
  const files = conversationDocumentPaths(path.join(docDir, 'social-v2.json'));
  saveConversationDocuments(files, {
    windows: { conversations: { [key]: { recentMessages: [], unread: [], lastUnreadSeq: 3 } } },
    tokens: { conversations: { [key]: { token: 'tok-a', epoch: 1 } } },
    wake: { paused: false, conversations: { [key]: { bootstrapSent: true } } },
  });
  rmSync(files.wake, { force: true });
  const recovered = readConversationState(files);
  assert.equal(recovered.conversations[key].lastUnreadSeq, 3);
  assert.equal(recovered.conversations[key].agentToken, 'tok-a');

  // AUDIT-002, AUDIT-003, AUDIT-004, AUDIT-010: full harness check
  const h = await bridgeHarness({
    config: {
      sendDelayMs: 0,
      allow: { private: ['123'], groups: ['456', '789'] },
      socialV2: {
        voice: { enabled: true, maxPerMinute: 10 },
        tools: { getPrompt: true, socialState: true, getSelfImage: true, feedback: true, sendMessage: true, sendPoke: true },
      },
      conversations: {
        'group:456': { profile: 'autonomous' },
        'group:789': { profile: 'script-only' },
      },
    },
    files: { 'audio/example.amr': 'fixture audio' },
    globals: {
      inspectAudio: async () => ({ ok: true, size: 13, duration: 1, codec: 'amr', warnings: [] }),
      sleep: async () => {},
    },
  });
  const server = h.startConsoleServer();
  if (!server.listening) await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
    await h.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  // Global mode is chat, yet group:456 has profile=autonomous -> resolves to reserved2 and exposes restored v2 tools!
  h.setMode('chat');
  assert.equal(h.modeForKey('group:456'), 'reserved2');
  const token456 = h.getSocialV2State('group:456').agentToken;
  const manifestRes = await (await fetch(base + '/api/agent/manifest', { headers: { 'x-agent-token': token456 } })).json();
  const names = manifestRes.tools.map((tool) => tool.name);
  for (const required of ['qq_get_prompt', 'qq_social_state', 'qq_get_self_image', 'qq_report_feedback']) {
    assert.ok(names.includes(required), `manifest should include ${required}`);
  }
  const stateRes = await (await fetch(base + '/api/agent/invoke/context-media/state', {
    method: 'POST', headers: { 'x-agent-token': token456, 'content-type': 'application/json' }, body: '{}',
  })).json();
  assert.equal(stateRes.ok, true);
  const fbRes = await (await fetch(base + '/api/agent/invoke/context-media/feedback', {
    method: 'POST', headers: { 'x-agent-token': token456, 'content-type': 'application/json' }, body: JSON.stringify({ message: '测试反馈', level: 'info' }),
  })).json();
  assert.equal(fbRes.ok, true);

  // AUDIT-004: script/operator can invoke messaging/send & interaction/poke in script-only / chat mode!
  const scriptSend = await h.invokeCapability('group:789', 'messaging', 'send', { messages: '脚本主动发送' });
  assert.equal(scriptSend.status, 200, JSON.stringify(scriptSend));
  h.bot.getGroupMemberList = async () => [{ user_id: 111, nickname: '群友' }];
  const pokes = [];
  h.bot.raw = async (action, params) => { pokes.push({ action, params }); return {}; };
  const scriptPoke = await h.invokeCapability('group:789', 'interaction', 'poke', { targetUserId: '111' });
  assert.equal(scriptPoke.status, 200, JSON.stringify(scriptPoke));
  assert.deepEqual(pokes, [{ action: 'group_poke', params: { group_id: 789, user_id: 111 } }]);

  // AUDIT-003: switching messaging to script on an autonomous (reserved2) conversation allows auto-text outbound!
  h.cfg.conversations['group:456'].capabilities = { messaging: 'script' };
  h.getSocialV2State('group:456').recentMessages.push({ userId: '111', text: 'hello' });
  await h.sendToQQ('group:456', '自动文本回复', { ai: true });
  assert.ok(h.calls.sent.some((entry) => entry.text === '自动文本回复'));

  // AUDIT-010: POST /api/console/scheduler/reset clears CLI backendSessions
  h.state.backendSessions = { 'group:456': { backendId: 'cli', sessionId: '00000000-0000-0000-0000-000000000001' } };
  const resetRes = await fetch(base + '/api/console/scheduler/reset', {
    method: 'POST', headers: { 'x-console-token': consoleToken, 'content-type': 'application/json' }, body: '{}',
  });
  assert.equal(resetRes.status, 200);
  assert.equal(h.state.backendSessions?.['group:456'], undefined);
});

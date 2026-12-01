import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { bridgeHarness } from './audit-bridge-harness.mjs';
import { createTurnSpawnRunner } from '../src/backends/runners/turn-spawn.js';

const owner = 'private:123';
const mock = fileURLToPath(new URL('./fixtures/backend-cli.mjs', import.meta.url));
const readRecords = async (file) => (await readFile(file, 'utf8')).trim().split('\n').map(JSON.parse);

async function eventually(predicate) {
  const end = Date.now() + 5000;
  do {
    if (await predicate()) return;
    await delay(20);
  } while (Date.now() < end);
  assert.fail('condition did not become true');
}

async function fixture(t, type) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'qq-cli-run-'));
  const trace = path.join(dir, 'trace.jsonl');
  const h = await bridgeHarness({ config: {
    allow: { groups: ['456', '789', '999'], private: ['123'] },
    sendDelayMs: 0,
    ackMessage: '',
    socialV2: { wake: { maxWakePerMinute: 0, maxWakePerHour: 0 } },
    modes: { defaults: { group: 'chat' }, engine: { chat: true } },
    backends: { cli: { type: type + '-cli', bin: process.execPath, args: [mock, type, trace], timeoutMs: 8000 } },
    conversations: {
      [owner]: { backend: 'cli', trustTier: 'privileged' },
      'group:456': { backend: 'cli', trustTier: 'privileged' },
      'group:789': { profile: 'script-only' },
    },
  } });
  const server = h.startConsoleServer();
  t.after(async () => {
    await h.backendRuntime.stop();
    await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
    await h.close();
    await rm(dir, { recursive: true, force: true });
  });
  if (!server.listening) await once(server, 'listening');
  h.setMode('closed-agent');
  return { h, trace, base: `http://127.0.0.1:${server.address().port}` };
}

for (const type of ['codex', 'agy', 'dsh']) {
  test(`${type} launches with a private scoped MCP, records usage and resumes its own thread`, { timeout: 15000 }, async (t) => {
    const { h, trace, base } = await fixture(t, type);
    process.env.QQ_BRIDGE_TEST_SECRET = 'fixture-env-secret';
    t.after(() => { delete process.env.QQ_BRIDGE_TEST_SECRET; });
    const originalToken = h.getSocialV2State(owner).agentToken;
    assert.equal((await fetch(base + '/api/agent/manifest', { headers: { 'x-agent-token': originalToken } })).status, 403);
    const legacy = await fetch(base + '/api/agent/status', {
      headers: { 'x-console-token': 'fixture-console-token', 'x-agent-call': '1', 'x-agent-token': originalToken },
    });
    assert.equal(legacy.status, 403);
    h.setReady(false);
    const cli = await h.deliverPrompt(owner, '第一条输入');
    assert.equal(cli.ok, true, JSON.stringify(cli));
    assert.equal((await h.deliverPrompt('group:789', 'pure script')).skipped, true);
    const denied = await h.deliverPrompt('group:456', 'group content');
    assert.equal(denied.ok, false);
    assert.match(denied.error, /restricted-tool-isolation-unverified/);
    await eventually(() => h.calls.sent.filter(({ text }) => text === '命令行回复').length === 1);
    assert.equal(h.calls.prompts.length, 0);
    const session = JSON.parse(await readFile(path.join(h.temp, 'state', 'sessions.json'), 'utf8')).backendSessions[owner];
    assert.equal(session.backendThreadId, type + '-thread');
    assert.equal(session.turnCount, 1);
    const first = (await readRecords(trace))[0];
    assert.equal(first.type, type);
    assert.equal(first.configMode, 0o600);
    assert.equal(first.hasSecret, false);
    assert.equal(first.hasTokenInEnv, false);
    assert.notEqual(first.token, originalToken);
    assert.ok(first.home.startsWith(path.join(h.temp, 'state', 'backend-workspaces')));
    assert.equal((await stat(first.cwd)).mode & 0o777, 0o700);
    assert.ok(first.prompt.includes('第一条输入'));
    for (const secret of [first.token, originalToken]) {
      assert.ok(!first.prompt.includes(secret) && !first.args.join(' ').includes(secret));
    }
    assert.equal((await fetch(base + '/api/agent/manifest', { headers: { 'x-agent-token': first.token } })).status, 403);
    await eventually(() => !h.turnEngine.isBusy(owner));
    h.setReady(true);
    const [second, web] = await Promise.all([
      h.deliverPrompt(owner, '第二条输入'), h.deliverPrompt('group:999', 'Web turn'),
    ]);
    assert.equal(second.ok, true);
    assert.equal(web.ok, true);
    await eventually(() => h.calls.sent.filter(({ text }) => text === '命令行回复').length === 2);
    assert.equal(h.calls.prompts.length, 1);
    const records = await readRecords(trace);
    assert.equal(records.length, 2);
    assert.notEqual(records[0].token, records[1].token);
    assert.equal(records[0].cwd, records[1].cwd);
    assert.ok(records[1].args.includes(type + '-thread'));
    await eventually(async () => (await readFile(path.join(h.temp, 'state', 'token-usage.jsonl'), 'utf8')).includes(owner));
  });
}

test('spawn runner kills a non-cooperative process group on timeout', { timeout: 8000, skip: process.platform === 'win32' }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'qq-cli-timeout-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const trace = path.join(dir, 'trace.jsonl');
  const run = createTurnSpawnRunner({ killGraceMs: 100 });
  const events = [];
  for await (const event of run({
    bin: process.execPath, args: [mock, 'hang', trace], cwd: dir,
    env: { PATH: process.env.PATH }, input: '', timeoutMs: 750, decode: () => [],
  })) events.push(event);
  assert.equal(events.at(-1).code, 'backend-timeout');
  const [{ parent, worker }] = await readRecords(trace);
  assert.throws(() => process.kill(parent, 0), { code: 'ESRCH' });
  await eventually(() => {
    try { process.kill(worker, 0); return false; }
    catch (error) { return error.code === 'ESRCH'; }
  });
});

test('dsh-cli restricted preset, unsafeAllowLocalToolsInGroups override, stderr diagnostics and noise line tolerance', { timeout: 10000 }, async () => {
  const { createCliBackend } = await import('../src/backends/cli.js');
  const warnings = [];
  const okProbe = async () => ({ stdout: 'dsh 1.0.0\n', stderr: '' });

  // dsh-cli with restricted preset passes verifyRestrictedSandbox
  const dshRestricted = createCliBackend('dsh-safe', { type: 'dsh-cli', cliProfile: 'qq-chat-v2' }, { probe: okProbe, log: (m) => warnings.push(m) });
  const dshCheck = await dshRestricted.verifyRestrictedSandbox();
  assert.equal(dshCheck.ok, true);
  assert.equal(dshCheck.code, 'dsh-restricted-preset');
  assert.equal(dshRestricted.capabilities.canDisableLocalTools, true);

  // codex-cli with explicit unsafeAllowLocalToolsInGroups passes with unsafeOverride flag
  const codexUnsafe = createCliBackend('codex-unsafe', { type: 'codex-cli', unsafeAllowLocalToolsInGroups: true }, { probe: okProbe, log: (m) => warnings.push(m) });
  const unsafeCheck = await codexUnsafe.verifyRestrictedSandbox();
  assert.equal(unsafeCheck.ok, true);
  assert.equal(unsafeCheck.unsafeOverride, true);

  // TurnSpawnRunner ignores non-JSON stdout banner lines and captures stderr on failure
  const run = createTurnSpawnRunner({ killGraceMs: 100 });
  const okEvents = [];
  for await (const event of run({
    bin: process.execPath,
    args: ['-e', 'console.log("banner noise"); console.log(JSON.stringify({ type: "done" }));'],
    cwd: process.cwd(),
    env: { PATH: process.env.PATH },
    input: '',
    timeoutMs: 3000,
    decode: (ev) => ev.type === 'done' ? [{ type: 'turn/end', outcome: 'completed' }] : [],
  })) okEvents.push(event);
  assert.equal(okEvents.at(-1).type, 'turn/end');
  assert.equal(okEvents.at(-1).outcome, 'completed');

  const errEvents = [];
  for await (const event of run({
    bin: process.execPath,
    args: ['-e', 'console.error("fatal-auth-expired"); process.exit(1);'],
    cwd: process.cwd(),
    env: { PATH: process.env.PATH },
    input: '',
    timeoutMs: 3000,
    decode: () => [],
  })) errEvents.push(event);
  assert.equal(errEvents.at(-1).type, 'turn/error');
  assert.match(errEvents.at(-1).stderrTail, /fatal-auth-expired/);
});

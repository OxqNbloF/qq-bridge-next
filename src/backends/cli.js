import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTurnSpawnRunner } from './runners/turn-spawn.js';
import { createTurnFiles, installTurnConfig, prepareWorkspace, seedCodexCredentials } from './sandbox.js';
import { decodeAgy, decodeCodex, decodeDsh } from './agent-events.js';

const exec = promisify(execFile);
const mcpScript = fileURLToPath(new URL('../surfaces/mcp-bridge.js', import.meta.url));
const toolRestrictScript = fileURLToPath(new URL('../../plugins/qq-agent-presets/qq-tool-restrict.mjs', import.meta.url));
const restrictedDshProfiles = new Set(['qq-chat', 'qq-chat-v2']);
const mcpName = 'qq_bridge';
const tomlString = (value) => JSON.stringify(value);
const configuredBin = (config) => config.bin ?? config.type.slice(0, -4);

function codexConfig(mcp, config, handle) {
  const mode = handle.privileged && config.cwd ? 'workspace-write' : 'read-only';
  return [
    'approval_policy = "never"',
    'cli_auth_credentials_store = "file"',
    `sandbox_mode = ${tomlString(mode)}`,
    'web_search = "disabled"',
    `[mcp_servers.${mcpName}]`,
    'required = true',
    `command = ${tomlString(mcp.command)}`,
    `args = ${JSON.stringify(mcp.args)}`,
    `[mcp_servers.${mcpName}.env]`,
    ...Object.entries(mcp.env).map(([key, value]) => `${key} = ${tomlString(value)}`),
    '',
  ].join('\n');
}

const drivers = {
  'codex-cli': {
    images: true,
    decode: decodeCodex,
    async prepare({ config, handle, mcp, imagePaths }) {
      const common = [
        '--json', '--skip-git-repo-check',
        ...(config.model ? ['--model', config.model] : []),
        ...imagePaths.flatMap((file) => ['--image', file]),
      ];
      const release = await installTurnConfig(handle.env.CODEX_HOME, 'config.toml', codexConfig(mcp, config, handle));
      const resume = handle.backendThreadId;
      return {
        args: resume ? ['exec', 'resume', ...common, resume, '-'] : ['exec', ...common, '--color', 'never', '-'],
        release,
      };
    },
  },
  'agy-cli': {
    images: false,
    decode: decodeAgy,
    async prepare({ config, handle, mcp }) {
      const release = await installTurnConfig(path.join(handle.home, '.gemini', 'config'), 'mcp_config.json',
        JSON.stringify({ mcpServers: { [mcpName]: mcp } }));
      return {
        input: (prompt) => JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n',
        args: ['--input-format', 'stream-json', '--output-format', 'stream-json',
          ...(config.model ? ['--model', config.model] : []),
          ...(handle.backendThreadId ? ['--conversation', handle.backendThreadId] : [])],
        release,
      };
    },
  },
  'dsh-cli': {
    images: false,
    decode: decodeDsh,
    async prepare({ config, handle, mcp, files }) {
      const insert = [{
        id: 'qq-bridge-mcp', name: '@deepseek-ai/dsh-mcp-client', config: { ...mcp, serverName: mcpName, transport: 'stdio', failOnStartupError: true },
      }];
      if (!handle.privileged && fs.existsSync(toolRestrictScript)) {
        insert.push({ id: 'qq-tool-restrict', name: toolRestrictScript, config: {} });
      }
      const patch = await files.write('mcp.yml', JSON.stringify([{ insert }]));
      return {
        args: ['--profile', config.cliProfile ?? 'headless', '--patch', patch, '--json',
          '--permission-mode', handle.privileged && config.cwd ? 'workspace-write' : 'read-only',
          '--approval-policy', 'never',
          ...(handle.backendThreadId ? ['--session-id', handle.backendThreadId] : []), '-'],
      };
    },
  },
};

const imageExtensions = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
const checkEnv = () => Object.fromEntries(['PATH', 'LANG', 'LC_ALL'].filter((name) => process.env[name]).map((name) => [name, process.env[name]]));

export function createCliBackend(id, config, { run = createTurnSpawnRunner(), probe = exec, log = () => {} } = {}) {
  const driver = drivers[config.type];
  const binName = configuredBin(config);
  const bin = /[\\/]/.test(binName) ? path.resolve(binName) : binName;
  const prefix = config.args ?? [];
  const hasDshRestrictedPreset = config.type === 'dsh-cli' && restrictedDshProfiles.has(config.cliProfile) && fs.existsSync(toolRestrictScript);
  let checked;
  function checkHealth() {
    if (checked && Date.now() < checked.expires) return checked.result;
    const result = probe(bin, [...prefix, '--version'], { env: checkEnv(), timeout: 5000, maxBuffer: 65536 })
      .then(({ stdout, stderr }) => ({ ok: true, version: String(stdout || stderr || '').trim().split('\n')[0].slice(0, 160) }))
      .catch((error) => ({ ok: false, code: error?.code === 'ENOENT' ? 'backend-not-installed' : 'backend-probe-failed' }));
    checked = { result, expires: Date.now() + 30000 };
    return result;
  }

  async function verifyRestrictedSandbox() {
    const health = await checkHealth();
    if (!health.ok) return { ok: false, code: health.code };
    if (hasDshRestrictedPreset) return { ok: true, code: 'dsh-restricted-preset' };
    if (config.unsafeAllowLocalToolsInGroups === true) {
      return { ok: true, unsafeOverride: true, code: 'unsafe-local-tools-override' };
    }
    return { ok: false, code: 'restricted-tool-isolation-unverified' };
  }

  async function prepareSession({ root, sessionId, backendThreadId, trustTier }) {
    const privileged = trustTier === 'privileged';
    const health = privileged ? await checkHealth() : await verifyRestrictedSandbox();
    if (!health.ok) throw Object.assign(new Error(`后端不可用：${id} (${health.code})`), { code: health.code });
    if (!privileged && health.unsafeOverride) {
      log(`⚠️ [安全告警] 后端 ${id} (${config.type}) 通过 unsafeAllowLocalToolsInGroups=true 接入非管理员受限会话；本地工具隔离未通过校验！`);
    }
    const workspace = await prepareWorkspace({ root, id: sessionId, type: config.type, config, privileged });
    if (privileged && config.type === 'codex-cli' && config.authFile) {
      await seedCodexCredentials(workspace.env.CODEX_HOME, path.resolve(config.authFile));
    }
    return { ...workspace, privileged, backendThreadId };
  }

  async function* sendTurn(handle, turn) {
    const files = await createTurnFiles(handle);
    let release;
    try {
      const mcp = {
        command: process.execPath,
        args: [mcpScript],
        env: { QQ_BRIDGE_URL: turn.bridgeUrl, QQ_BRIDGE_AGENT_TOKEN: turn.agentToken },
      };
      const imagePaths = [];
      if (driver.images) for (const image of turn.images ?? []) {
        const ext = Object.hasOwn(imageExtensions, image.mediaType) ? imageExtensions[image.mediaType] : null;
        if (ext) imagePaths.push(await files.write(`image-${imagePaths.length}.${ext}`, Buffer.from(image.data, 'base64')));
      }
      const prepared = await driver.prepare({ config, handle, mcp, files, imagePaths });
      release = prepared.release;
      yield* run({
        bin, args: [...prefix, ...prepared.args], cwd: handle.cwd, env: handle.env,
        input: prepared.input ? prepared.input(turn.prompt) : turn.prompt, signal: turn.signal, timeoutMs: config.timeoutMs ?? turn.timeoutMs ?? 300000, decode: driver.decode,
      });
    } finally {
      try { await release?.(); } finally { await files.close(); }
    }
  }

  return Object.freeze({
    id,
    type: config.type,
    config,
    capabilities: Object.freeze({
      supportsMcp: true, supportsSessionResume: true, supportsImageInput: driver.images,
      canDisableLocalTools: hasDshRestrictedPreset, transportMode: 'turn-spawn',
    }),
    checkHealth, verifyRestrictedSandbox, prepareSession, sendTurn,
    abortTurn: (controller) => controller.abort(),
    resetSession: (controller) => controller?.abort(),
  });
}

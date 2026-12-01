import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import sticker from '../capabilities/sticker/index.js';
import voice from '../capabilities/voice/index.js';

import webSearch from '../capabilities/web-search/index.js';
import memory from '../capabilities/memory/index.js';
import contextMedia from '../capabilities/context-media/index.js';
import messaging from '../capabilities/messaging/index.js';
import interaction from '../capabilities/interaction/index.js';
import wakePresence from '../capabilities/wake-presence/index.js';

const builtins = [sticker, voice, webSearch, memory, contextMedia, messaging, interaction, wakePresence];
const ruleFor = (capability, action) => [action.policyGroup ?? capability.id, action.toolFlag, action.memberSemantic];

export const CAPABILITY_TOOL_ROUTES = Object.freeze(Object.fromEntries(
  builtins.flatMap((capability) => Object.entries(capability.actions).flatMap(([actionId, action]) =>
    (action.legacyRoutes ?? []).map((route) => [route, Object.freeze({ capId: capability.id, actionId, rule: Object.freeze(ruleFor(capability, action)) })]),
  )),
));

export const CAPABILITY_TOOL_FLAGS = Object.freeze(Object.fromEntries(
  Object.values(CAPABILITY_TOOL_ROUTES).filter(({ rule }) => rule[1]).map(({ capId, rule }) => [rule[1], capId]),
));

const EXTERNAL_SERVICE_ALLOWLIST = new Set([
  'log', 'appendActivity', 'identityDisplayName', 'identityAliases', 'renderIdentityRoster',
  'enqueueOutbound', 'sendToQQ', 'getSocialV2State', 'memoryAPI', 'terms',
]);

export async function loadCapabilityRegistry(bridge) {
  const allowlist = bridge.cfg?.capabilities?.externalAllowlist ?? [];
  const extensions = await loadExtensions(bridge.ROOT, allowlist, bridge.log);
  return createCapabilityRegistry(bridge, [...builtins, ...extensions]);
}

async function loadExtensions(root, allowlist = [], log = () => {}) {
  if (!root) return [];
  const allowed = new Set(Array.isArray(allowlist) ? allowlist : []);
  if (!allowed.size) return [];
  const directory = path.join(root, 'plugins', 'capabilities');
  if (!fs.existsSync(directory)) return [];
  const names = fs.readdirSync(directory, { withFileTypes: true }).filter((item) => item.isDirectory())
    .map((item) => item.name).sort();
  const extensions = [];
  for (const name of names) {
    if (!allowed.has(name)) {
      log?.(`[capabilities] 跳过未列入 externalAllowlist 的扩展目录：${name}`);
      continue;
    }
    const entryFile = path.join(directory, name, 'index.js');
    if (!fs.existsSync(entryFile)) {
      throw new TypeError(`白名单扩展缺少入口文件：${name}/index.js`);
    }
    const { default: capability } = await import(pathToFileURL(entryFile).href);
    if (!/^[a-z][a-z0-9-]*$/.test(name) || capability?.id !== name || !capability.actions) {
      throw new TypeError(`扩展能力定义无效：${name}`);
    }
    for (const serviceName of capability.requires ?? []) {
      if (!EXTERNAL_SERVICE_ALLOWLIST.has(serviceName)) {
        throw new TypeError(`扩展能力请求了未授权内核服务：${name} -> ${serviceName}`);
      }
    }
    for (const [id, action] of Object.entries(capability.actions)) {
      if (!/^[a-z][a-z0-9-]*$/.test(id) || typeof action.execute !== 'function' ||
          typeof action.inputSchema?.safeParse !== 'function' ||
          !['session', 'content', 'roster', 'memoryRead', 'derive', 'respond'].includes(action.memberSemantic)) {
        throw new TypeError(`扩展能力动作无效：${name}/${id}`);
      }
    }
    extensions.push(capability);
  }
  return extensions;
}

export function createCapabilityRegistry(bridge, capabilities = builtins) {
  const entries = new Map();
  const toolNames = new Set();
  const registered = [];
  const ids = new Set();
  for (const capability of capabilities) {
    if (ids.has(capability.id)) throw new Error(`重复的能力：${capability.id}`);
    ids.add(capability.id);
    const external = !builtins.includes(capability);
    const services = Object.defineProperties({}, Object.fromEntries(capability.requires.map((name) => [name, external ? {
      get: () => bridge[name],
      enumerable: true,
    } : {
      get: () => bridge[name],
      set: (value) => { bridge[name] = value; },
    }])));
    if (external) Object.freeze(services);
    registered.push({ capability, services, external });
    for (const [actionId, action] of Object.entries(capability.actions)) {
      const key = `${capability.id}/${actionId}`;
      if (entries.has(key) || (action.toolName && toolNames.has(action.toolName))) throw new Error(`重复的能力动作或工具名：${key}`);
      if (action.toolName) toolNames.add(action.toolName);
      entries.set(key, Object.freeze({
        capId: capability.id, actionId, capability, action, services,
        rule: Object.freeze(ruleFor(capability, action)),
      }));
    }
  }
  return Object.freeze({
    get: (capId, actionId) => entries.get(`${capId}/${actionId}`),
    list: () => entries.values(),
    capabilities: () => registered.values(),
  });
}

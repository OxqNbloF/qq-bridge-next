import { z } from 'zod';
import { canonicalV2Key } from '../policy/access.js';

const pilotMode = z.enum(['off', 'script', 'plugin', 'hybrid']);
const capabilityModes = z.record(z.string(), pilotMode);
const capabilityId = z.string().regex(/^[a-z][a-z0-9-]*$/);
const backendId = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
const capabilitiesConfigSchema = z.object({
  externalAllowlist: z.array(capabilityId).max(100).default([]),
}).default({ externalAllowlist: [] });
const profileSchema = z.object({
  backend: z.union([backendId, z.null()]).optional(),
  trustTier: z.enum(['restricted', 'privileged']).optional(),
  capabilities: capabilityModes.optional(),
  options: z.object({
    'wake-presence': z.object({ scriptTrigger: z.enum(['always', 'mention-only', 'social-rules']).optional() }).optional(),
  }).optional(),
});
const conversationSchema = profileSchema.extend({ profile: z.string().min(1).optional() });

const shared = { 'web-search': 'hybrid', memory: 'hybrid', 'context-media': 'hybrid', interaction: 'script' };

export const profileDefaults = Object.freeze({
  chat: { ...shared, messaging: 'script', 'wake-presence': 'script', sticker: 'off', voice: 'off' },
  'social-script': { ...shared, messaging: 'hybrid', 'wake-presence': 'script', sticker: 'script', voice: 'script' },
  autonomous: { ...shared, messaging: 'plugin', 'wake-presence': 'hybrid', interaction: 'hybrid', sticker: 'plugin', voice: 'plugin' },
  privileged: { ...shared, messaging: 'hybrid', 'wake-presence': 'hybrid', interaction: 'hybrid', sticker: 'plugin', voice: 'plugin' },
  'script-only': { 'web-search': 'script', memory: 'script', 'context-media': 'script', interaction: 'script', messaging: 'script',
    'wake-presence': 'script', sticker: 'script', voice: 'script' },
});

export const legacyProfiles = Object.freeze({ chat: 'chat', reserved: 'social-script', reserved2: 'autonomous', 'closed-agent': 'privileged' });
export const normalizeProfileName = (name) => Object.hasOwn(legacyProfiles, name) ? legacyProfiles[name] : name;

const webConfig = z.strictObject({ type: z.literal('dsh-web'), baseUrl: z.url().optional() });
const cliConfig = z.strictObject({
  type: z.enum(['codex-cli', 'agy-cli', 'dsh-cli']),
  bin: z.string().trim().min(1).optional(),
  args: z.array(z.string()).max(64).optional(),
  model: z.string().trim().min(1).optional(),
  authFile: z.string().trim().min(1).optional(),
  cwd: z.string().trim().min(1).optional(),
  timeoutMs: z.number().int().min(100).max(1800000).optional(),
  cliProfile: backendId.optional(),
  unsafeAllowLocalToolsInGroups: z.boolean().optional(),
}).refine((config) => (!config.authFile || config.type === 'codex-cli') &&
  (!config.cliProfile || config.type === 'dsh-cli') && (!config.model || config.type !== 'dsh-cli'),
'后端配置包含该适配器不支持的字段');

export function readProfileConfig(file) {
  const backends = z.record(backendId, z.union([webConfig, cliConfig])).parse(file.backends === undefined ? {} : file.backends);
  for (const [id, config] of Object.entries(backends)) {
    if (id === 'none' || (id === 'dsh-web') !== (config.type === 'dsh-web')) throw new TypeError(`后端名称保留：${id}`);
  }
  const assertBackend = (id) => {
    if (id != null && id !== 'none' && id !== 'dsh-web' && !Object.hasOwn(backends, id)) throw new TypeError(`未知后端：${id}`);
  };
  const profiles = Object.create(null);
  for (const [name, profile] of Object.entries(z.record(z.string().min(1), profileSchema).parse(file.profiles === undefined ? {} : file.profiles))) {
    const id = normalizeProfileName(name);
    if (Object.hasOwn(profiles, id)) throw new TypeError('Profile 名称重复');
    assertBackend(profile.backend);
    profiles[id] = profile;
  }
  const conversations = Object.create(null);
  for (const [key, value] of Object.entries(z.record(z.string(), conversationSchema).parse(file.conversations === undefined ? {} : file.conversations))) {
    const canonical = canonicalV2Key(key);
    if (!canonical || Object.hasOwn(conversations, canonical)) throw new TypeError('Profile 的会话键无效或重复');
    if (value.profile && !Object.hasOwn(profileDefaults, normalizeProfileName(value.profile)) && !Object.hasOwn(profiles, normalizeProfileName(value.profile))) {
      throw new TypeError(`未知的会话 Profile：${value.profile}`);
    }
    assertBackend(value.backend);
    conversations[canonical] = value;
  }
  const runtimeDefaults = profileSchema.pick({ backend: true, capabilities: true }).parse(file.runtimeDefaults ?? {});
  assertBackend(runtimeDefaults.backend);
  const capabilities = capabilitiesConfigSchema.parse(file.capabilities);
  return { backends, profiles, conversations, runtimeDefaults, capabilities };
}

import { legacyProfiles, normalizeProfileName, profileDefaults } from '../infra/profile-config.js';

const profileToLegacyMode = Object.freeze({
  chat: 'chat',
  'social-script': 'reserved',
  autonomous: 'reserved2',
  privileged: 'closed-agent',
  'script-only': 'chat',
});

export function resolveProfile(cfg, convKey, mode) {
  const base = Object.hasOwn(legacyProfiles, mode) ? legacyProfiles[mode] : 'chat';
  const override = cfg?.conversations?.[convKey];
  const id = normalizeProfileName(override?.profile ?? base);
  const profile = Object.hasOwn(cfg?.profiles ?? {}, id) ? cfg.profiles[id] : undefined;
  const selectedBackend = override?.backend !== undefined ? override.backend
    : profile?.backend !== undefined ? profile.backend
    : id === 'script-only' ? null
    : cfg?.runtimeDefaults?.backend !== undefined ? cfg.runtimeDefaults.backend
    : 'dsh-web';
  const ownerPrivate = Boolean(cfg?.ownerQQ) && convKey === `private:${cfg.ownerQQ}`;
  const trustTier = override?.trustTier ?? profile?.trustTier ?? (id === 'privileged' || mode === 'closed-agent' ? 'privileged' : 'restricted');
  return {
    id,
    backend: selectedBackend === 'none' ? null : selectedBackend,
    trustTier: ownerPrivate ? trustTier : 'restricted',
    options: {
      'wake-presence': { ...profile?.options?.['wake-presence'], ...override?.options?.['wake-presence'] },
    },
    capabilities: {
      ...profileDefaults[base],
      ...(Object.hasOwn(profileDefaults, id) ? profileDefaults[id] : undefined),
      ...cfg?.runtimeDefaults?.capabilities,
      ...profile?.capabilities,
      ...override?.capabilities,
    },
  };
}

export function profileBaseMode(profile, fallbackMode = 'chat') {
  return Object.hasOwn(profileToLegacyMode, profile?.id) ? profileToLegacyMode[profile.id] : fallbackMode;
}

export function capabilityModeAllows(cfg, key, mode, capId, caller) {
  const state = resolveProfile(cfg, key, mode).capabilities[capId];
  return state === 'hybrid' || state === (caller === 'agent' ? 'plugin' : 'script');
}

export function messagingScriptEnabled(cfg, key, mode) {
  const state = resolveProfile(cfg, key, mode).capabilities.messaging;
  return state === 'script' || state === 'hybrid';
}

export function scriptWakeTrigger(profile) {
  const mode = profile.capabilities['wake-presence'];
  return mode === 'script' || mode === 'hybrid' ? profile.options['wake-presence'].scriptTrigger : undefined;
}

export function usesAgentWake(cfg, key, mode) {
  const profile = resolveProfile(cfg, key, mode);
  const state = profile.capabilities['wake-presence'];
  if (profile.id === 'privileged' && state !== 'plugin') return false;
  return (state === 'plugin' || state === 'hybrid') && !scriptWakeTrigger(profile);
}

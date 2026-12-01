import { resolveProfile } from '../runtime/profile-resolver.js';
import { getModeAdapter } from '../modes/registry.js';

export function createModeMemory(b) {
  function buildModeMemory(key) {
    const adapter = getModeAdapter(b.modeForKey(key));
    if (!adapter || resolveProfile(b.cfg, key, adapter.id).capabilities.memory === 'off') return '';
    return b.memoryAPI.buildContext(key, adapter.memoryPolicy);
  }
  return { buildModeMemory };
}

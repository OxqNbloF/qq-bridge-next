import path from 'node:path';
import { z } from 'zod';
import { readProfileConfig } from '../../../infra/profile-config.js';
import { ROUTE_NEXT } from '../../../infra/http/route-next.js';
import { canonicalV2Key } from '../../../policy/access.js';
import { resolveProfile, usesAgentWake } from '../../../runtime/profile-resolver.js';
import { atomicWriteJson, configRevision, readConfigObject } from '../../../store/fs-atomic.js';

const patchSchema = z.strictObject({
  convKey: z.string().optional(),
  backend: z.string().min(1).nullable().optional(),
  capabilities: z.record(z.string(), z.enum(['off', 'script', 'plugin', 'hybrid']).nullable()).optional(),
});

function scope(value) {
  if (value == null) return null;
  const key = canonicalV2Key(value);
  if (!key) throw Object.assign(new Error('会话键无效'), { statusCode: 400 });
  return key;
}

export function createConsoleCapabilityRoutes(b, registry) {
  const ids = [...registry.capabilities()].map(({ capability }) => capability.id);
  const effective = (key) => resolveProfile(b.cfg, key, key ? b.modeForKey(key) : b.currentMode);
  function matrix(key) {
    const config = (key ? b.cfg.conversations?.[key] : b.cfg.runtimeDefaults) ?? {};
    const profile = effective(key);
    return { ok: true, convKey: key, profile: profile.id, backend: profile.backend,
      backendOverride: config.backend === null ? 'none' : config.backend ?? null,
      capabilities: Object.fromEntries(ids.map((id) => [id, profile.capabilities[id] ?? 'off'])),
      overrides: config.capabilities ?? {} };
  }
  return async function consoleCapabilityRoutes(rq) {
    if (rq.req.method === 'GET' && rq.url.pathname === '/api/console/backends') {
      const key = scope(rq.url.searchParams.get('convKey'));
      return rq.sendJson({ ok: true, backends: await b.backendRuntime.inspectBackends(key) });
    }
    if (rq.req.method === 'GET' && rq.url.pathname === '/api/console/capabilities') {
      return rq.sendJson(matrix(scope(rq.url.searchParams.get('convKey'))));
    }
    if (rq.req.method === 'POST' && rq.url.pathname === '/api/console/capabilities') {
      const result = patchSchema.safeParse(await rq.readBody());
      if (!result.success) return rq.sendJson({ ok: false, error: '能力配置格式无效' }, 400);
      const patch = result.data;
      const key = scope(patch.convKey);
      if (Object.keys(patch.capabilities ?? {}).some((id) => !ids.includes(id))) {
        return rq.sendJson({ ok: false, error: '未知能力' }, 400);
      }
      if (patch.backend && !['none', 'dsh-web'].includes(patch.backend) && !Object.hasOwn(b.cfg.backends, patch.backend)) {
        return rq.sendJson({ ok: false, error: '未知后端' }, 400);
      }
      const filename = path.join(b.ROOT, 'config.json');
      const file = readConfigObject(filename);
      const previousRevision = configRevision(file);
      let config;
      if (key) {
        file.conversations ??= {};
        const storedKey = Object.keys(file.conversations).find((id) => canonicalV2Key(id) === key) ?? key;
        config = file.conversations[storedKey] ??= {};
      } else {
        config = file.runtimeDefaults ??= {};
      }
      if (patch.backend === null) delete config.backend;
      else if (patch.backend !== undefined) config.backend = patch.backend;
      for (const [id, mode] of Object.entries(patch.capabilities ?? {})) {
        config.capabilities ??= {};
        if (mode === null) delete config.capabilities[id];
        else config.capabilities[id] = mode;
      }
      const parsed = readProfileConfig(file);
      const active = key ? [key] : new Set([
        ...Object.keys(b.state.sessions), ...Object.keys(b.state.backendSessions ?? {}),
        ...b.socialV2.conversations.keys(), ...b.sessionCreationPolicies.keys(),
      ]);
      const before = new Map(Array.from(active, (id) => [id, effective(id)]));
      atomicWriteJson(filename, file);
      if (key) b.cfg.conversations[key] = parsed.conversations[key];
      else b.cfg.runtimeDefaults = parsed.runtimeDefaults;
      for (const [id, previous] of before) {
        const next = effective(id);
        if (previous.backend !== next.backend ||
            (next.backend && next.backend !== 'dsh-web' && JSON.stringify(previous) !== JSON.stringify(next))) {
          b.retireSession(id);
        } else if (previous.capabilities['wake-presence'] !== next.capabilities['wake-presence'] ||
            previous.capabilities.messaging !== next.capabilities.messaging) {
          b.clearSocialV2Timers?.(id);
          b.cancelSocialTimers?.(id);
          if (usesAgentWake(b.cfg, id, b.modeForKey(id))) {
            b.setupSleepTimerV2?.(id);
            b.scheduleProactiveCheckV2?.(id);
          }
          if (b.isSocialEnabled?.(id)) b.armSocialTimer?.(id);
        }
      }
      return rq.sendJson({ ...matrix(key), revision: configRevision(file), previousRevision });
    }
    return ROUTE_NEXT;
  };
}

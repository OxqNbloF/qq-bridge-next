import { capabilityModeAllows } from './profile-resolver.js';

export function createScriptRunner(bridge, registry, gateway) {
  const bindings = new Map([...registry.capabilities()].filter(({ capability }) => capability.script)
    .map(({ capability, services, external }) => [capability.id, { script: capability.script, services, external }]));
  const timers = [];
  const enabled = (key, id, caller = 'script') => capabilityModeAllows(bridge.cfg, key, bridge.modeForKey(key), id, caller);
  const invoke = (key, capId, action, input) => gateway.invokeLocal(capId, action, input, { type: 'script', convKey: key });
  const context = (key, services) => ({
    key, services, enabled: (id, caller) => enabled(key, id, caller),
    invoke: (capId, action, input) => invoke(key, capId, action, input),
  });

  return {
    enabled, invoke,
    run(id, hook, key, ...args) {
      const binding = bindings.get(id);
      if (binding && enabled(key, id)) return binding.script[hook]?.(context(key, binding.services), ...args);
    },
    async runCommand(key, cmd) {
      for (const [id, binding] of bindings) {
        if (binding.script.onCommand && enabled(key, id)) {
          const handled = await binding.script.onCommand(context(key, binding.services), cmd);
          if (handled) return handled;
        }
      }
      return false;
    },
    async runExtensions(key, envelope) {
      for (const [id, binding] of bindings) {
        if (binding.external && binding.script.onInbound && enabled(key, id)) {
          try { await binding.script.onInbound(context(key, binding.services), envelope); }
          catch (error) { bridge.log(`扩展 ${id} 处理入站消息失败：${error.message}`); }
        }
      }
    },
    start() {
      const setTimer = bridge.setInterval ?? setInterval;
      for (const [id, { script, services }] of bindings) {
        script.start?.({ services, enabled, invoke });
        for (const schedule of script.schedules ?? []) {
          if (typeof schedule?.run !== 'function' || !(Number(schedule.intervalMs) > 0)) continue;
          const timer = setTimer(() => {
            Promise.resolve(schedule.run({ services, enabled, invoke })).catch((error) => {
              bridge.log?.(`[script] 定时任务 ${id}/${schedule.id ?? 'unnamed'} 失败：${error?.message ?? error}`);
            });
          }, Math.round(Number(schedule.intervalMs)));
          timer?.unref?.();
          timers.push(timer);
        }
      }
    },
    stop() {
      const clearTimer = bridge.clearInterval ?? clearInterval;
      while (timers.length) clearTimer(timers.pop());
      for (const { script, services } of bindings.values()) script.stop?.({ services });
    },
  };
}

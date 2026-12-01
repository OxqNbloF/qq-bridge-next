import { createPersistentRpcRunner } from './runners/persistent-rpc.js';

export function createDshWebBackend(bridge, config = { type: 'dsh-web' }) {
  const runner = createPersistentRpcRunner({
    open: (options, signal) => bridge.api.events.mux(options, signal),
    probe: () => bridge.dshReady,
    sleep: (delay) => bridge.sleep(delay),
  });
  return Object.freeze({
    id: 'dsh-web',
    type: 'dsh-web',
    config,
    capabilities: Object.freeze({
      supportsMcp: true, supportsSessionResume: true, supportsImageInput: true,
      canDisableLocalTools: true, transportMode: 'persistent-rpc',
    }),
    checkHealth: async () => ({ ok: bridge.dshReady }),
    async verifyRestrictedSandbox(key) {
      const policy = bridge.modeAdapterForKey(key)?.toolPolicy;
      return { ok: policy?.allowed === 'preset' && Boolean(bridge.modePreset(key, bridge.currentMode, bridge.cfg)) };
    },
    prepareSession: (key) => bridge.ensureSession(key),
    async *sendTurn(sessionId, { content }) {
      const accepted = await bridge.api.sessions.prompt({ sessionId, mode: 'queue', content });
      yield { type: 'turn/accepted', accepted };
    },
    abortTurn: (sessionId) => bridge.api.stopSessionWork(sessionId),
    resetSession: (sessionId) => bridge.api.workspace.archiveSession({ sessionId }),
    frames: runner.frames,
    reconnect: runner.reconnect,
  });
}

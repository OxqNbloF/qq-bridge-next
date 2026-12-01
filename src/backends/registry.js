import { createCliBackend } from './cli.js';
import { createDshWebBackend } from './dsh-web.js';

export function createBackendRegistry(bridge, { createCli = createCliBackend, createWeb = createDshWebBackend } = {}) {
  const configs = bridge.cfg.backends ?? {};
  const entries = new Map([['dsh-web', createWeb(bridge, configs['dsh-web'])]]);
  for (const [id, config] of Object.entries(configs)) {
    if (config.type !== 'dsh-web') entries.set(id, createCli(id, config, { log: bridge.log }));
  }
  return Object.freeze({
    get: (id) => entries.get(id),
    list: () => entries.values(),
  });
}

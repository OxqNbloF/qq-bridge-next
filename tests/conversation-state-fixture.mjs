import fs from 'node:fs';
import path from 'node:path';

export function savedConversationFiles(root) {
  return Object.fromEntries(['windows.json', 'agent-tokens.json', 'capabilities/wake-presence.json'].map((name) => {
    const file = `state/${name}`;
    return [file, fs.readFileSync(path.join(root, file), 'utf8')];
  }));
}

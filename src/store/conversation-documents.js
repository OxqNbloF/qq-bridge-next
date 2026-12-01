import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteJson, readConfigObject } from './fs-atomic.js';
import { migrateDocument, stampSchema } from './schema.js';

export function conversationDocumentPaths(legacyFile) {
  const directory = path.dirname(legacyFile);
  return {
    legacy: legacyFile,
    windows: path.join(directory, 'windows.json'),
    tokens: path.join(directory, 'agent-tokens.json'),
    wake: path.join(directory, 'capabilities', 'wake-presence.json'),
  };
}

export function conversationDocumentStamp(files) {
  return JSON.stringify(Object.values(files).map((file) => {
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    return stat ? [stat.ino, stat.size, stat.mtimeMs] : null;
  }));
}

export function readConversationDocument(file, schema) {
  const { doc: document } = migrateDocument(schema, readConfigObject(file));
  if (schema === 'social-v2' && document.conversations === undefined) document.conversations = {};
  if (!document.conversations || typeof document.conversations !== 'object' || Array.isArray(document.conversations)) {
    throw new Error(`会话状态格式非法：${file}`);
  }
  return document;
}

export function readConversationState(files) {
  if (!fs.existsSync(files.windows)) {
    for (const [name, schema] of [['tokens', 'agent-tokens'], ['wake', 'wake-presence']]) {
      if (fs.existsSync(files[name])) readConversationDocument(files[name], schema);
    }
    return fs.existsSync(files.legacy) ? readConversationDocument(files.legacy, 'social-v2') : null;
  }
  const windows = readConversationDocument(files.windows, 'windows');
  const { conversations: tokens } = fs.existsSync(files.tokens)
    ? readConversationDocument(files.tokens, 'agent-tokens')
    : { conversations: {} };
  const wake = fs.existsSync(files.wake)
    ? readConversationDocument(files.wake, 'wake-presence')
    : { paused: false, conversations: {} };
  return {
    paused: wake.paused,
    conversations: Object.fromEntries(Object.entries(windows.conversations).map(([key, window]) => [key, {
      ...wake.conversations[key],
      ...window,
      agentToken: tokens[key]?.token,
      agentEpoch: tokens[key]?.epoch,
    }])),
  };
}

const lastSavedSerialized = new Map();

export function saveConversationDocuments(files, documents) {
  for (const [name, schema] of [['tokens', 'agent-tokens'], ['wake', 'wake-presence'], ['windows', 'windows']]) {
    const file = files[name];
    const document = stampSchema(schema, documents[name]);
    const serialized = JSON.stringify(document);
    if (fs.existsSync(file) && lastSavedSerialized.get(file) === serialized) continue;
    atomicWriteJson(file, document);
    if (name === 'tokens') {
      if (JSON.stringify(readConfigObject(file)) !== serialized) {
        throw new Error(`会话状态持久化验证失败：${file}`);
      }
    }
    lastSavedSerialized.set(file, serialized);
  }
}

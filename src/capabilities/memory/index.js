import { z } from 'zod';
import { defineCapability } from '../../runtime/define-capability.js';
import { routeAction } from '../../runtime/route-action.js';
import { queryMemory, appendMemory, updateMemory, removeMemory, clearMemory } from './actions.js';

const lightKinds = ['activeTopic', 'pendingThought', 'memberImpression'];
const writableKinds = [...lightKinds, 'term', 'alias'];
const light = z.enum(lightKinds);
const writable = z.enum(writableKinds);
const category = z.enum([...writableKinds, 'event', 'preference', 'commitment', 'summary']);
const details = z.strictObject({
  target: z.string().optional(),
  sourceMessageIds: z.array(z.string().min(1).max(128)).max(50).optional(),
  meaning: z.string().optional(),
  usage: z.string().optional(),
  example: z.string().optional(),
  pendingQuestion: z.string().optional(),
  participants: z.array(z.string()).max(10).optional(),
  motivation: z.string().optional(),
  interactionCount: z.number().optional(),
  expiresAtMs: z.number().optional(),
});

export default defineCapability({
  id: 'memory',
  version: 1,
  requires: [
    'identitySnapshot', 'termsWritable',
    'startMemoryCompressor', 'appendActivity', 'bot', 'cfg', 'formatMemoryV2', 'gateDecide', 'getSocialV2State',
    'identityDisplayName', 'log', 'memoryAPI', 'onebotHttpAction', 'redactKnownTokensOnly',
    'resolveIdentityAlias', 'saveSocialV2State', 'selfUserId', 'socialV2', 'terms', 'turnEngine',
    'v2ToolEnabled',
  ],
  actions: {
    query: routeAction('GET /api/agent/memory', 'qq_memory_query', '检索当前会话的记忆',
      'memory', 'memory', 'memoryRead', z.strictObject({ category: category.optional(), q: z.string().optional() }), queryMemory),
    append: routeAction('POST /api/agent/memory-append', 'qq_memory_append', '记录当前会话的记忆',
      'memory', 'memory', 'derive', z.strictObject({ category: writable, content: z.string().min(1), extra: details.optional() }), appendMemory),
    update: routeAction('POST /api/agent/memory-update', 'qq_memory_update', '编辑当前会话的轻量记忆',
      'memory', 'memory', 'derive', z.strictObject({ category: light, oldContent: z.string().optional(), target: z.string().optional(), newContent: z.string().optional(), newExtra: details.optional() }), updateMemory),
    remove: routeAction('POST /api/agent/memory-remove', 'qq_memory_remove', '删除当前会话的指定记忆',
      'memory', 'memory', 'session', z.strictObject({ category, target: z.string().optional(), content: z.string().optional() }), removeMemory),
    clear: routeAction('POST /api/agent/memory-clear', 'qq_memory_clear', '清空当前会话的指定类记忆',
      'memory', 'memory', 'session', z.strictObject({ category: category.optional() }), clearMemory),
  },
  script: {
    onInbound: ({ services }, envelope) => services.memoryAPI.record(envelope),
    start: ({ services }) => services.startMemoryCompressor(),
  },
  plugin: { buildPromptHint: () => '仅在需要回忆或记录当前会话事实时使用记忆工具。' },
});

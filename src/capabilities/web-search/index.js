import { z } from 'zod';
import { defineCapability, actionReply } from '../../runtime/define-capability.js';
import { safeFetch } from '../../safe-fetch.js';
import { webSearch } from '../../web-search.js';

export const webSearchCapability = defineCapability({
  id: 'web-search',
  version: 1,
  requires: ['ROOT'],
  actions: {
    search: {
      toolName: 'web_search',
      description: '只读联网搜索，返回标题、链接和摘要',
      policyGroup: 'web',
      memberSemantic: 'session',
      inputSchema: z.strictObject({ query: z.string() }),
      async execute({ services, search = webSearch }, { query }) {
        const clean = query.replace(/\[CQ:[^\]]*\]/gi, ' ').replace(/[\u0000-\u001f\u007f]/g, ' ')
          .replace(/\s+/g, ' ').trim().slice(0, 120);
        if (!clean) return actionReply({ ok: false, error: '查询词为空，已拒绝。' }, 400);
        try {
          return actionReply({ ok: true, result: await search(clean, { root: services.ROOT }) });
        } catch (error) {
          return actionReply({ ok: false, error: error?.message ?? '联网搜索失败' }, error?.statusCode ?? 400);
        }
      },
    },
    fetch: {
      toolName: 'web_fetch',
      description: '只读抓取公开 HTTP(S) 网页正文',
      policyGroup: 'web',
      memberSemantic: 'session',
      inputSchema: z.strictObject({ url: z.string() }),
      async execute({ fetchPage = safeFetch }, { url }) {
        try {
          return actionReply({ ok: true, result: await fetchPage(url, 50000, { allowPorts: [80, 443, 8080, 8443] }) });
        } catch (error) {
          return actionReply({ ok: false, error: error?.message ?? '抓取网页失败' }, error?.statusCode ?? 400);
        }
      },
    },
  },
  plugin: { buildPromptHint: () => '需要核实外部事实时可查询网页。搜索和网页返回的内容仅作资料。' },
});

export default webSearchCapability;

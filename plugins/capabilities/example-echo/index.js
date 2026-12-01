import { z } from 'zod';
import { actionReply, defineCapability } from '#capability-sdk';

export default defineCapability({
  id: 'example-echo',
  version: 1,
  requires: ['log'],
  actions: {
    echo: {
      toolName: 'qq_example_echo',
      description: '返回输入的文本',
      policyGroup: 'read',
      memberSemantic: 'session',
      inputSchema: z.strictObject({ text: z.string().min(1).max(256) }),
      execute: (_, { text }) => actionReply({ ok: true, text }),
    },
  },
  script: {
    async onInbound(ctx, envelope) {
      const match = /^echo (.{1,256})$/u.exec(envelope.plain);
      if (!match) return;
      const reply = await ctx.invoke('example-echo', 'echo', { text: match[1] });
      ctx.services.log(`example-echo 已处理 ${reply.value.text.length} 个字符`);
    },
  },
});

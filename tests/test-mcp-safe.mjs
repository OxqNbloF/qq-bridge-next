import assert from 'node:assert/strict';
import { capabilityClient } from './capability-client-fixture.mjs';

const fixture = await capabilityClient();
try {
  const { tools } = await fixture.client.listTools();
  const send = tools.find(tool => tool.name === 'qq_send_message');
  assert.ok(send.inputSchema.properties.replyToMessageId);
  assert.ok(tools.some(tool => tool.name === 'qq_reply'));
  for (const oldName of ['qq_status', 'qq_list_groups', 'qq_get_group_history', 'qq_slang_submit', 'qq_slang_query']) {
    assert.ok(!tools.some(tool => tool.name === oldName));
    assert.equal((await fixture.call(oldName)).isError, true);
  }
  for (const target of [{ groupId: 100003 }, { key: 'group:789' }, { target: 'private:123' }]) {
    const denied = await fixture.call('qq_send_message', { messages: '测试', ...target });
    assert.equal(denied.isError, true);
  }
  for (const replyToMessageId of ['abc', 0, -123456789]) {
    const reply = await fixture.call('qq_reply', { replyToMessageId, message: '测试' });
    assert.equal(reply.isError, true);
  }
  assert.equal(fixture.h.calls.sent.length, 0);
  console.log('PASS 会话 MCP 工具清单、跨会话拒绝和引用校验');
} finally {
  await fixture.close();
}

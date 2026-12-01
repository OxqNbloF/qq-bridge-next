const text = (type, value) => typeof value === 'string' && value ? [{ type, text: value }] : [];
const failure = (code) => [{ type: 'turn/error', code, message: '后端回合失败' }];
const usage = (value, model) => value && [
  value.input_tokens, value.output_tokens, value.cached_input_tokens, value.cache_read_tokens,
].some(Number.isFinite) ? [{
  type: 'usage', inputTokens: value.input_tokens ?? 0, outputTokens: value.output_tokens ?? 0,
  cachedTokens: value.cached_input_tokens ?? value.cache_read_tokens ?? 0,
  cacheWriteTokens: value.cache_write_input_tokens ?? 0, reasoningTokens: value.reasoning_output_tokens ?? value.thinking_tokens ?? 0, model,
}] : [];

export function decodeCodex(event) {
  switch (event.type) {
    case 'thread.started': return [{ type: 'turn/start', backendThreadId: event.thread_id }];
    case 'item.started':
      return event.item?.type === 'mcp_tool_call'
        ? [{ type: 'tool/call', callId: event.item.id, name: event.item.tool }] : [];
    case 'item.completed':
      if (event.item?.type === 'agent_message') return text('text/final', event.item.text);
      if (event.item?.type === 'mcp_tool_call') {
        return [{ type: 'tool/result', callId: event.item.id,
          ok: event.item.status === 'completed' && !event.item.error && event.item.result?.isError !== true }];
      }
      return [];
    case 'turn.completed': return [...usage(event.usage), { type: 'turn/end', outcome: 'completed' }];
    case 'turn.failed':
    case 'error': return failure('codex-turn-failed');
    default: return [];
  }
}

export function decodeAgy(event) {
  if (event.event === 'init') return [{ type: 'turn/start', backendThreadId: event.conversation_id }];
  if (event.event === 'step_update') {
    const step = event.step_update ?? {};
    if (step.step_type === 'agent_response') return text('text/delta', step.text_delta);
    if (step.tool_info && step.state !== 'DONE') {
      return [{ type: 'tool/call', callId: String(step.step_index), name: step.tool_info.name }];
    }
    if (step.tool_info && step.state === 'DONE') {
      return [{ type: 'tool/call', callId: String(step.step_index), name: step.tool_info.name }, { type: 'tool/result', callId: String(step.step_index), ok: !step.error && !step.tool_info.error }];
    }
  }
  if (event.event === 'result') {
    const result = event.result ?? {};
    return result.status === 'SUCCESS'
      ? [...text('text/final', result.response), ...usage(result.usage, result.model), { type: 'turn/end', outcome: 'completed' }]
      : failure('agy-turn-failed');
  }
  return [];
}

export function decodeDsh(event) {
  switch (event.type) {
    case 'session': return [{ type: 'turn/start', backendThreadId: event.sessionId }];
    case 'text': return text('text/delta', event.text);
    case 'tool_call': return [{ type: 'tool/call', callId: event.callId, name: event.tool }];
    case 'tool_result': return [{ type: 'tool/result', callId: event.callId, ok: !event.error && event.status === 'completed' }];
    case 'status': {
      const value = event.phase === 'step_end' ? event.usage : null;
      return value ? [{
        type: 'usage', inputTokens: value.inputTokens ?? 0, outputTokens: value.outputTokens ?? 0,
        cachedTokens: value.cacheReadTokens ?? 0, cacheWriteTokens: value.cacheWriteTokens ?? 0,
        reasoningTokens: value.reasoningTokens ?? 0, model: value.model, step: event.step, inputExcludesCache: true,
      }] : [];
    }
    case 'final':
      if (event.reason?.kind === 'aborted') return [{ type: 'turn/end', outcome: 'aborted' }];
      return event.reason?.kind === 'completed'
        ? [...text('text/final', event.text ?? event.answer), ...usage(event.usage, event.model), { type: 'turn/end', outcome: 'completed' }]
        : failure('dsh-turn-failed');
    case 'error': return failure('dsh-run-failed');
    default: return [];
  }
}

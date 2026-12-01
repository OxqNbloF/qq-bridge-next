import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';

const maxLineBytes = 2 * 1024 * 1024;
const maxStderrBytes = 4096;

async function* readLines(stream) {
  const decoder = new StringDecoder('utf8');
  let rest = '';
  for await (const chunk of stream) {
    const lines = (rest + decoder.write(chunk)).split('\n');
    rest = lines.pop();
    for (const line of lines) {
      if (Buffer.byteLength(line) > maxLineBytes) throw new Error('backend-output-limit');
      yield line.trimEnd();
    }
    if (Buffer.byteLength(rest) > maxLineBytes) throw new Error('backend-output-limit');
  }
  rest += decoder.end();
  if (rest) yield rest.trimEnd();
}

export function createTurnSpawnRunner({ launch = spawn, killGraceMs = 500 } = {}) {
  return async function* run({ bin, args, cwd, env, input, signal, timeoutMs, decode, output = 'jsonl', ignoreNoise = true }) {
    if (signal?.aborted) {
      yield { type: 'turn/end', outcome: 'aborted' };
      return;
    }
    const isolatedGroup = process.platform !== 'win32';
    const child = launch(bin, args, { cwd, env, detached: isolatedGroup, stdio: ['pipe', 'pipe', 'pipe'] });
    let exited = false;
    const exit = new Promise((resolve) => {
      child.once('error', (error) => { exited = true; resolve({ error }); });
      child.once('close', (code, exitSignal) => { exited = true; resolve({ code, exitSignal }); });
    });
    let stderrTail = '';
    const stderrDecoder = new StringDecoder('utf8');
    child.stderr.on('data', (chunk) => {
      stderrTail += stderrDecoder.write(chunk);
      if (Buffer.byteLength(stderrTail) > maxStderrBytes) {
        stderrTail = stderrTail.slice(-maxStderrBytes);
      }
    });
    child.stderr.on('end', () => {
      stderrTail += stderrDecoder.end();
      if (Buffer.byteLength(stderrTail) > maxStderrBytes) {
        stderrTail = stderrTail.slice(-maxStderrBytes);
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    let stopped;
    let forceTimer;
    function terminate(sig) {
      if (!child.pid) return;
      try {
        if (isolatedGroup) process.kill(-child.pid, sig);
        else child.kill(sig);
      } catch (error) {
        if (error.code !== 'ESRCH') child.kill(sig);
      }
    }
    function stop(reason) {
      if (stopped) return;
      stopped = reason;
      if (exited) return;
      terminate('SIGTERM');
      forceTimer = setTimeout(() => { if (!exited) terminate('SIGKILL'); }, killGraceMs);
    }
    const abort = () => stop('aborted');
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const timer = setTimeout(() => stop('backend-timeout'), timeoutMs);
    let terminal;
    const withStderr = (event) => stderrTail.trim() ? { ...event, stderrTail: stderrTail.trim() } : event;
    try {
      for await (const line of readLines(child.stdout)) {
        if (!line) continue;
        let events;
        if (output === 'text') {
          events = [{ type: 'text/delta', text: line + '\n' }];
        } else {
          let parsed;
          try {
            parsed = JSON.parse(line);
          } catch (error) {
            if (ignoreNoise) continue;
            throw error;
          }
          events = decode(parsed);
        }
        for (const event of events) {
          if (event.type === 'turn/end' || event.type === 'turn/error') {
            if (terminal) throw new Error('backend-multiple-terminal-events');
            terminal = event;
          } else if (!terminal) yield event;
        }
      }
      const result = await exit;
      if (stopped === 'aborted' || (!stopped && terminal?.outcome === 'aborted')) yield { type: 'turn/end', outcome: 'aborted' };
      else if (stopped || result.error || result.code !== 0) {
        yield withStderr({ type: 'turn/error', code: stopped ?? result.error?.code ?? 'backend-exit', message: '后端进程未正常完成' });
      } else if (terminal || output === 'text') {
        const finalEvent = terminal ?? { type: 'turn/end', outcome: 'completed' };
        yield finalEvent.type === 'turn/error' ? withStderr(finalEvent) : finalEvent;
      } else {
        yield withStderr({ type: 'turn/error', code: 'backend-incomplete-stream', message: '后端事件流缺少结束事件' });
      }
    } catch {
      stop('backend-invalid-stream');
      await exit;
      yield stopped === 'aborted' ? { type: 'turn/end', outcome: 'aborted' }
        : withStderr({ type: 'turn/error', code: stopped, message: '后端事件流无效或超出限制' });
    } finally {
      clearTimeout(timer);
      clearTimeout(forceTimer);
      signal?.removeEventListener('abort', abort);
      if (!exited) {
        terminate('SIGTERM');
        await Promise.race([exit, new Promise((resolve) => setTimeout(resolve, killGraceMs))]);
        if (!exited) terminate('SIGKILL');
      }
      await exit;
    }
  };
}

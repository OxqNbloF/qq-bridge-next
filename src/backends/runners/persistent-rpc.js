export function createPersistentRpcRunner({
  open, sleep, probe, heartbeatMs = 15000, initialDelayMs = 3000, maxDelayMs = 30000,
}) {
  let delay = initialDelayMs;
  let emptyAttempts = 0;

  async function* frames(options) {
    const controller = new AbortController();
    let unhealthy = 0;
    let probing = false;
    const timer = probe && setInterval(async () => {
      if (probing || controller.signal.aborted) return;
      probing = true;
      try { unhealthy = await probe() ? 0 : unhealthy + 1; }
      catch { unhealthy += 1; }
      finally { probing = false; }
      if (unhealthy >= 2) controller.abort();
    }, heartbeatMs);
    timer?.unref();
    try {
      yield* open(options, controller.signal);
    } finally {
      clearInterval(timer);
      controller.abort();
    }
  }

  return {
    frames,
    async reconnect(frames, onRepeatedEmpty) {
      if (frames) {
        delay = initialDelayMs;
        emptyAttempts = 0;
      } else {
        delay = Math.min(maxDelayMs, delay * 2);
        emptyAttempts += 1;
        if (emptyAttempts === 3) onRepeatedEmpty?.();
      }
      await sleep(delay);
    },
  };
}

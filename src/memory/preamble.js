export function createContextPreamble() {
  function withContextPreamble(promptText) {
    const now = new Date();
    const timeLine = `【当前时间】${now.toLocaleString('zh-CN', { hour12: false })}（${Intl.DateTimeFormat().resolvedOptions().timeZone}）`;
    return timeLine + '\n\n' + promptText;
  }
  return { withContextPreamble };
}

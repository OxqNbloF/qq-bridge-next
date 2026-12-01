export function createPromptComposer(registry, gateway) {
  return (convKey) => {
    const tools = gateway.toolsFor(convKey);
    return [...registry.capabilities()].flatMap(({ capability, services }) => {
      const names = tools.filter((tool) => tool.capId === capability.id).map((tool) => tool.name);
      if (!names.length) return [];
      const hint = capability.plugin?.buildPromptHint?.({ services, convKey, tools: names });
      return [hint ? `${names.join('、')}：${hint}` : names.join('、')];
    }).join('\n');
  };
}

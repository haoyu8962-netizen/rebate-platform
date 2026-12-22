export function unsetOff(pattern: string): { readonly defaultValue?: false } {
  switch (pattern) {
    case 'agent.enabled':
    case 'agent.tools.<name>.enabled':
    case 'agent.page_guide.enabled':
      return { defaultValue: false };
    default:
      return {};
  }
}

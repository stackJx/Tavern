import { act, createElement } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach } from 'vitest';
import { TooltipProvider } from '../components/ui/Tooltip';

export function useDom() {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(() => root.unmount());
    host.remove();
  });
  return {
    render: (node: ReactNode) => act(() => root.render(createElement(TooltipProvider, { children: node }))),
    button(name: string) {
      const target = Array.from(document.querySelectorAll('button'))
        .find((element) => (element.getAttribute('aria-label') ?? element.textContent?.trim()) === name);
      if (!target) throw new Error('Missing button: ' + name);
      return target;
    },
  };
}

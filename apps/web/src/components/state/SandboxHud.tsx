import { useEffect, useMemo, useRef, useState } from 'react';
import { useUI } from '../../stores/ui.store';
import themeCss from '../../styles/theme.css?raw';
import bootstrap from './sandbox-document.js?raw';

type Snapshot = { state: Record<string, unknown>; delta: Record<string, unknown>; characterName: string; userName: string };
const policy = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; worker-src blob:; connect-src 'none'; base-uri 'none'; form-action 'none'";

function buildDocument(html: string) {
  const source = JSON.stringify(html).replaceAll('<', '\\u003c');
  return '<!doctype html><html lang="zh-CN"><head><meta http-equiv="Content-Security-Policy" content="' + policy
    + '"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<style>' + themeCss + `
      * { box-sizing: border-box; }
      html, body { margin: 0; max-width: 100%; overflow-x: hidden; }
      body { background: var(--bg-surface); color: var(--text-primary); font: 14px/1.5 system-ui, sans-serif; overflow-wrap: anywhere; }
      #card { display: flow-root; padding: 12px; }
      img { max-width: 100%; height: auto; }
      button, summary { min-width: 40px !important; min-height: 40px !important; touch-action: manipulation; cursor: pointer; }
      button { background: var(--bg-elevated); border: 1px solid var(--border-default); border-radius: 8px; color: inherit; padding: 6px 12px; }
      :focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    </style></head><body><main id="card"></main><script type="application/json" id="card-source">` + source + '</script><script>'
    + bootstrap + '</script></body></html>';
}

export function SandboxHud({ html, state, delta, characterName, userName, onAction }: Snapshot & {
  html: string; onAction?: (promptText: string) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const theme = useUI((state) => state.theme);
  const [height, setHeight] = useState(120);
  const srcDoc = useMemo(() => buildDocument(html), [html]);
  const payload = useMemo(() => ({ type: 'tavern:state', state, delta, theme, characterName, userName }),
    [state, delta, theme, characterName, userName]);
  const publish = () => frame.current?.contentWindow?.postMessage(payload, '*');
  useEffect(publish, [payload]);
  useEffect(() => {
    function receive(event: MessageEvent) {
      if (event.source !== frame.current?.contentWindow || event.origin !== 'null') return;
      const data = event.data;
      if (data?.type === 'tavern:resize' && typeof data.height === 'number' && Number.isFinite(data.height)) {
        setHeight(Math.max(80, Math.min(420, Math.round(data.height))));
      }
      if (data?.type === 'tavern:action' && typeof data.promptText === 'string' && data.promptText.trim().length && data.promptText.length <= 2000) {
        onAction?.(data.promptText);
      }
    }
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [onAction]);

  return <iframe ref={frame} srcDoc={srcDoc} title="角色状态卡" sandbox="allow-scripts" referrerPolicy="no-referrer"
    className="state-sandbox" style={{ height }} onLoad={publish} />;
}

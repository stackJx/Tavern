(() => {
  'use strict';
  const root = document.getElementById('card');
  const template = document.createElement('template');
  template.innerHTML = JSON.parse(document.getElementById('card-source').textContent);
  const tags = new Set('article aside b blockquote br button caption code dd details div dl dt em figcaption figure footer h1 h2 h3 h4 h5 header hr i img label li main mark meter ol p pre progress s section small span strong sub summary sup table tbody td th thead tr ul'.split(' '));
  const attrs = new Set('id class style title lang dir role alt width height colspan rowspan open value min max low high optimum disabled'.split(' '));
  const uniqueId = 'tavern:' + crypto.getRandomValues(new Uint32Array(1))[0] + ':';
  const scripts = [];
  const bound = [];
  const named = new Map();
  let actionUntil = 0;

  function append(node, parentNode) {
    if (node.nodeType === Node.TEXT_NODE) {
      parentNode.append(document.createTextNode(node.textContent));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE || node.namespaceURI !== 'http://www.w3.org/1999/xhtml') return;
    const tag = node.localName;
    if (tag === 'script') {
      if (!node.hasAttribute('src') && ['', 'text/javascript', 'application/javascript'].includes(node.getAttribute('type') ?? '')) {
        scripts.push(node.textContent);
      }
      return;
    }
    if (tag === 'style') {
      const style = document.createElement('style');
      style.textContent = node.textContent;
      parentNode.append(style);
      return;
    }
    if (!tags.has(tag)) return;
    const element = document.createElement(tag);
    for (const { name, value } of node.attributes) {
      if (attrs.has(name) || name.startsWith('aria-')) element.setAttribute(name, value);
    }
    if (tag === 'img') {
      const src = node.getAttribute('src');
      if (src && /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,/i.test(src)) element.src = src;
    }
    if (tag === 'button') element.type = 'button';
    const id = node.getAttribute('id');
    if (id && !named.has(id)) named.set(id, element);
    const field = node.getAttribute('data-tavern-field');
    if (field) bound.push([element, field]);
    const action = node.getAttribute('data-tavern-action');
    if (action || (tag === 'button' && id)) {
      element.addEventListener('click', (event) => {
        if (!event.isTrusted) return;
        if (action) parent.postMessage({ type: 'tavern:action', promptText: action }, '*');
        if (id && worker) {
          actionUntil = action ? 0 : performance.now() + 1200;
          worker.postMessage({ type: uniqueId + 'click', id });
        }
      });
    }
    for (const child of node.childNodes) append(child, element);
    parentNode.append(element);
  }

  for (const child of template.content.childNodes) append(child, root);

  let worker;
  if (scripts.length) {
    // Card JavaScript has no Window or DOM. This excludes frame navigation and
    // document-only networking APIs while the inherited CSP governs the worker.
    const prelude = '(' + function (prefix, ids) {
      const nativePost = self.postMessage.bind(self);
      const callbacks = new Map();
      const surfaces = new Map(ids.map((id) => [id, {
        set textContent(value) { nativePost({ type: prefix + 'text', id, value: String(value) }); },
        addEventListener(type, callback) {
          if (type === 'click' && typeof callback === 'function') callbacks.set(id, [...(callbacks.get(id) ?? []), callback]);
        },
      }]));
      Object.defineProperties(self, {
        window: { value: self },
        parent: { value: { postMessage: (payload) => nativePost(payload) } },
        document: { value: { getElementById: (id) => surfaces.get(id) ?? null } },
      });
      self.addEventListener('message', (event) => {
        if (event.data?.type !== prefix + 'click') return;
        event.stopImmediatePropagation();
        for (const callback of callbacks.get(event.data.id) ?? []) callback();
      });
    }.toString() + ')(' + JSON.stringify(uniqueId) + ',' + JSON.stringify([...named.keys()]) + ');\n';
    const url = URL.createObjectURL(new Blob([prelude, ...scripts.map((script) => '\n;' + script + '\n')], { type: 'text/javascript' }));
    try { worker = new Worker(url); }
    catch { /* Declarative bindings still render when a browser blocks blob workers. */ }
    finally { URL.revokeObjectURL(url); }
    if (worker) worker.onmessage = ({ data }) => {
      if (data?.type === uniqueId + 'text' && typeof data.value === 'string') {
        const element = named.get(data.id);
        if (element) element.textContent = data.value.slice(0, 2000);
      }
      if (data?.type === 'tavern:resize' && typeof data.height === 'number') {
        parent.postMessage({ type: data.type, height: data.height }, '*');
      }
      // Only trusted DOM clicks may enqueue a card action.
      if (data?.type === 'tavern:action' && typeof data.promptText === 'string' && performance.now() < actionUntil) {
        actionUntil = 0;
        parent.postMessage({ type: data.type, promptText: data.promptText }, '*');
      }
    };
  }

  window.addEventListener('message', ({ source, data }) => {
    if (source !== parent || data?.type !== 'tavern:state') return;
    document.documentElement.dataset.theme = data.theme === 'light' ? 'light' : 'dark';
    for (const [element, key] of bound) {
      const value = Object.hasOwn(data.state, key) ? data.state[key] : undefined;
      if (value === undefined) continue;
      if (element instanceof HTMLProgressElement || element instanceof HTMLMeterElement) {
        if (typeof value === 'number') element.value = value;
      } else element.textContent = Array.isArray(value) ? value.join('、') : String(value);
    }
    worker?.postMessage(data);
  });
  new ResizeObserver(() => parent.postMessage({ type: 'tavern:resize', height: Math.ceil(root.getBoundingClientRect().height) }, '*'))
    .observe(root);
})();

import { Copy } from 'lucide-react';
import { memo, useRef } from 'react';
import type { ComponentProps } from 'react';
import ReactMarkdown from 'react-markdown';
import type { Components } from 'react-markdown';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import { copyText, useAction } from '../../lib/actions';
import { Button, Tooltip } from '../ui';

function CodeBlock({ children, ...props }: ComponentProps<'pre'>) {
  const ref = useRef<HTMLPreElement>(null);
  const { run } = useAction();
  return <div className="code-frame">
    <pre {...props} ref={ref}>{children}</pre>
    <Tooltip label="复制代码"><Button size="icon" variant="ghost" aria-label="复制代码" onClick={() => void run(() => copyText(ref.current?.textContent ?? ''), '已复制代码')}><Copy /></Button></Tooltip>
  </div>;
}

const remarkPlugins = [remarkGfm];
const rehypePlugins = [rehypeSanitize];
const components: Components = {
  pre: ({ node: _node, ...props }) => <CodeBlock {...props} />,
  table: ({ node: _node, ...props }) => <div className="table-scroll"><table {...props} /></div>,
  a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer" />,
  img: ({ node: _node, ...props }) => <img {...props} loading="lazy" referrerPolicy="no-referrer" />,
};

function Markdown({ children }: { children: string }) {
  return <div className="rp-prose">
    <ReactMarkdown skipHtml remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components}>{children}</ReactMarkdown>
  </div>;
}

export default memo(Markdown);

import { useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Icon } from './Icon';

function nodeToText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(nodeToText).join('');
  if (node && typeof node === 'object' && 'props' in node) {
    return nodeToText((node as { props: { children?: ReactNode } }).props.children);
  }
  return '';
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const code = nodeToText(children);
  const className =
    (children as { props?: { className?: string } })?.props?.className || '';
  const isHtml =
    /language-(html|htm)/i.test(className) ||
    /^\s*<(?:!doctype|html|body|div|section|main|article|canvas|svg|style)\b/i.test(code);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore
    }
  };
  return (
    <div className="code-block">
      {isHtml && (
        <button className="code-copy code-preview" title="预览页面" onClick={() => setPreview(code)}>
          <Icon name="eye" size={14} />
        </button>
      )}
      <button className="code-copy" onClick={copy}>
        <Icon name={copied ? 'check' : 'copy'} size={14} />
      </button>
      <pre>{children}</pre>
      {preview !== null &&
        createPortal(
          <div className="modal-backdrop" onClick={() => setPreview(null)}>
            <div className="artifact-modal" onClick={(e) => e.stopPropagation()}>
              <header className="artifact-head">
                <span>HTML 实时预览（沙箱渲染，不携带登录态）</span>
                <div className="artifact-head-actions">
                  <a
                    className="btn ghost small"
                    href={URL.createObjectURL(new Blob([preview], { type: 'text/html' }))}
                    target="_blank"
                    rel="noreferrer"
                  >
                    新窗口打开
                  </a>
                  <button className="icon-btn tiny" onClick={() => setPreview(null)}>
                    <Icon name="close" size={14} />
                  </button>
                </div>
              </header>
              <iframe
                className="artifact-frame"
                srcDoc={preview}
                sandbox="allow-scripts allow-modals"
                title="HTML 预览"
              />
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

export default function Markdown({ content }: { content: string }) {
  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
          a: ({ children, ...props }) => (
            <a {...props} target="_blank" rel="noreferrer noopener">
              {children}
            </a>
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

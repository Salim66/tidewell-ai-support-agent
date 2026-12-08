import {
  isSafeLinkHref,
  parseMarkdown,
  type BlockNode,
  type InlineNode,
} from '@/lib/markdown'

/**
 * Renders the parsed Markdown subset as React elements only — there is no
 * dangerouslySetInnerHTML anywhere in this file, so parsed text can never
 * become executable markup, however it's crafted. The one place real
 * unsafe input could still act (an <a href>) is restricted to http(s)/
 * mailto links; anything else renders as plain text instead of a link.
 */
export function Markdown({ text }: { text: string }) {
  return <>{parseMarkdown(text).map((block, i) => renderBlock(block, i))}</>
}

function renderBlock(block: BlockNode, key: number) {
  switch (block.type) {
    case 'heading': {
      const sizes: Record<number, string> = {
        1: 'text-base font-semibold',
        2: 'text-base font-semibold',
        3: 'text-sm font-semibold',
      }
      const cls = sizes[block.level] ?? 'text-sm font-semibold'
      return (
        <p key={key} className={`${cls} mt-2 first:mt-0`}>
          {block.children.map((n, i) => renderInline(n, i))}
        </p>
      )
    }
    case 'list':
      return (
        <ul key={key} className="list-disc pl-5">
          {block.items.map((item, i) => (
            <li key={i}>{item.map((n, j) => renderInline(n, j))}</li>
          ))}
        </ul>
      )
    case 'code':
      return (
        <pre
          key={key}
          className="overflow-x-auto rounded bg-slate-800 p-2 text-xs text-slate-100"
        >
          <code>{block.content}</code>
        </pre>
      )
    case 'paragraph':
      return (
        <p key={key} className="mt-2 first:mt-0">
          {block.children.map((n, i) => renderInline(n, i))}
        </p>
      )
  }
}

function renderInline(node: InlineNode, key: number) {
  switch (node.type) {
    case 'text':
      return node.value ? <span key={key}>{node.value}</span> : null
    case 'bold':
      return (
        <strong key={key}>
          {node.children.map((n, i) => renderInline(n, i))}
        </strong>
      )
    case 'code':
      return (
        <code key={key} className="rounded bg-slate-200 px-1 text-[0.85em]">
          {node.value}
        </code>
      )
    case 'link':
      return isSafeLinkHref(node.href) ? (
        <a
          key={key}
          href={node.href}
          target="_blank"
          rel="noopener noreferrer"
          className="underline"
        >
          {node.children.map((n, i) => renderInline(n, i))}
        </a>
      ) : (
        <span key={key}>{node.children.map((n, i) => renderInline(n, i))}</span>
      )
  }
}

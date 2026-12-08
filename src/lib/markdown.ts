/**
 * A small, dependency-free Markdown subset: headings, bold, lists, links,
 * inline code and fenced code blocks. Pure parser — produces plain data,
 * no HTML string and no DOM, so there is no dangerouslySetInnerHTML path
 * anywhere in this feature and therefore no way for parsed text to turn
 * into executable markup. `src/components/Markdown.tsx` renders this to
 * React elements; this file only decides structure.
 */

export type InlineNode =
  | { type: 'text'; value: string }
  | { type: 'bold'; children: InlineNode[] }
  | { type: 'code'; value: string }
  | { type: 'link'; href: string; children: InlineNode[] }

export type BlockNode =
  | { type: 'heading'; level: number; children: InlineNode[] }
  | { type: 'paragraph'; children: InlineNode[] }
  | { type: 'list'; items: InlineNode[][] }
  | { type: 'code'; content: string }

export function parseInline(text: string): InlineNode[] {
  const nodes: InlineNode[] = []
  let i = 0
  while (i < text.length) {
    const rest = text.slice(i)

    const bold = /^\*\*(.+?)\*\*/.exec(rest)
    if (bold) {
      nodes.push({ type: 'bold', children: parseInline(bold[1]!) })
      i += bold[0].length
      continue
    }

    const code = /^`([^`]+?)`/.exec(rest)
    if (code) {
      nodes.push({ type: 'code', value: code[1]! })
      i += code[0].length
      continue
    }

    const link = /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(rest)
    if (link) {
      nodes.push({
        type: 'link',
        href: link[2]!,
        children: parseInline(link[1]!),
      })
      i += link[0].length
      continue
    }

    // Consume plain text up to the next character that could start a
    // marker above. Searching from index 1 guarantees at least one
    // character is consumed every iteration, so this always terminates.
    const nextSpecial = rest.slice(1).search(/[*`[]/)
    const take = nextSpecial === -1 ? rest.length : nextSpecial + 1
    const plain = rest.slice(0, take)
    const last = nodes[nodes.length - 1]
    if (last?.type === 'text') last.value += plain
    else nodes.push({ type: 'text', value: plain })
    i += take
  }
  return nodes
}

const HEADING_RE = /^(#{1,6})\s+(.*)$/
const LIST_ITEM_RE = /^[-*]\s+(.*)$/
const FENCE_RE = /^```/

export function parseMarkdown(text: string): BlockNode[] {
  const lines = text.split('\n')
  const blocks: BlockNode[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]!

    if (line.trim() === '') {
      i++
      continue
    }

    if (FENCE_RE.test(line)) {
      const codeLines: string[] = []
      i++
      while (i < lines.length && !FENCE_RE.test(lines[i]!)) {
        codeLines.push(lines[i]!)
        i++
      }
      i++ // skip the closing fence, if present
      blocks.push({ type: 'code', content: codeLines.join('\n') })
      continue
    }

    const heading = HEADING_RE.exec(line)
    if (heading) {
      blocks.push({
        type: 'heading',
        level: heading[1]!.length,
        children: parseInline(heading[2]!),
      })
      i++
      continue
    }

    if (LIST_ITEM_RE.test(line)) {
      const items: InlineNode[][] = []
      while (i < lines.length && LIST_ITEM_RE.test(lines[i]!)) {
        items.push(parseInline(LIST_ITEM_RE.exec(lines[i]!)![1]!))
        i++
      }
      blocks.push({ type: 'list', items })
      continue
    }

    const paraLines: string[] = []
    while (
      i < lines.length &&
      lines[i]!.trim() !== '' &&
      !FENCE_RE.test(lines[i]!) &&
      !HEADING_RE.test(lines[i]!) &&
      !LIST_ITEM_RE.test(lines[i]!)
    ) {
      paraLines.push(lines[i]!)
      i++
    }
    blocks.push({ type: 'paragraph', children: parseInline(paraLines.join(' ')) })
  }

  return blocks
}

/** http/https/mailto only — never let a parsed link carry a javascript: URL. */
export function isSafeLinkHref(href: string): boolean {
  return /^(https?:|mailto:)/i.test(href)
}

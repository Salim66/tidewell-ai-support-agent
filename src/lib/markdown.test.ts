import { describe, expect, it } from 'vitest'
import { isSafeLinkHref, parseInline, parseMarkdown } from './markdown'

describe('parseInline', () => {
  it('parses plain text as a single text node', () => {
    expect(parseInline('hello world')).toEqual([
      { type: 'text', value: 'hello world' },
    ])
  })

  it('parses bold text', () => {
    expect(parseInline('a **bold** word')).toEqual([
      { type: 'text', value: 'a ' },
      { type: 'bold', children: [{ type: 'text', value: 'bold' }] },
      { type: 'text', value: ' word' },
    ])
  })

  it('parses inline code', () => {
    expect(parseInline('run `npm test` now')).toEqual([
      { type: 'text', value: 'run ' },
      { type: 'code', value: 'npm test' },
      { type: 'text', value: ' now' },
    ])
  })

  it('parses a link', () => {
    expect(parseInline('see [our site](https://example.test)')).toEqual([
      { type: 'text', value: 'see ' },
      {
        type: 'link',
        href: 'https://example.test',
        children: [{ type: 'text', value: 'our site' }],
      },
    ])
  })

  it('does not treat a lone asterisk or backtick as a marker', () => {
    expect(parseInline('5 * 3 = 15, and a ` by itself')).toEqual([
      { type: 'text', value: '5 * 3 = 15, and a ` by itself' },
    ])
  })

  it('never produces raw HTML — angle brackets stay literal text', () => {
    const nodes = parseInline('<script>alert(1)</script>')
    expect(nodes).toEqual([
      { type: 'text', value: '<script>alert(1)</script>' },
    ])
  })
})

describe('parseMarkdown', () => {
  it('parses a heading', () => {
    expect(parseMarkdown('### Service Areas')).toEqual([
      {
        type: 'heading',
        level: 3,
        children: [{ type: 'text', value: 'Service Areas' }],
      },
    ])
  })

  it('parses a bullet list', () => {
    expect(parseMarkdown('- Eastgate\n- Pinecrest')).toEqual([
      {
        type: 'list',
        items: [
          [{ type: 'text', value: 'Eastgate' }],
          [{ type: 'text', value: 'Pinecrest' }],
        ],
      },
    ])
  })

  it('parses a fenced code block literally, with no inline parsing inside it', () => {
    expect(parseMarkdown('```\n**not bold**\n```')).toEqual([
      { type: 'code', content: '**not bold**' },
    ])
  })

  it('parses the real shape the agent produces', () => {
    const text =
      '### Pricing\n- **Diagnostic visit:** $79\n- **Travel fee:** $0'
    const blocks = parseMarkdown(text)
    expect(blocks[0]).toEqual({
      type: 'heading',
      level: 3,
      children: [{ type: 'text', value: 'Pricing' }],
    })
    expect(blocks[1]!.type).toBe('list')
  })

  it('groups consecutive plain lines into one paragraph', () => {
    expect(parseMarkdown('line one\nline two')).toEqual([
      {
        type: 'paragraph',
        children: [{ type: 'text', value: 'line one line two' }],
      },
    ])
  })
})

describe('isSafeLinkHref', () => {
  it('allows http, https and mailto', () => {
    expect(isSafeLinkHref('https://example.test')).toBe(true)
    expect(isSafeLinkHref('http://example.test')).toBe(true)
    expect(isSafeLinkHref('mailto:a@example.test')).toBe(true)
  })

  it('rejects a javascript: URL and anything else unrecognised', () => {
    expect(isSafeLinkHref('javascript:alert(1)')).toBe(false)
    expect(isSafeLinkHref('data:text/html,<script>1</script>')).toBe(false)
    expect(isSafeLinkHref('ftp://example.test')).toBe(false)
  })
})

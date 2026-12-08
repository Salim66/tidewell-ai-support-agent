import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import ignore from 'ignore'
import { describe, expect, it } from 'vitest'
import { parseOrdersCsv } from '../../scripts/lib/orders-csv'
import { buildPiiIndex, findPii } from '../../scripts/lib/pii'

/**
 * Guards against customer data reaching anything that would be published.
 * "Publishable" = every file .gitignore does not exclude.
 */
const root = join(__dirname, '..', '..')
const gitignore = ignore()
  .add(readFileSync(join(root, '.gitignore'), 'utf8'))
  .add(['.git/', 'package-lock.json'])

function publishableFiles(dir = root): string[] {
  const out: string[] = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    // Git stores links, it does not follow them (e.g. a linked node_modules).
    if (e.isSymbolicLink()) continue
    const abs = join(dir, e.name)
    const rel = relative(root, abs).split(sep).join('/')
    if (gitignore.ignores(e.isDirectory() ? `${rel}/` : rel)) continue
    if (e.isDirectory()) out.push(...publishableFiles(abs))
    else out.push(rel)
  }
  return out
}

const SOURCE = join(root, 'data', 'source', 'orders.csv')
const ROSTER = join(
  root,
  'data',
  'source',
  'docs',
  'internal',
  'technician-roster.md',
)
const KNOWLEDGE = join(root, 'data', 'knowledge', 'knowledge.md')

describe('privacy of publishable files', () => {
  it('client source data and generated data are git-ignored', () => {
    for (const p of [
      'data/source/orders.csv',
      'data/source/docs/x.md',
      'data/clean/orders.clean.json',
      '.env',
      '.env.local',
    ]) {
      expect(gitignore.ignores(p), p).toBe(true)
    }
    expect(gitignore.ignores('data/knowledge/knowledge.md')).toBe(false)
  })

  it('knowledge.md has no contact details except the business ones', () => {
    const text = readFileSync(KNOWLEDGE, 'utf8')
    const phones = text.match(/\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/g) ?? []
    expect(new Set(phones)).toEqual(new Set(['(555) 010-0100']))
    const emails = text.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g) ?? []
    expect(new Set(emails)).toEqual(new Set(['support@tidewell.example']))
  })

  // ---- Runs everywhere, including CI and fresh clones (no client data).
  const synthetic = buildPiiIndex(
    [
      {
        customer_name: 'Quinby Fernsworth',
        phone: '(202) 555-0177',
        email: 'quinby.fernsworth@example.test',
        address: '77 Imaginary Crescent, Eastgate',
      },
    ],
    ['(202) 555-0166'],
  )

  it('CI: the detector scans every publishable file (synthetic index)', () => {
    const files = publishableFiles()
    expect(files).toContain('data/knowledge/knowledge.md')
    expect(files).toContain('src/lib/domain/orders-clean.ts')
    expect(files.some((f) => f.startsWith('data/source/'))).toBe(false)
    expect(files.some((f) => f.startsWith('data/clean/'))).toBe(false)
    // This file defines the synthetic fixture, so it is the one exception.
    for (const f of files.filter((x) => x !== 'src/test/privacy.test.ts')) {
      expect(
        findPii(readFileSync(join(root, f), 'utf8'), synthetic),
        f,
      ).toEqual([])
    }
  })

  it('CI: the detector catches a synthetic leak in publishable text', () => {
    const knowledge = readFileSync(KNOWLEDGE, 'utf8')
    const leaked = `${knowledge}\nCall Quinby Fernsworth on 202.555.0177 at 77 Imaginary Crescent.`
    expect(new Set(findPii(leaked, synthetic))).toEqual(
      new Set(['customer name', 'phone number', 'customer street address']),
    )
    expect(findPii('tech line +1 202 555 0166', synthetic)).toEqual([
      'phone number',
    ])
  })

  // ---- Local only: needs the git-ignored client data in data/source/.
  it.skipIf(!existsSync(SOURCE))(
    'LOCAL: no real customer or technician personal data in any publishable file',
    () => {
      const rows = parseOrdersCsv(readFileSync(SOURCE, 'utf8')).rows
      const techPhones = (
        readFileSync(ROSTER, 'utf8').match(/\(\d{3}\) \d{3}-\d{4}/g) ?? []
      ).filter((p) => p !== '(555) 010-0100')
      expect(techPhones.length).toBeGreaterThan(0)
      const index = buildPiiIndex(rows, techPhones)

      const leaks: string[] = []
      for (const f of publishableFiles()) {
        const hits = findPii(readFileSync(join(root, f), 'utf8'), index)
        if (hits.length) leaks.push(`${f}: ${[...new Set(hits)].join(', ')}`)
      }
      expect(leaks).toEqual([])
    },
  )
})

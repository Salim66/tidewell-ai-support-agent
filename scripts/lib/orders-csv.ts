import { parse } from 'csv-parse/sync'
import type { RawOrderRow } from '@/types/order'

export interface ParsedCsv {
  header: string[]
  rows: RawOrderRow[]
  /** File line number where each row starts (header is line 1). */
  lines: number[]
}

/**
 * Parses the order export. Values are kept exactly as written (no trimming,
 * no type conversion); cleaning happens in src/lib/domain/orders-clean.ts.
 * Quoted fields such as "Sep 14, 2026" and "178,00" stay intact.
 */
export function parseOrdersCsv(text: string): ParsedCsv {
  const records = parse(text, {
    bom: true,
    columns: (h: string[]) => h.map((c) => c.trim()),
    skip_empty_lines: true,
    relax_column_count: false,
    info: true,
  }) as { record: RawOrderRow; info: { lines: number } }[]

  const firstLine = text.replace(/^﻿/, '').split(/\r?\n/, 1)[0] ?? ''
  const header = firstLine.split(',').map((c) => c.trim())
  return {
    header,
    rows: records.map((r) => r.record),
    lines: records.map((r) => r.info.lines),
  }
}

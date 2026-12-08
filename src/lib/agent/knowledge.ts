import 'server-only'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Curated, customer-safe business knowledge (data/knowledge/knowledge.md).
 * Loaded once per server process and embedded in the system prompt — it's
 * about 4k tokens, so no retrieval step is needed (see ARCHITECTURE.md §3).
 */
let cached: string | null = null

export function loadKnowledge(): string {
  if (cached === null) {
    const path = join(process.cwd(), 'data', 'knowledge', 'knowledge.md')
    cached = readFileSync(path, 'utf8')
  }
  return cached
}

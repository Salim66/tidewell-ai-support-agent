import { existsSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Loads server environment variables for the eval run (vitest does not do
 * this automatically the way Next.js does). Tries .env.local first, then
 * .env, matching the rest of the project's convention. Never logs values.
 */
const root = join(__dirname, '..')
for (const name of ['.env.local', '.env']) {
  const path = join(root, name)
  if (existsSync(path)) {
    process.loadEnvFile(path)
    break
  }
}

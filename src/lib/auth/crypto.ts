import { createHash } from 'node:crypto'

/** sha256 of UTF-8 text, hex. Same as tidewell.token_hash() in the database. */
export function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

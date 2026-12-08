import { describe, expect, it } from 'vitest'
import { sha256 } from './crypto'

describe('sha256', () => {
  it('hashes deterministically to 64 hex characters', () => {
    expect(sha256('abc')).toBe(sha256('abc'))
    expect(sha256('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
  })
})

import type { IsoDate } from '@/lib/domain/clock'
import type { Zone } from '@/lib/domain/service-area'

export type OrderStatus =
  'scheduled' | 'in_progress' | 'awaiting_parts' | 'completed' | 'cancelled'

export type VisitWindow = 'morning' | 'afternoon' | 'evening'

/** One row of the order export, exactly as read (all strings). */
export type RawOrderRow = Record<string, string>

/** Cleaned order. Contains no internal notes. */
export interface Order {
  orderId: string
  customerName: string
  phone: string | null
  phoneLast4: string | null
  email: string | null
  address: string
  neighbourhood: string | null
  zone: Zone | null
  appliance: string
  issue: string
  status: OrderStatus
  technician: string | null
  scheduledDate: IsoDate | null
  timeWindow: VisitWindow | null
  totalAmount: number | null
  paid: boolean | null
  updatedAt: IsoDate
}

export interface CleanOrder extends Order {
  /** The source row(s), minus the notes column, for traceability. */
  raw: {
    line: number
    row: RawOrderRow
    /** Conflicting rows that lost to this one, kept in full. */
    superseded?: { line: number; row: RawOrderRow }[]
    /** Lines of identical copies of this row that were dropped. */
    duplicateLines?: number[]
  }
  /** Problems a human should know about: "code: detail". */
  dataIssues: string[]
}

/** Internal note, kept apart from the order and never shown to the agent. */
export interface InternalNote {
  orderId: string
  note: string
  flags: string[]
}

import 'server-only'
import { businessNow, type BusinessNow } from '@/lib/domain/clock'
import { getBusinessEnv } from '@/lib/env'

/** "Now" for Tidewell, in the business timezone. Never the server's zone. */
export function getBusinessNow(instant: Date = new Date()): BusinessNow {
  const { BUSINESS_TIMEZONE, TIDEWELL_TODAY } = getBusinessEnv()
  return businessNow(instant, BUSINESS_TIMEZONE, TIDEWELL_TODAY)
}

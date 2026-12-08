'use server'

import { redirect } from 'next/navigation'
import { revalidatePath } from 'next/cache'
import { attemptStaffLogin, destroyStaffSession } from '@/lib/auth/session'
import { resolveHandoffAsStaff } from '@/lib/staff/handoffs'
import { confirmBookingAsStaff, cancelBookingAsStaff } from '@/lib/staff/bookings'
import { logger } from '@/lib/logger'

export type LoginState = { error?: string } | undefined

const MESSAGES = {
  throttled: 'Too many attempts. Please wait 15 minutes and try again.',
  invalid: 'That password is not right.',
  unavailable: 'Sign-in is unavailable right now. Please try again shortly.',
} as const

export async function loginAction(
  _prev: LoginState,
  formData: FormData,
): Promise<LoginState> {
  const password = formData.get('password')
  if (
    typeof password !== 'string' ||
    password.length === 0 ||
    password.length > 200
  ) {
    return { error: 'Enter the staff password.' }
  }

  let result
  try {
    result = await attemptStaffLogin(password)
  } catch (err) {
    logger.error('staff_login.error', err)
    return { error: MESSAGES.unavailable }
  }

  if (!result.ok) return { error: MESSAGES[result.reason] }
  redirect('/staff')
}

export async function logoutAction(): Promise<void> {
  await destroyStaffSession()
  redirect('/staff/login')
}

export type ActionState = { error?: string; success?: boolean } | undefined

const RESOLVE_MESSAGES = {
  session_invalid: 'Your session has expired. Please sign in again.',
  not_open: 'That handoff is already resolved.',
} as const

export async function resolveHandoffAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const handoffId = formData.get('handoffId')
  if (typeof handoffId !== 'string') return { error: 'Invalid request.' }

  let result
  try {
    result = await resolveHandoffAsStaff(handoffId)
  } catch (err) {
    logger.error('staff.resolve_handoff_failed', err)
    return { error: 'Could not resolve this handoff right now.' }
  }
  if (!result.ok) return { error: RESOLVE_MESSAGES[result.reason] }
  revalidatePath('/staff')
  return { success: true }
}

const BOOKING_MESSAGES = {
  session_invalid: 'Your session has expired. Please sign in again.',
  not_requested: 'That booking is no longer awaiting confirmation.',
  not_active: 'That booking is already cancelled.',
} as const

export async function confirmBookingAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const bookingId = formData.get('bookingId')
  if (typeof bookingId !== 'string') return { error: 'Invalid request.' }

  let result
  try {
    result = await confirmBookingAsStaff(bookingId)
  } catch (err) {
    logger.error('staff.confirm_booking_failed', err)
    return { error: 'Could not confirm this booking right now.' }
  }
  if (!result.ok) return { error: BOOKING_MESSAGES[result.reason] }
  revalidatePath('/staff')
  return { success: true }
}

export async function cancelBookingAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const bookingId = formData.get('bookingId')
  const reason = formData.get('reason')
  if (typeof bookingId !== 'string') return { error: 'Invalid request.' }

  let result
  try {
    result = await cancelBookingAsStaff(
      bookingId,
      typeof reason === 'string' ? reason : 'Cancelled by the office.',
    )
  } catch (err) {
    logger.error('staff.cancel_booking_failed', err)
    return { error: 'Could not cancel this booking right now.' }
  }
  if (!result.ok) return { error: BOOKING_MESSAGES[result.reason] }
  revalidatePath('/staff')
  return { success: true }
}

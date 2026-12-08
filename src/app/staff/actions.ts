'use server'

import { redirect } from 'next/navigation'
import { attemptStaffLogin, destroyStaffSession } from '@/lib/auth/session'
import { getAuthEnv } from '@/lib/env'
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
    result = await attemptStaffLogin(password, getAuthEnv().STAFF_PASSWORD)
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

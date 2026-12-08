import 'server-only'
import { z } from 'zod'

/**
 * Server-only environment access. Each subsystem asks only for the variables
 * it needs, so the app can build and the chat can run without, for example,
 * the OpenAI key being present in a test that only touches the database.
 *
 * Nothing here may ever be prefixed with NEXT_PUBLIC_.
 */

const dbSchema = z.object({
  SUPABASE_URL: z.url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(20),
})

const authSchema = z.object({
  STAFF_PASSWORD: z
    .string()
    .min(12, 'STAFF_PASSWORD must be at least 12 characters'),
})

const aiSchema = z.object({
  OPENAI_API_KEY: z.string().min(20),
  OPENAI_MODEL: z.string().min(1),
})

const businessSchema = z.object({
  // Required, no default: the client documents do not name a timezone, so
  // it must be an explicit deployment setting until the client confirms it.
  BUSINESS_TIMEZONE: z
    .string()
    .min(1)
    .refine(isValidTimeZone, 'BUSINESS_TIMEZONE is not a valid IANA zone'),
  TIDEWELL_TODAY: z.iso
    .date()
    .optional()
    .or(z.literal('').transform(() => undefined)),
})

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

function parse<T extends z.ZodType>(schema: T, name: string): z.infer<T> {
  const result = schema.safeParse(process.env)
  if (!result.success) {
    const fields = result.error.issues.map((i) => i.path.join('.')).join(', ')
    // Names only — never echo values, they may be secrets.
    throw new Error(
      `Missing or invalid ${name} environment variables: ${fields}`,
    )
  }
  return result.data
}

export const getDbEnv = () => parse(dbSchema, 'database')
export const getAuthEnv = () => parse(authSchema, 'staff auth')
export const getAiEnv = () => parse(aiSchema, 'OpenAI')
export const getBusinessEnv = () => parse(businessSchema, 'business clock')

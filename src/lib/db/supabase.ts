import 'server-only'
import { createClient } from '@supabase/supabase-js'
import { getDbEnv } from '@/lib/env'

/**
 * Server-only Supabase client using the service-role key.
 *
 * - `server-only` makes the build fail if a client component imports this.
 * - All Tidewell tables live in the `tidewell` schema, which only
 *   service_role can use; RLS is on with no policies as a second layer.
 * - No session persistence: this is a backend client, not a user login.
 */
function makeClient() {
  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = getDbEnv()
  return createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    db: { schema: 'tidewell' },
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { 'x-application-name': 'tidewell-support' } },
  })
}

let client: ReturnType<typeof makeClient> | undefined

export function getSupabase() {
  client ??= makeClient()
  return client
}

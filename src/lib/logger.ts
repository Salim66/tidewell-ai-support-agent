/**
 * Tiny structured logger. Logs are JSON lines so Vercel's log view can filter
 * them. Callers pass ids and categories, never customer messages, order notes,
 * phone numbers or technician details.
 */
type Level = 'info' | 'warn' | 'error'
type Fields = Record<string, string | number | boolean | null | undefined>

function write(level: Level, event: string, fields: Fields = {}) {
  const line = JSON.stringify({
    level,
    event,
    time: new Date().toISOString(),
    ...fields,
  })
  if (level === 'error') console.error(line)
  else if (level === 'warn') console.warn(line)
  else console.info(line)
}

export const logger = {
  info: (event: string, fields?: Fields) => write('info', event, fields),
  warn: (event: string, fields?: Fields) => write('warn', event, fields),
  error: (event: string, err: unknown, fields?: Fields) =>
    write('error', event, {
      ...fields,
      error: err instanceof Error ? err.message : String(err),
    }),
}

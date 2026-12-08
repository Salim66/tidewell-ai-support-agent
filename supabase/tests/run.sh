#!/usr/bin/env bash
# SUPERSEDED. This older runner reused whatever database the environment
# pointed at, created server-wide roles without cleaning up, and had only a
# hostname check. It has been replaced by run-real-postgres.sh, which
# creates and drops its own disposable database and roles. Kept as a stub
# so old instructions fail safely instead of running.
echo "This runner is superseded. Use supabase/tests/run-real-postgres.sh (see README.md)." >&2
exit 2

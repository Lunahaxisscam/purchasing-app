import { readFile } from 'node:fs/promises'
import { parseEnv } from 'node:util'
import { checkInvariants } from '../lib/v2/invariants.js'
import { createDatabasePool } from '../lib/v2/postgres.js'

async function main() {
  const env = parseEnv(await readFile(new URL('../.env.local', import.meta.url), 'utf8'))
  if (!env.DATABASE_URL) {
    console.error('DATABASE_URL belum diatur di .env.local.')
    return 1
  }
  const pool = createDatabasePool(env.DATABASE_URL, process.env.SUPABASE_DB_CA_FILE || env.SUPABASE_DB_CA_FILE)
  let client, discard
  try {
    client = await pool.connect()
    await client.query('BEGIN READ ONLY')
    await client.query('SET LOCAL ROLE service_role')
    const report = await checkInvariants(client)
    console.log(`Invarian V2 — ${report.checked_at}`)
    for (const { name, ok, violation_count, sample } of report.checks) {
      console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${violation_count} pelanggaran`)
      for (const row of sample) console.log(`  ${JSON.stringify(row)}`)
    }
    return report.ok ? 0 : 1
  } finally {
    if (client) await client.query('ROLLBACK').catch(error => { discard = error })
    client?.release(discard)
    await pool.end()
  }
}

try {
  process.exitCode = await main()
} catch (error) {
  // Do not print an error message that could contain the connection string.
  console.error(`Pemeriksaan invarian tidak dapat dijalankan (${error.code ?? 'ERROR'}).`)
  process.exitCode = 1
}

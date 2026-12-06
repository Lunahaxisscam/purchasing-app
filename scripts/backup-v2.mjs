import { spawnSync } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'
import pg from 'pg'

const ref = 'dcmmuxhseprwbslnqkzq'
const root = fileURLToPath(new URL('../../v2-backups/', import.meta.url))
const backupName = /^\d{4}-\d{2}-\d{2}_\d{6}$/
const quote = name => `"${name.replaceAll('"', '""')}"`
const csv = value => value === null ? '' : `"${value.replaceAll('"', '""')}"`

async function configuration() {
  const env = parseEnv(await readFile(new URL('../.env.local', import.meta.url), 'utf8'))
  if (env.SUPABASE_PROJECT_REF !== ref) throw new Error('Referensi proyek V2 tidak cocok.')
  const url = new URL(env.DATABASE_URL)
  const user = decodeURIComponent(url.username), password = decodeURIComponent(url.password)
  const direct = url.hostname === `db.${ref}.supabase.co` && user === 'postgres'
  const pooler = /^aws-\d+-[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname) && user === `postgres.${ref}`
  if ((!direct && !pooler) || !['postgres:', 'postgresql:'].includes(url.protocol) ||
      url.pathname !== '/postgres' || (url.port && url.port !== '5432') || !password) {
    throw new Error('Koneksi bukan sesi Supabase Purchasing V2.')
  }
  return { host: url.hostname, port: 5432, database: 'postgres', user, password }
}

function rootCertificate() {
  return process.env.SUPABASE_DB_CA_FILE || process.env.NODE_EXTRA_CA_CERTS
}

async function dumpArchive(client, config, version, dir) {
  const probe = spawnSync('pg_dump', ['--version'], { encoding: 'utf8', timeout: 5000 })
  if (probe.error?.code === 'ENOENT') return { status: 'not_installed' }
  const major = Number(probe.stdout?.match(/PostgreSQL\) (\d+)/)?.[1])
  if (probe.status !== 0 || !major) throw new Error('Versi pg_dump tidak dapat diperiksa.')
  if (major !== Math.floor(version / 10000)) return { status: 'version_mismatch', client_major: major }
  const { rows: [{ snapshot }] } = await client.query('SELECT pg_export_snapshot() AS snapshot')
  const file = 'database.dump'
  const output = join(dir, file)
  await writeFile(output, '', { flag: 'wx', mode: 0o600 })
  const dump = spawnSync('pg_dump', ['--format=custom', '--no-password', '--snapshot', snapshot, '--file', output], {
    stdio: 'ignore', timeout: 20 * 60_000,
    env: { PATH: process.env.PATH, PGHOST: config.host, PGPORT: String(config.port), PGDATABASE: config.database,
      PGUSER: config.user, PGPASSWORD: config.password, PGCONNECT_TIMEOUT: '10', PGSSLMODE: 'verify-full',
      PGSSLROOTCERT: rootCertificate() || 'system' },
  })
  if (dump.status !== 0 || !(await stat(output)).size) throw new Error('pg_dump gagal atau arsip kosong.')
  const restore = spawnSync('pg_restore', ['--list', output], { stdio: 'ignore', timeout: 60_000 })
  if (restore.status !== 0) throw new Error('Daftar isi arsip pg_dump tidak dapat diverifikasi.')
  return { status: 'complete', file, client_major: major }
}

async function exportCsv(client, dir, table) {
  const { name, columns, oid } = table
  const relation = `public.${quote(name)}`
  const expressions = columns.map(column => `${quote(column)}::text`).join(', ')
  // ONLY keeps inheritance/partitions from duplicating rows across CSV files.
  await client.query(`DECLARE backup_rows NO SCROLL CURSOR FOR SELECT ARRAY[${expressions}]::text[] AS cells FROM ONLY ${relation}`)
  const file = /^[a-z_][a-z0-9_]*$/.test(name) ? `${name}.csv` : `@${oid}.csv`
  let rowCount = 0
  async function* rows() {
    yield `${columns.map(csv).join(',')}\n`
    for (;;) {
      const { rows: batch } = await client.query('FETCH FORWARD 500 FROM backup_rows')
      if (!batch.length) break
      for (const { cells } of batch) yield `${cells.map(csv).join(',')}\n`
      rowCount += batch.length
    }
  }
  await pipeline(rows(), createWriteStream(join(dir, file), { flags: 'wx', mode: 0o600 }))
  await client.query('CLOSE backup_rows')
  const { rows: [{ count }] } = await client.query(`SELECT count(*)::text AS count FROM ONLY ${relation}`)
  if (String(rowCount) !== count) throw new Error('Jumlah baris CSV berbeda dari snapshot.')
  return { table: name, file, rows: rowCount, bytes: (await stat(join(dir, file))).size }
}

async function backup() {
  let stage = 'konfigurasi atau referensi proyek'
  let dir, client
  try {
    const config = await configuration()
    stage = 'direktori privat'
    await mkdir(root, { mode: 0o700, recursive: true })
    const info = await lstat(root.replace(/\/$/, ''))
    if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077)) throw new Error('Direktori tidak privat.')
    dir = await mkdtemp(join(root, '.partial-'))
    stage = 'koneksi atau snapshot database V2'
    const ca = rootCertificate() ? await readFile(rootCertificate()) : undefined
    client = new pg.Client({ ...config, ssl: { ca, rejectUnauthorized: true }, connectionTimeoutMillis: 10_000 })
    client.on('error', () => {}) // Fail through the pending/next query without printing driver details.
    await client.connect()
    stage = 'snapshot database V2'
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    await client.query("SET LOCAL search_path = pg_catalog; SET LOCAL row_security = off; SET LOCAL statement_timeout = '120s'; SET LOCAL DateStyle = 'ISO'; SET LOCAL IntervalStyle = 'postgres'; SET LOCAL TimeZone = 'UTC'")
    const { rows: [{ server_version_num }] } = await client.query('SHOW server_version_num')
    const { rows: tables } = await client.query(`SELECT c.oid, c.relname AS name,
      COALESCE(array_agg(a.attname::text ORDER BY a.attnum) FILTER (WHERE a.attnum IS NOT NULL), '{}') AS columns
      FROM pg_class c LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      GROUP BY c.oid ORDER BY c.relname`)
    if (!tables.length) throw new Error('Tidak ada tabel public untuk diverifikasi.')
    const createdAt = new Date().toISOString()
    const version = Number(server_version_num)
    stage = 'pg_dump atau verifikasi arsip'
    const dump = await dumpArchive(client, config, version, dir)
    stage = 'ekspor atau verifikasi CSV'
    const exports = []
    for (const table of tables) exports.push(await exportCsv(client, dir, table))
    await client.query('COMMIT')
    stage = 'publikasi manifest dan backup'
    await writeFile(join(dir, 'MANIFEST.json'), JSON.stringify({ project_ref: ref, created_at: createdAt,
      server_version_num: version, pg_dump: dump, tables: exports }, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    const name = createdAt.slice(0, 19).replace('T', '_').replaceAll(':', '')
    const destination = join(root, name)
    await rename(dir, destination)
    dir = undefined
    console.log(`Backup terverifikasi: ${destination} (${exports.length} tabel; pg_dump: ${dump.status})`)
    stage = 'retensi backup'
    const entries = await readdir(root, { withFileTypes: true })
    const completed = entries.filter(entry => entry.isDirectory() && backupName.test(entry.name))
      .map(entry => entry.name).sort().reverse()
    for (const old of completed.slice(7)) await rm(join(root, old), { force: true, recursive: true })
  } catch (error) {
    const code = typeof error?.code === 'string' && /^[A-Z0-9_]{2,45}$/.test(error.code) ? ` (${error.code})` : ''
    console.error(`Backup V2 gagal pada tahap: ${stage}${code}.`)
    process.exitCode = 1
  } finally {
    if (client) await client.end().catch(() => {})
    if (dir) await rm(dir, { force: true, recursive: true }).catch(() => {})
  }
}

await backup()

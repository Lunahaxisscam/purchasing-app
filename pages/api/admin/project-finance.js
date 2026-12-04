import { AuthError, createSessionClient, verifyAdmin } from '../../../modules/sales-invoice/auth.js'
import { LedgerError, appendProjectLedger, parseLedgerMutation, projectFinancePool, readProjectLedger, validLedgerId, validProjectFinanceUuid } from '../../../lib/projectFinanceLedger.mjs'

export const config = { api: { bodyParser: { sizeLimit: '4kb' } } }

async function verifyProject(actor, id, env) {
  const url = env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL
  const key = env.NEXT_PUBLIC_SUPABASE_ANON_KEY || env.SUPABASE_SERVICE_ROLE_KEY
  const client = createSessionClient(url, key, actor.sessionToken)
  const { data, error } = await client.from('projects').select('id').eq('id', id).maybeSingle()
  if (error) throw new LedgerError(503, 'Master proyek tidak dapat diverifikasi.')
  if (!data) throw new LedgerError(404, 'Proyek tidak ditemukan.')
}

export function createProjectFinanceHandler({ env = process.env, authenticate = verifyAdmin,
  checkProject = verifyProject, connect = projectFinancePool } = {}) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    const fail = (status, error) => res.status(status).json({ error })
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST')
      return fail(405, 'Metode tidak diizinkan.')
    }
    try {
      const actor = await authenticate(req, env)
      if (actor.via !== 'jwt' || actor.role !== 'admin' || !validProjectFinanceUuid(actor.user?.id)) {
        return fail(403, 'Masuk dengan akun administrator.')
      }
      const input = req.method === 'POST' ? parseLedgerMutation(req.body) : req.query
      const projectId = input.projectId
      if (!validProjectFinanceUuid(projectId) || (req.method === 'GET' && input.before !== undefined && !validLedgerId(input.before))) {
        return fail(422, 'Proyek atau halaman riwayat tidak valid.')
      }
      await checkProject(actor, projectId, env)
      const db = connect(env)
      if (req.method === 'GET') return res.status(200).json(await readProjectLedger(db, projectId, input.before))
      const result = await appendProjectLedger(db, input, actor.user.id)
      return res.status(result.replay ? 200 : 201).json(result)
    } catch (error) {
      if (error instanceof LedgerError) return fail(error.status, error.message)
      if (error instanceof AuthError) {
        return fail(error.status, error.status === 401 ? 'Sesi tidak valid. Silakan masuk ulang.' :
          error.status === 403 ? 'Halaman ini khusus administrator.' : 'Otorisasi admin tidak tersedia.')
      }
      console.error('project_finance_ledger', error.code || error.name)
      return fail(503, 'Database Project Finance tidak tersedia. Coba lagi.')
    }
  }
}

export default createProjectFinanceHandler()

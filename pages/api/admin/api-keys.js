import { verifyAdmin, AuthError } from '../../../modules/sales-invoice/auth.js'
import { serverClient } from '../../../lib/bakpau/apiHandler.js'
import { normalizeAccess, permissionCatalog } from '../../../lib/bakpau/apiPermissions.js'
import { generateManagedKey, isManagedId, MANAGED_KEYS_TABLE } from '../../../lib/bakpau/managedApiKeys.js'
import { API_ENV_KEYS, createEnabled, editEnabled, vendorsEnabled } from '../../../lib/bakpau/apiAuth.js'

const COLUMNS = 'key_id,label,access,created_at,updated_at,revoked_at'
const METHODS = ['GET', 'POST', 'PATCH']
export const config = { api: { bodyParser: { sizeLimit: '8kb' } } }

export function createApiKeysHandler({ env = process.env, authenticate = verifyAdmin, connect = serverClient } = {}) {
  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    const fail = (status, error) => res.status(status).json({ error })
    if (!METHODS.includes(req.method)) {
      res.setHeader('Allow', METHODS.join(', '))
      return fail(405, 'Metode tidak diizinkan.')
    }

    try {
      const actor = await authenticate(req, env)
      if (actor.via !== 'jwt' || actor.role !== 'admin') return fail(403, 'Masuk dengan akun administrator.')
      const db = connect(env)
      if (!db) return fail(503, 'Penyimpanan token API belum tersedia.')
      const table = () => db.from(MANAGED_KEYS_TABLE)
      const storageError = () => fail(503, 'Penyimpanan token API tidak tersedia. Periksa konfigurasi dan migrasi.')

      if (req.method === 'GET') {
        const { data, error } = await table().select(COLUMNS).order('created_at', { ascending: false }).order('key_id')
        if (error) return storageError()
        return res.status(200).json({ keys: data, catalog: permissionCatalog(), writes: {
          app: env[API_ENV_KEYS.APP_WRITES_ENABLED] === 'true',
          purchaseCreate: createEnabled(env), purchaseEdit: editEnabled(env),
          vendorCreate: vendorsEnabled(env), kasbon: env[API_ENV_KEYS.KASBON_ENABLED] === 'true'
        } })
      }

      const body = req.body
      if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(422, 'Kirim data token yang valid.')
      if (req.method === 'POST') {
        const label = typeof body.label === 'string' ? body.label.trim() : ''
        const grants = normalizeAccess(body.access)
        if (!label || [...label].length > 80 || !grants || Object.keys(body).some(k => k !== 'label' && k !== 'access')) {
          return fail(422, 'Isi nama token dan pilih setidaknya satu izin yang tersedia.')
        }
        const { keyId, secretHash, token } = generateManagedKey()
        const { data, error } = await table().insert({ key_id: keyId, label, secret_hash: secretHash,
          access: body.access, grants, created_by: actor.user.id, updated_by: actor.user.id }).select(COLUMNS).single()
        if (error || !data) return storageError()
        return res.status(201).json({ key: data, token })
      }

      if (!isManagedId(body.keyId) || !['permissions', 'revoke'].includes(body.action)) return fail(422, 'Pilih token dan tindakan yang valid.')
      const patch = { updated_at: new Date().toISOString(), updated_by: actor.user.id }
      if (body.action === 'permissions') {
        const grants = normalizeAccess(body.access)
        if (!grants || Object.keys(body).some(k => !['keyId', 'action', 'access'].includes(k))) {
          return fail(422, 'Pilih setidaknya satu izin yang tersedia. Untuk mematikan akses, cabut token.')
        }
        Object.assign(patch, { access: body.access, grants })
      } else {
        if (Object.keys(body).some(k => k !== 'keyId' && k !== 'action')) return fail(422, 'Data pencabutan tidak valid.')
        patch.revoked_at = patch.updated_at
      }
      const { data, error } = await table().update(patch).eq('key_id', body.keyId).is('revoked_at', null).select(COLUMNS).maybeSingle()
      if (error) return storageError()
      if (!data) return fail(409, 'Token tidak ditemukan atau sudah dicabut. Muat ulang daftar token.')
      return res.status(200).json({ key: data })
    } catch (error) {
      if (error instanceof AuthError) return fail(error.status, error.status === 403 ? 'Halaman ini khusus administrator.' :
        error.status === 401 ? 'Sesi tidak valid. Silakan masuk ulang.' : 'Otorisasi admin tidak tersedia.')
      return fail(503, 'Pengaturan API tidak tersedia.')
    }
  }
}

export default createApiKeysHandler()

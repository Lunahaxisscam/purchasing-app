import { withApi } from '../../../lib/v2/index.js'
import { getModuleRoute, moduleStatus } from '../../../lib/v2/routes/registry.js'
import catalog from '../../../public/api-v2-catalog.json'

const getOnly = { methods: ['GET'] }
const catalogData = { ...catalog, moduleStatus }
const me = withApi(getOnly, ({ actor }) => actor)
const readCatalog = withApi(getOnly, () => catalogData)

function sendJson(res, status, body) {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  return res.status(status).json(body)
}

function fail(res, status, code, message) {
  return sendJson(res, status, { ok: false, data: null, error: { code, message } })
}

function health(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return fail(res, 405, 'METHOD_NOT_ALLOWED', 'Metode tidak diizinkan.')
  }
  return sendJson(res, 200, { ok: true, service: 'purchasing-v2' })
}

const coreRoutes = new Map([['health', health], ['me', me], ['catalog', readCatalog]])

export default function handler(req, res) {
  const route = req.query?.route
  if (!Array.isArray(route) || !route.length) {
    return fail(res, 404, 'NOT_FOUND', 'Route API tidak ditemukan.')
  }

  const [module, ...segments] = route
  const core = segments.length === 0 && coreRoutes.get(module)
  if (core) return core(req, res)

  const dispatch = getModuleRoute(module)
  if (dispatch === undefined) return fail(res, 404, 'NOT_FOUND', 'Route API tidak ditemukan.')
  if (dispatch === null) return fail(res, 501, 'NOT_IMPLEMENTED', 'Modul API belum tersedia.')
  return dispatch(req, res, segments)
}

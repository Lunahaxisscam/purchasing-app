import { createRequire } from 'node:module'
import { apiResponseBody, startApiRequest, withApi } from '../../../lib/v2/index.js'
import { getModuleRoute, moduleStatus } from '../../../lib/v2/routes/registry.js'

export const config = { api: { bodyParser: false } }

const getOnly = { methods: ['GET'] }
const require = createRequire(import.meta.url)
const catalog = require('../../../public/api-v2-catalog.json')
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
  return sendJson(res, 200, { ok: true, data: { service: 'purchasing-v2' }, error: null })
}

const coreRoutes = new Map([['health', health], ['me', me], ['catalog', readCatalog]])

function dispatchRoute(req, res) {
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

export default async function handler(req, res) {
  const requestId = startApiRequest(req, res)
  const json = res.json
  // Also cover public health and dispatcher/module errors that bypass withApi.
  res.json = function (body) {
    return json.call(this, body.request_id === requestId ? body : apiResponseBody(requestId, this.statusCode, body))
  }
  try {
    return await dispatchRoute(req, res)
  } catch (error) {
    if (res.headersSent) throw error
    return fail(res, 500, 'INTERNAL_ERROR', 'Terjadi kesalahan internal.')
  }
}

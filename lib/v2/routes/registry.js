import projects from './projects.js'
import customers from './customers.js'
import vendors from './vendors.js'
import materials from './materials.js'
import purchaseRequests from './purchaseRequests.js'
import purchases from './purchases.js'
import handovers from './handovers.js'
import finance from './finance.js'
import pettyCash from './pettyCash.js'
import upah, { routeNotFound } from './upah.js'
import kasbon from './kasbon.js'
import boqs from './boqs.js'
import invoices from './invoices.js'
import apiTokens from './apiTokens.js'
import users from './users.js'
import adminHealth from './adminHealth.js'
import opsSummary from './opsSummary.js'

// Handlers receive (req, res, segments) after the module prefix and own auth (withApi).
const routes = new Map([
  ['projects', projects],
  ['customers', customers],
  ['vendors', vendors],
  ['materials', materials],
  ['purchase-requests', purchaseRequests],
  ['purchases', purchases],
  ['handovers', handovers],
  ['ops', opsSummary],
  ['finance', finance],
  ['petty-cash', pettyCash],
  ['upah', upah],
  ['kasbon', kasbon],
  ['boqs', boqs],
  ['invoices', invoices],
  ['api-tokens', apiTokens],
  ['users', users],
  ['admin', (req, res, segments) => segments.length === 1 && segments[0] === 'health'
    ? adminHealth(req, res) : routeNotFound(res)],
])

export function getModuleRoute(module) {
  return routes.get(module)
}

export const moduleStatus = Object.freeze(Object.fromEntries(
  Array.from(routes, ([module, handler]) => [module, handler ? 'registered' : 'not_implemented']),
))

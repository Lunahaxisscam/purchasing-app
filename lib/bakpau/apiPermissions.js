import { prepareAppRequest } from './apiApp.js'
import { READ_RESOURCE_NAMES } from './apiRead.js'
import { SCOPES } from './apiAuth.js'

const groups = [
  ['projects', 'Project', ['projects'], ['masters/projects']],
  ['vendors', 'Vendor', ['vendors'], ['masters/vendors'], [SCOPES.VENDORS_WRITE]],
  ['materials', 'Material & Stok', ['materials'], ['masters/materials']],
  ['customers', 'Customer CRM', ['customers']],
  ['requests', 'Purchase Request', ['purchase-requests', 'purchase-request-items'], ['purchase-requests', 'purchase-request-items']],
  ['purchases', 'Pembelian', ['purchases', 'purchase-items'], ['purchases', 'purchase-items'], [SCOPES.CREATE, SCOPES.EDIT]],
  ['handovers', 'Serah Terima', ['handovers', 'legacy-handovers'], ['physical-status']],
  ['budgeting', 'Budgeting', ['budgeting']],
  ['finance', 'Finance', ['finance-summary', 'project-closings']],
  ['project-finance', 'Project Finance (snapshot lama)', ['project-finance'], [], [], [SCOPES.WAREHOUSE_ISSUE_READ]],
  ['invoices', 'Invoice Penjualan', ['sales-invoices']],
  ['wages', 'Upah & Totalan', ['upah-workers', 'upah-projects', 'upah-items', 'upah-totalan']],
  ['kasbon', 'Kasbon Tukang', ['upah-kasbon'], [], [SCOPES.KASBON_CREATE, SCOPES.KASBON_UPDATE], [SCOPES.KASBON_READ]]
]

const appCatalog = prepareAppRequest({ operation: 'catalog' }).catalog
const readResources = new Set(READ_RESOURCE_NAMES)
export const appGrant = (resource, operation) => `app/${resource}/${operation}`
export const readGrant = resource => `read/${resource}`
const isRead = operation => operation === 'list' || operation === 'get'

const catalog = groups.map(([id, label, names, legacy = [], write = [], read = []]) => {
  const resources = appCatalog.resources.filter(entry => names.includes(entry.resource))
  const grants = { read: [...legacy.filter(name => readResources.has(name)).map(readGrant), ...read], write: [...write], delete: [] }
  for (const { resource, operations } of resources) {
    for (const operation of operations) {
      const kind = isRead(operation) ? 'read' : operation === 'delete' ? 'delete' : 'write'
      grants[kind].push(appGrant(resource, operation))
    }
  }
  return { id, label, resources, legacyRead: legacy, endpointScopes: [...read, ...write], grants }
})

export function permissionCatalog() {
  return { modules: catalog.map(({ grants, ...group }) => ({ ...group, canWrite: !!grants.write.length, canDelete: !!grants.delete.length })), views: appCatalog.views }
}

export function normalizeAccess(access) {
  if (!access || typeof access !== 'object' || Array.isArray(access)) return null
  const entries = Object.entries(access)
  if (!entries.length) return null
  const grants = []
  for (const [id, mode] of entries) {
    const group = catalog.find(entry => entry.id === id)
    if (!group || !['read', 'write', 'full'].includes(mode) || (mode !== 'read' && !group.grants.write.length)) return null
    if (mode !== 'write') grants.push(...group.grants.read)
    if (mode !== 'read') grants.push(...group.grants.write)
    if (mode === 'full') grants.push(...group.grants.delete)
  }
  return grants
}

export function managedAppCatalog(grants) {
  const resources = appCatalog.resources.flatMap(entry => {
    const operations = entry.operations.filter(operation => grants.includes(appGrant(entry.resource, operation)))
    return operations.length ? [{ ...entry, operations }] : []
  })
  return { resources, views: {} }
}

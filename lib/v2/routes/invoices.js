import { invoiceNoir } from '../../pdf/invoiceNoir.js'
import { invoiceKabineku } from '../../pdf/invoiceKabineku.js'
import { ApiError, apiResult, withApi } from '../index.js'
import {
  adminRoles, auditDraft, decimalValue, draftId, draftTransaction, enumValue, idValue, invalid, itemValues,
  listPage, missing, objectValue, pdfRoute, routeMissing, textValue, unavailable,
} from './boqs.js'

const brands = ['NOIR', 'KABINEKU']
const statuses = ['DRAFT', 'TERBIT', 'TERBAYAR', 'BATAL']
const actions = ['issue', 'pay', 'cancel']
const headerFields = 'id,brand,invoice_number,status,customer_id,project_id,issued_at,due_date,total_amount::text,installments,metadata,created_at'
const detailFields = `${headerFields}, sales_invoice_items(id,sales_invoice_id,position,description,qty::text,unit_price::text,line_total::text), sales_invoice_payments(id,sales_invoice_id,amount::text,proof_path,payment_ref,paid_at,notes), customer:customers(name,address,phone), project:projects(code,name)`
const notFound = () => missing('Invoice tidak ditemukan.')
const draftKeys = ['customer_id', 'project_id', 'due_date', 'installments', 'notes', 'items']
const draftHeader = 'id, brand, customer_id, project_id, due_date::text AS due_date, installments, metadata, status, invoice_number, issued_at, total_amount, created_at'

function dateValue(value, field) {
  if (value == null) return null
  const parsed = typeof value === 'string' && /^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) ? Date.parse(value) : NaN
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== value) {
    throw invalid(`${field} harus berupa tanggal valid YYYY-MM-DD.`)
  }
  return value
}

function paidAt(value) {
  if (value == null) return null
  // The payment form sends a calendar date; store midnight in the business time zone.
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return `${dateValue(value, 'paid_at')}T00:00:00+07:00`
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:[0-5]\d)$/.test(value) ||
      !Number.isFinite(Date.parse(value))) throw invalid('paid_at harus berupa timestamp ISO 8601 dengan zona waktu.')
  dateValue(value.slice(0, 10), 'paid_at')
  return value
}

function installmentValues(installments) {
  if (!Array.isArray(installments)) throw invalid('installments harus berupa daftar.')
  return installments.map((term, i) => {
    const f = `installments[${i}]`
    objectValue(term, f)
    return { label: textValue(term.label, `${f}.label`, true), amount: decimalValue(term.amount, `${f}.amount`, true),
      due_date: dateValue(term.due_date, `${f}.due_date`) }
  })
}

function draftFields(body) {
  const notes = textValue(body.notes, 'notes')
  return {
    brand: enumValue(body.brand, brands, 'brand'),
    customer: idValue(body.customer_id, 'customer_id'),
    project: idValue(body.project_id, 'project_id', true),
    dueDate: dateValue(body.due_date, 'due_date'),
    installments: installmentValues(body.installments === undefined ? [] : body.installments),
    metadata: notes === null ? {} : { notes },
    items: itemValues(body.items),
  }
}

async function getInvoice(db, id) {
  const { data, error } = await db.from('sales_invoices').select(detailFields).eq('id', idValue(id, 'invoice_id'))
    .order('position', { referencedTable: 'sales_invoice_items' })
    .order('paid_at', { referencedTable: 'sales_invoice_payments' })
    .order('id', { referencedTable: 'sales_invoice_payments' }).maybeSingle()
  if (error) throw unavailable()
  if (!data) throw notFound()
  return data
}

async function insertDraftItems(client, id, items) {
  const { rows } = await client.query(`INSERT INTO public.sales_invoice_items
    (sales_invoice_id, position, description, qty, unit_price)
    SELECT $1, position, description, qty, unit_price FROM jsonb_to_recordset($2::jsonb)
    AS item(position int, description text, qty numeric, unit_price numeric) RETURNING *`, [id, JSON.stringify(items)])
  return rows.sort((a, b) => a.position - b.position)
}

async function createDraft({ req, actor, body }) {
  const id = draftId('sales_invoices', req, actor)
  const { brand, customer, project, dueDate, installments, metadata, items } = draftFields(body)
  return apiResult(await draftTransaction(async client => {
    await client.query(`INSERT INTO public.sales_invoices
      (id, brand, customer_id, project_id, due_date, installments, metadata, status, invoice_number, issued_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,'DRAFT',NULL,NULL)`, [id, brand, customer, project, dueDate, JSON.stringify(installments), metadata])
    const invoiceItems = await insertDraftItems(client, id, items)
    const { rows: [header] } = await client.query(`UPDATE public.sales_invoices SET total_amount =
      (SELECT sum(line_total) FROM public.sales_invoice_items WHERE sales_invoice_id = $1)
      WHERE id = $1 RETURNING ${draftHeader}`, [id])
    const after = { ...header, sales_invoice_items: invoiceItems, sales_invoice_payments: [] }
    await auditDraft(client, actor, 'create', 'sales_invoices', null, after)
    return after
  }), 201)
}

async function updateDraft({ actor, body }, segment) {
  const id = idValue(segment, 'invoice_id')
  return draftTransaction(async client => {
    const { rows: [current] } = await client.query(`SELECT ${draftHeader} FROM public.sales_invoices WHERE id = $1 FOR UPDATE`, [id])
    if (!current) throw notFound()
    if (current.status !== 'DRAFT') throw new ApiError(409, 'INVALID_STATE', 'Hanya invoice DRAFT yang dapat diubah.')
    const keys = Object.keys(body)
    if (!keys.length || keys.some(key => !draftKeys.includes(key))) {
      throw invalid(`PATCH invoice hanya menerima ${draftKeys.join(', ')}.`)
    }
    const customer = 'customer_id' in body ? idValue(body.customer_id, 'customer_id') : current.customer_id
    const project = 'project_id' in body ? idValue(body.project_id, 'project_id', true) : current.project_id
    const dueDate = 'due_date' in body ? dateValue(body.due_date, 'due_date') : current.due_date
    const installments = 'installments' in body ? installmentValues(body.installments) : current.installments
    const metadata = { ...current.metadata }
    if ('notes' in body) {
      const notes = textValue(body.notes, 'notes')
      if (notes === null) delete metadata.notes
      else metadata.notes = notes
    }
    const replacement = 'items' in body ? itemValues(body.items) : null
    const { rows: oldItems } = await client.query(
      'SELECT * FROM public.sales_invoice_items WHERE sales_invoice_id = $1 ORDER BY position', [id])
    let items = oldItems
    if (replacement) {
      await client.query('DELETE FROM public.sales_invoice_items WHERE sales_invoice_id = $1', [id])
      items = await insertDraftItems(client, id, replacement)
    }
    const { rows: [header] } = await client.query(`UPDATE public.sales_invoices SET customer_id = $2, project_id = $3,
      due_date = $4, installments = $5, metadata = $6, total_amount = CASE WHEN $7::boolean THEN
        (SELECT sum(line_total) FROM public.sales_invoice_items WHERE sales_invoice_id = $1) ELSE total_amount END
      WHERE id = $1 RETURNING ${draftHeader}`, [id, customer, project, dueDate, JSON.stringify(installments), metadata, !!replacement])
    const after = { ...header, sales_invoice_items: items, sales_invoice_payments: [] }
    await auditDraft(client, actor, 'update', 'sales_invoices', { ...current, sales_invoice_items: oldItems, sales_invoice_payments: [] }, after)
    return after
  })
}

const collection = withApi({ methods: ['GET', 'POST'], roles: adminRoles, idempotent: true }, async (ctx) => {
  if (ctx.req.method === 'POST') return createDraft(ctx)
  const filters = ctx.req.query ?? {}
  let query = ctx.db.from('sales_invoices').select(headerFields)
  if (filters.brand !== undefined) query = query.eq('brand', enumValue(filters.brand, brands, 'brand'))
  if (filters.status !== undefined) query = query.eq('status', enumValue(filters.status, statuses, 'status'))
  for (const field of ['customer_id', 'project_id']) {
    if (filters[field] !== undefined) query = query.eq(field, idValue(filters[field], field))
  }
  return listPage(query, filters)
})

function changeInvoice(segment, action) {
  return withApi({ methods: ['POST'], roles: adminRoles, atomicRpc: true }, async ({ db, actor, body, idempotencyKey, requestHash }) => {
    const payload = { invoice_id: idValue(segment, 'invoice_id'), action, request_hash: requestHash }
    if (action === 'pay') {
      const payment_ref = textValue(body.payment_ref, 'payment_ref') || null
      const proof_path = textValue(body.proof_path, 'proof_path') || null
      if (!payment_ref && !proof_path) throw invalid('Kirim payment_ref atau proof_path.')
      Object.assign(payload, { payment_ref, proof_path, amount: decimalValue(body.amount, 'amount', true),
        paid_at: paidAt(body.paid_at), notes: textValue(body.notes, 'notes') })
    }
    const { data, error } = await db.rpc('rpc_issue_or_pay_invoice', {
      p_actor_type: actor.actorType,
      p_actor_id: actor.actorId,
      p_actor_label: actor.actorLabel,
      p_request_key: idempotencyKey,
      p_payload: payload,
    })
    if (!error) return data
    if (error.code === 'P0002') throw notFound()
    if (error.code === '42501') throw new ApiError(403, 'FORBIDDEN', 'Operasi invoice tidak diizinkan.')
    if (error.code === '55P03') throw new ApiError(409, 'IDEMPOTENCY_IN_PROGRESS', 'Permintaan sedang diproses.')
    if (error.code === '23505') {
      if (error.message === 'Idempotency key belongs to a different request') {
        throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key sudah dipakai untuk permintaan yang berbeda.')
      }
      throw new ApiError(409, 'CONFLICT', 'Nomor atau data invoice sudah digunakan.')
    }
    if (error.code === '23514') throw new ApiError(409, 'INVALID_STATE', error.message)
    if (error.code?.startsWith('22')) throw invalid('Payload invoice tidak valid.')
    throw unavailable()
  })
}

const jakartaDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Jakarta' })

async function renderPdf(db, id) {
  const inv = await getInvoice(db, id)
  const items = inv.sales_invoice_items
  const paid = inv.sales_invoice_payments.reduce((sum, payment) => sum + Number(payment.amount), 0)
  const render = inv.brand === 'NOIR' ? invoiceNoir : invoiceKabineku
  return render({
    ...inv, items, issue_date: inv.issued_at ? jakartaDate.format(new Date(inv.issued_at)) : null,
    subtotal: items.length ? undefined : inv.total_amount, grand_total: inv.total_amount,
    amount_due: ['TERBAYAR', 'BATAL'].includes(inv.status) ? 0 : Math.max(0, Number(inv.total_amount) - paid),
    terms: inv.installments, notes: inv.metadata?.notes,
  })
}

export default function invoices(req, res, segments) {
  if (!segments.length) return collection(req, res)
  const [id, action] = segments
  if (segments.length === 1) {
    return withApi({ methods: ['GET', 'PATCH'], roles: adminRoles, idempotent: true },
      ctx => ctx.req.method === 'PATCH' ? updateDraft(ctx, id) : getInvoice(ctx.db, id))(req, res)
  }
  if (segments.length === 2) {
    if (action === 'pdf') return pdfRoute(req, res, 'invoice.pdf', ({ db }) => renderPdf(db, id))
    if (actions.includes(action)) return changeInvoice(id, action)(req, res)
  }
  return routeMissing(res)
}

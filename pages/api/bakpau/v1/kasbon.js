import { createBakpauKasbonHandler } from '../../../../lib/bakpau/apiHandler.js'

export const config = { api: { bodyParser: { sizeLimit: '8kb' } } }
export default createBakpauKasbonHandler()

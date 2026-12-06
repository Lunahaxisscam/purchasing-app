import { withApi } from '../index.js'
import { checkInvariants } from '../invariants.js'
import { withDatabaseTransaction } from '../postgres.js'

export default withApi({ methods: ['GET'], roles: ['admin'] }, () => withDatabaseTransaction(checkInvariants))

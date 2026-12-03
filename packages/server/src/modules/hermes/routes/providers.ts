import Router from '@koa/router'
import type { Context } from 'koa'
import * as ctrl from '../controllers/providers'
import { requireAdmin, requireUserProfile } from '../../studio/public/auth'
import * as apiRelayCtrl from '../controllers/api-relay'

export const providerRoutes = new Router()

// Provider add/update/remove is owned by magpie; Studio only reads the catalog.
// Read-only routes (editor GET/test, models refresh/restore) stay open.
const providerEditsManagedExternally = (ctx: Context) => {
  ctx.status = 503
  ctx.body = {
    error: 'Providers are managed by magpie; edit them in magpie, not Studio',
    code: 'providers_managed_externally',
  }
}

/** Read APIKEY.FAN usage, deduplicated across the current user's accessible profiles. */
providerRoutes.get('/api/hermes/api-relay/usage', apiRelayCtrl.getRelayUsage)

providerRoutes.post('/api/hermes/config/providers', providerEditsManagedExternally, ctrl.create)
// Backward-compatible legacy update route. New clients should use the editor
// resource below for field capabilities and revision-checked writes.
providerRoutes.put('/api/hermes/config/providers/:poolKey', providerEditsManagedExternally, ctrl.update)
providerRoutes.delete('/api/hermes/config/providers/:poolKey', providerEditsManagedExternally, ctrl.remove)
providerRoutes.get('/api/hermes/config/providers/:poolKey/editor', requireUserProfile, requireAdmin, ctrl.getEditor)
providerRoutes.patch('/api/hermes/config/providers/:poolKey/editor', providerEditsManagedExternally, requireUserProfile, requireAdmin, ctrl.patchEditor)
providerRoutes.post('/api/hermes/config/providers/:poolKey/editor/test', requireUserProfile, requireAdmin, ctrl.testEditor)
providerRoutes.patch('/api/hermes/config/providers/:poolKey/editor/contexts', providerEditsManagedExternally, requireUserProfile, requireAdmin, ctrl.patchEditorContexts)
providerRoutes.post('/api/hermes/config/providers/:poolKey/models/refresh', requireUserProfile, requireAdmin, ctrl.refreshModels)
providerRoutes.post('/api/hermes/config/providers/:poolKey/models/restore', requireUserProfile, requireAdmin, ctrl.restoreModels)

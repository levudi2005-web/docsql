import type { Env, ExecutionContext, RouteContext } from './types.ts'
import { generateToken } from './lib/crypto.ts'
import { errorResponse, getClientIp, isSameOrigin, jsonResponse, nowSeconds } from './lib/http.ts'
import * as adminAuth from './routes/adminAuth.ts'
import * as admin from './routes/admin.ts'
import * as adminAi from './routes/adminAi.ts'
import * as ai from './routes/ai.ts'
import * as aiConversations from './routes/aiConversations.ts'
import * as auth from './routes/auth.ts'
import * as files from './routes/files.ts'
import * as oauth from './routes/oauth.ts'
import * as projects from './routes/projects.ts'
import * as sql from './routes/sql.ts'
import * as sqlAdmin from './routes/sqlAdmin.ts'
import {
  captureSystemMetrics,
  pruneApiRequestLogs,
  recordApiRequest,
  rollupDailyStatistics,
  utcDay,
} from './repo/observability.ts'

type Handler = (ctx: RouteContext) => Promise<Response>
type Route = { method: string; path: string[]; handler: Handler }

function route(method: string, pattern: string, handler: Handler): Route {
  return { method, path: pattern.split('/').filter(Boolean), handler }
}

/**
 * Toàn bộ API của SQL Studio. Không có route nào tin vào vai trò do client gửi:
 * mọi quyền được suy ra từ phiên lưu trong D1 và bảng roles.
 */
const ROUTES: Route[] = [
  route('GET', '/api/health', async () => jsonResponse({ ok: true, time: nowSeconds() })),

  // ------------------------------------------------------------ User auth ----
  route('POST', '/api/auth/register', auth.handleRegister),
  route('POST', '/api/auth/login', auth.handleLogin),
  route('POST', '/api/auth/logout', auth.handleLogout),
  route('GET', '/api/auth/me', auth.handleMe),
  route('POST', '/api/auth/forgot-password', auth.handleForgotPassword),

  // ------------------------------------------------------- OAuth (liên kết) ---
  route('GET', '/api/auth/oauth/providers', oauth.handleOAuthProviders),
  route('GET', '/api/auth/oauth/identities', oauth.handleOAuthIdentities),
  route('DELETE', '/api/auth/oauth/identities/:provider', oauth.handleOAuthUnlink),
  route('GET', '/api/auth/oauth/:provider/start', oauth.handleOAuthStart),
  route('GET', '/api/auth/oauth/:provider/callback', oauth.handleOAuthCallback),

  // ----------------------------------------------------------- Admin auth ----
  route('POST', '/api/admin-auth/login', adminAuth.handleAdminLogin),
  route('POST', '/api/admin-auth/logout', adminAuth.handleAdminLogout),
  route('GET', '/api/admin-auth/me', adminAuth.handleAdminMe),
  route('POST', '/api/admin-auth/step-up', adminAuth.handleAdminStepUp),
  route('POST', '/api/admin-auth/bootstrap', adminAuth.handleAdminBootstrap),

  // ------------------------------------------------------------ Admin API ----
  route('GET', '/api/admin/overview', admin.handleOverview),
  route('GET', '/api/admin/users', admin.handleListUsers),
  route('GET', '/api/admin/users/:id', admin.handleGetUser),
  route('PATCH', '/api/admin/users/:id', admin.handleUpdateUser),
  route('PUT', '/api/admin/users/:id/roles', admin.handleSetUserRoles),
  route('POST', '/api/admin/users/:id/sessions/revoke', admin.handleRevokeUserSessions),
  route('GET', '/api/admin/admins', admin.handleListAdmins),
  route('GET', '/api/admin/sessions', admin.handleListSessions),
  route('POST', '/api/admin/sessions/revoke-all', admin.handleRevokeAllSessions),
  route('DELETE', '/api/admin/sessions/:id', admin.handleRevokeSession),
  route('GET', '/api/admin/logs', admin.handleAuditLogs),
  route('GET', '/api/admin/logs.csv', admin.handleSystemLogsCsv),
  route('GET', '/api/admin/audit-logs', admin.handleAuditLogs),
  route('GET', '/api/admin/system', admin.handleSystemStatus),
  route('GET', '/api/admin/security', admin.handleGetSecurity),
  route('PATCH', '/api/admin/security', admin.handleUpdateSecurity),
  route('POST', '/api/admin/secret-key/rotate', admin.handleRotateSecretKey),
  route('POST', '/api/admin/secret-key/revoke', admin.handleRevokeSecretKey),
  route('GET', '/api/admin/projects', admin.handleListProjects),
  route('PATCH', '/api/admin/projects/:id', admin.handleUpdateProject),
  route('DELETE', '/api/admin/projects/:id', admin.handleDeleteProject),
  route('GET', '/api/admin/dbms', admin.handleDbmsRegistry),
  route('GET', '/api/admin/storage', admin.handleStorage),
  route('GET', '/api/admin/sql/workspaces', sqlAdmin.handleListSqlWorkspaces),
  route('DELETE', '/api/admin/sql/workspaces/:id', sqlAdmin.handleDeleteSqlWorkspace),

  // ------------------------------------------------ Admin API — AI center ----
  route('GET', '/api/admin/ai', adminAi.handleAiOverview),
  route('POST', '/api/admin/ai/global', adminAi.handleSetGlobalAi),
  route('GET', '/api/admin/ai/providers', adminAi.handleListProviders),
  route('POST', '/api/admin/ai/providers', adminAi.handleCreateProvider),
  route('PATCH', '/api/admin/ai/providers/:id', adminAi.handleUpdateProvider),
  route('DELETE', '/api/admin/ai/providers/:id', adminAi.handleDeleteProvider),
  route('POST', '/api/admin/ai/providers/:id/toggle', adminAi.handleToggleProvider),
  route('POST', '/api/admin/ai/providers/:id/test', adminAi.handleTestProvider),
  route('GET', '/api/admin/ai/models', adminAi.handleListModels),
  route('POST', '/api/admin/ai/models', adminAi.handleCreateModel),
  route('PATCH', '/api/admin/ai/models/:id', adminAi.handleUpdateModel),
  route('DELETE', '/api/admin/ai/models/:id', adminAi.handleDeleteModel),
  route('POST', '/api/admin/ai/models/:id/toggle', adminAi.handleToggleModel),
  route('POST', '/api/admin/ai/models/:id/default', adminAi.handleSetDefaultModel),
  route('GET', '/api/admin/ai/keys', adminAi.handleListKeys),
  route('POST', '/api/admin/ai/keys', adminAi.handleCreateKey),
  route('PATCH', '/api/admin/ai/keys/:id', adminAi.handleUpdateKey),
  route('DELETE', '/api/admin/ai/keys/:id', adminAi.handleDeleteKey),
  route('POST', '/api/admin/ai/keys/:id/verify', adminAi.handleVerifyKey),
  route('POST', '/api/admin/ai/keys/:id/toggle', adminAi.handleToggleKey),
  route('POST', '/api/admin/ai/keys/:id/revoke', adminAi.handleRevokeKey),
  route('GET', '/api/admin/ai/policy', adminAi.handleGetPolicy),
  route('PATCH', '/api/admin/ai/policy', adminAi.handleUpdatePolicy),
  route('GET', '/api/admin/ai/logs', adminAi.handleAiLogs),
  route('GET', '/api/admin/ai/logs.csv', adminAi.handleAiLogsCsv),
  route('GET', '/api/admin/ai/logs/:id', adminAi.handleAiLogDetail),
  route('GET', '/api/admin/ai/usage', adminAi.handleAiUsage),

  // ------------------------------------------------------------ User AI ------
  route('GET', '/api/ai/status', ai.handleAiStatus),
  route('POST', '/api/ai/chat', ai.handleAiChat),
  route('GET', '/api/ai/conversations', aiConversations.handleListConversations),
  route('POST', '/api/ai/conversations', aiConversations.handleCreateConversation),
  route('GET', '/api/ai/conversations/:id', aiConversations.handleGetConversation),
  route('PATCH', '/api/ai/conversations/:id', aiConversations.handleRenameConversation),
  route('DELETE', '/api/ai/conversations/:id', aiConversations.handleDeleteConversation),

  // ------------------------------------------------------ Kho tệp xuất ------
  route('GET', '/api/files', files.handleListFiles),
  route('POST', '/api/files', files.handleUploadFile),
  route('GET', '/api/files/:id/content', files.handleGetFileContent),
  route('PATCH', '/api/files/:id', files.handleRenameFile),
  route('DELETE', '/api/files/:id', files.handleDeleteFile),

  // -------------------------------------------------------- User projects ----
  route('GET', '/api/projects', projects.handleListMyProjects),
  route('POST', '/api/projects', projects.handleCreateProject),
  route('GET', '/api/projects/:id', projects.handleGetProject),
  route('PATCH', '/api/projects/:id', projects.handleUpdateProject),
  route('DELETE', '/api/projects/:id', projects.handleDeleteProject),
  route('POST', '/api/telemetry/conversion', projects.handleConversionTelemetry),

  // ------------------------------------------------------- User SQL sandbox ---
  route('GET', '/api/sql/workspaces', sql.handleListWorkspaces),
  route('POST', '/api/sql/workspaces', sql.handleCreateWorkspace),
  route('GET', '/api/sql/saved-queries', sql.handleListSavedQueries),
  route('POST', '/api/sql/saved-queries', sql.handleSaveQuery),
  route('DELETE', '/api/sql/saved-queries/:id', sql.handleDeleteSavedQuery),
  route('GET', '/api/sql/workspaces/:id/tables', sql.handleWorkspaceTables),
  route('GET', '/api/sql/workspaces/:id/schema', sql.handleWorkspaceSchema),
  route('POST', '/api/sql/workspaces/:id/execute', sql.handleExecuteSql),
  route('GET', '/api/sql/workspaces/:id/history', sql.handleListWorkspaceHistory),
]

export { SqlWorkspaceDatabase } from './sql/WorkspaceDatabase.ts'

function matchPath(routePath: string[], segments: string[]): Record<string, string> | null {
  if (routePath.length !== segments.length) return null
  const params: Record<string, string> = {}
  for (let index = 0; index < routePath.length; index += 1) {
    const expected = routePath[index]
    if (expected.startsWith(':')) {
      params[expected.slice(1)] = decodeURIComponent(segments[index])
      continue
    }
    if (expected !== segments[index]) return null
  }
  return params
}

/** Dấu vết của một yêu cầu, dùng để ghi `api_request_logs` sau khi có phản hồi. */
type Trace = { route: string; actor: RouteContext['actor'] }

async function dispatch(
  request: Request,
  env: Env,
  url: URL,
  ctx: ExecutionContext,
  requestId: string,
  trace: Trace,
): Promise<Response> {
  const segments = url.pathname.split('/').filter(Boolean)
  let pathMatched = false

  for (const candidate of ROUTES) {
    const params = matchPath(candidate.path, segments)
    if (!params) continue
    pathMatched = true
    if (candidate.method !== request.method) continue
    trace.route = `/${candidate.path.join('/')}`
    const routeCtx: RouteContext = {
      request,
      env,
      url,
      params,
      ip: getClientIp(request),
      ctx,
      requestId,
      actor: null,
    }
    const response = await candidate.handler(routeCtx)
    trace.actor = routeCtx.actor ?? null
    return response
  }

  return pathMatched
    ? errorResponse('method_not_allowed')
    : errorResponse('not_found', { message: 'unknown_endpoint' })
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url)

    // Mọi thứ ngoài /api/* do Static Assets phục vụ (SPA đã được cấu hình fallback).
    if (!url.pathname.startsWith('/api/')) {
      if (env.ASSETS) return env.ASSETS.fetch(request)
      return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } })
    }

    // Mã truy vết do Worker sinh (không lấy từ client) để nối log ↔ audit.
    const requestId = `req_${generateToken(9)}`
    const startedAt = Date.now()
    const trace: Trace = { route: '', actor: null }
    let response: Response

    try {
      // Chặn CSRF ở tầng yêu cầu cho mọi lệnh ghi (kể cả login/register).
      if (request.method !== 'GET' && request.method !== 'HEAD' && !isSameOrigin(request, url)) {
        response = errorResponse('csrf_failed', { message: 'cross_origin_request_blocked' })
      } else {
        response = await dispatch(request, env, url, ctx, requestId, trace)
      }
    } catch (error) {
      // Không bao giờ ghi nội dung yêu cầu (có thể chứa mật khẩu / Secret Key) vào log.
      console.error('[docsql-api] unhandled error:', error instanceof Error ? error.name : 'unknown')
      response = errorResponse('internal_error', { message: 'unexpected_error' })
    }

    try {
      response.headers.set('x-request-id', requestId)
    } catch {
      // Header bất biến (phản hồi lấy từ nơi khác) — bỏ qua, không ảnh hưởng nội dung.
    }

    // Log tầng HTTP: chỉ ghi phương thức/đường dẫn/trạng thái/thời gian, KHÔNG ghi body.
    if (ctx?.waitUntil) {
      ctx.waitUntil(recordApiRequest(env, {
        requestId,
        method: request.method,
        path: url.pathname,
        route: trace.route || null,
        status: response.status,
        durationMs: Date.now() - startedAt,
        actorType: trace.actor ? trace.actor.type : 'anonymous',
        userId: trace.actor ? trace.actor.userId : null,
        ip: getClientIp(request),
      }))
    }

    return response
  },

  /**
   * Cron (xem `triggers.crons` trong wrangler.jsonc): tổng hợp số liệu ngày hôm
   * qua + hôm nay vào `daily_usage_statistics`, chụp `system_metrics` và dọn log
   * yêu cầu cũ. Mọi bước đều chạy lại được nhiều lần.
   */
  async scheduled(event: { scheduledTime?: number } | undefined, env: Env, ctx: ExecutionContext): Promise<void> {
    const now = event?.scheduledTime ? Math.floor(event.scheduledTime / 1000) : nowSeconds()
    const work = (async () => {
      try {
        await rollupDailyStatistics(env, utcDay(now - 86_400))
        await rollupDailyStatistics(env, utcDay(now))
        await captureSystemMetrics(env)
        await pruneApiRequestLogs(env, 30)
      } catch (error) {
        console.error('[docsql-cron] rollup failed:', error instanceof Error ? error.name : 'unknown')
      }
    })()

    if (ctx?.waitUntil) ctx.waitUntil(work)
    else await work
  },
}

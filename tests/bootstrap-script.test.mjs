import test from 'node:test'
import assert from 'node:assert/strict'
import { bootstrapEndpoint, runBootstrap } from '../scripts/bootstrap-admin.mjs'

const credentials = {
  DOCSQL_BOOTSTRAP_TOKEN: 'bootstrap-token-for-script-tests',
  ADMIN_EMAIL: 'admin@example.test',
  ADMIN_PASSWORD: 'StrongPassword123',
}

function captureOutput() {
  const logs = []
  const errors = []
  return {
    logs,
    errors,
    log: (...values) => logs.push(values.join(' ')),
    reportError: (...values) => errors.push(values.join(' ')),
  }
}

test('bootstrap script requires HTTPS except for loopback development URLs', () => {
  assert.equal(
    bootstrapEndpoint('https://studio.example.test/'),
    'https://studio.example.test/api/admin-auth/bootstrap',
  )
  assert.equal(
    bootstrapEndpoint('http://127.0.0.1:8787'),
    'http://127.0.0.1:8787/api/admin-auth/bootstrap',
  )
  assert.throws(() => bootstrapEndpoint('http://studio.example.test'), /insecure_or_invalid_url/)
  assert.throws(() => bootstrapEndpoint('https://user:pass@studio.example.test'), /insecure_or_invalid_url/)
})

test('bootstrap script blocks redirects and does not print secrets after a network error', async () => {
  const output = captureOutput()
  let redirectPolicy = ''
  const ok = await runBootstrap({
    baseUrl: 'https://studio.example.test',
    env: credentials,
    fetchImpl: async (_url, init) => {
      redirectPolicy = init.redirect
      throw new Error('simulated error containing bootstrap-token-for-script-tests and StrongPassword123')
    },
    ...output,
  })

  assert.equal(ok, false)
  assert.equal(redirectPolicy, 'error')
  const rendered = [...output.logs, ...output.errors].join('\n')
  assert.match(rendered, /Không thể xác nhận kết quả/)
  assert.doesNotMatch(rendered, /bootstrap-token-for-script-tests|StrongPassword123|ADM-[A-Z0-9-]+/)
})

test('bootstrap script only displays the generated key and recovery code after confirmed success', async () => {
  const output = captureOutput()
  let requestBody
  const ok = await runBootstrap({
    baseUrl: 'https://studio.example.test',
    env: credentials,
    fetchImpl: async (_url, init) => {
      requestBody = JSON.parse(String(init.body))
      return Response.json({
        ok: true,
        admin: { email: credentials.ADMIN_EMAIL },
        credential: { fingerprint: '0123456789ab' },
        recoveryCode: 'DSQL-ONCE-ONLY-CODE',
      }, { status: 201 })
    },
    ...output,
  })

  assert.equal(ok, true)
  assert.match(requestBody?.secretKey ?? '', /^ADM(-[0-9A-HJKMNP-TV-Z]{4}){8}$/)
  assert.ok(output.logs.some((line) => line.includes(requestBody?.secretKey ?? '\0')))
  assert.ok(output.logs.some((line) => line.includes('DSQL-ONCE-ONLY-CODE')))
  const rendered = [...output.logs, ...output.errors].join('\n')
  assert.doesNotMatch(rendered, /bootstrap-token-for-script-tests|StrongPassword123/)
})

test('bootstrap script does not echo worker-supplied error text', async () => {
  const output = captureOutput()
  const ok = await runBootstrap({
    baseUrl: 'https://studio.example.test',
    env: credentials,
    fetchImpl: async () => Response.json({
      error: { code: 'bootstrap_completed', message: 'StrongPassword123' },
    }, { status: 409 }),
    ...output,
  })

  assert.equal(ok, false)
  const rendered = [...output.logs, ...output.errors].join('\n')
  assert.match(rendered, /bootstrap_completed/)
  assert.doesNotMatch(rendered, /StrongPassword123/)
  assert.doesNotMatch(rendered, /ADM-[A-Z0-9-]+|DSQL-[A-Z0-9-]+/)
})

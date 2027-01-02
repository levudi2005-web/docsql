import test from 'node:test'
import assert from 'node:assert/strict'
import {
  generateAdminSecretKey,
  generateRecoveryCode,
  generateToken,
  hashPassword,
  hmacSha256Hex,
  isValidAdminSecretKeyFormat,
  normalizeAdminSecretKey,
  sha256Hex,
  timingSafeEqual,
  verifyPassword,
} from '../worker/lib/crypto.ts'
import { can, canAssignRoles, canManageUser, permissionsFor, primaryRole } from '../worker/lib/rbac.ts'

test('sha256 khớp vector chuẩn', async () => {
  assert.equal(await sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
})

test('HMAC-SHA-256 khớp vector chuẩn', async () => {
  assert.equal(
    await hmacSha256Hex('key', 'The quick brown fox jumps over the lazy dog'),
    'f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8',
  )
})

test('lỗi Web Crypto được ghi theo API cụ thể và ném lại nguyên lỗi', async () => {
  const failure = new Error('test crypto failure')
  failure.name = 'NotSupportedError'
  failure.stack = 'NotSupportedError: test crypto failure\n    at syntheticCryptoOperation (worker/lib/crypto.ts:123:5)'
  const logs: unknown[][] = []
  const originalError = console.error
  const digestDescriptor = Object.getOwnPropertyDescriptor(crypto.subtle, 'digest')

  Object.defineProperty(crypto.subtle, 'digest', {
    configurable: true,
    value: () => Promise.reject(failure),
  })
  console.error = (...args: Parameters<typeof console.error>) => logs.push(args)

  try {
    await assert.rejects(sha256Hex('private-input'), (error: unknown) => error === failure)
    assert.equal(logs.length, 1)
    assert.deepEqual(logs[0][1], {
      operation: 'crypto.subtle.digest(SHA-256)',
      errorName: 'NotSupportedError',
      errorMessage: 'test crypto failure',
      errorStack: failure.stack,
    })
    assert.match((logs[0][1] as { errorStack: string }).errorStack, /^NotSupportedError: test crypto failure/)
    assert.equal(JSON.stringify(logs).includes('private-input'), false)
  } finally {
    console.error = originalError
    if (digestDescriptor) Object.defineProperty(crypto.subtle, 'digest', digestDescriptor)
    else Reflect.deleteProperty(crypto.subtle, 'digest')
  }
})

test('mật khẩu được băm PBKDF2-SHA256 với muối riêng cho từng lần', async () => {
  const first = await hashPassword('CorrectHorse123', 10_000)
  const second = await hashPassword('CorrectHorse123', 10_000)
  assert.notEqual(first, second, 'muối phải khác nhau')
  assert.match(first, /^pbkdf2_sha256\$10000\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/)
  assert.equal(first.includes('CorrectHorse123'), false, 'không lưu mật khẩu bản rõ')

  assert.equal(await verifyPassword('CorrectHorse123', first), true)
  assert.equal(await verifyPassword('CorrectHorse123', second), true)
  assert.equal(await verifyPassword('WrongHorse123', first), false)
  assert.equal(await verifyPassword('CorrectHorse123', 'not-a-hash'), false)
  assert.equal(await verifyPassword('CorrectHorse123', 'pbkdf2_sha256$99999999$x$y'), false)
})

test('hash PBKDF2 cũ 210000 vòng vẫn xác minh được và hash mới giữ nguyên format', async () => {
  const legacyHash = 'pbkdf2_sha256$210000$BwcHBwcHBwcHBwcHBwcHBw==$FO07+wyfc5EbFcO4DP0HZJW1cl6EYEPEmJSy2eqjUD4='
  assert.equal(await verifyPassword('workerd-dummy-password', legacyHash), true)
  assert.equal(await verifyPassword('incorrect-dummy-password', legacyHash), false)

  const currentHash = await hashPassword('workerd-dummy-password', 210_000)
  assert.match(currentHash, /^pbkdf2_sha256\$210000\$[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{43}=$/)
  assert.equal(await verifyPassword('workerd-dummy-password', currentHash), true)
})

test('hash mật khẩu từ chối iteration hoặc tham số lưu trữ không hợp lệ', async () => {
  await assert.rejects(hashPassword('dummy-password', 9_999), RangeError)
  await assert.rejects(hashPassword('dummy-password', 1_000_001), RangeError)
  assert.equal(await verifyPassword('dummy-password', 'pbkdf2_sha256$1000001$BwcHBwcHBwcHBwcHBwcHBw==$FO07+wyfc5EbFcO4DP0HZJW1cl6EYEPEmJSy2eqjUD4='), false)
  assert.equal(await verifyPassword('dummy-password', 'pbkdf2_sha256$0210000$BwcHBwcHBwcHBwcHBwcHBw==$FO07+wyfc5EbFcO4DP0HZJW1cl6EYEPEmJSy2eqjUD4='), false)
  assert.equal(await verifyPassword('dummy-password', 'pbkdf2_sha256$210000$not-base64$FO07+wyfc5EbFcO4DP0HZJW1cl6EYEPEmJSy2eqjUD4='), false)
  assert.equal(await verifyPassword('dummy-password', 'pbkdf2_sha256$210000$BwcHBwcHBwcHBwcHBwcHBw==$not-base64'), false)
})

test('so sánh chuỗi theo thời gian hằng', () => {
  assert.equal(timingSafeEqual('secret', 'secret'), true)
  assert.equal(timingSafeEqual('secret', 'secreT'), false)
  assert.equal(timingSafeEqual('secret', 'secret-longer'), false)
  assert.equal(timingSafeEqual('', ''), true)
})

test('Secret Key, mã khôi phục và token sinh từ CSPRNG', () => {
  const keys = new Set<string>()
  for (let index = 0; index < 20; index += 1) {
    const key = generateAdminSecretKey()
    assert.match(key, /^ADM(-[0-9A-HJKMNP-TV-Z]{4}){8}$/)
    assert.equal(isValidAdminSecretKeyFormat(key), true)
    keys.add(key)
  }
  assert.equal(keys.size, 20, 'không được trùng nhau')

  assert.equal(isValidAdminSecretKeyFormat('ADM-1234'), false)
  assert.equal(isValidAdminSecretKeyFormat('not-a-key'), false)
  assert.equal(normalizeAdminSecretKey('  adm-0a0b-0c0d '), 'ADM-0A0B-0C0D')

  assert.match(generateRecoveryCode(), /^DSQL(-[0-9A-HJKMNP-TV-Z]{4}){8}$/)
  assert.ok(generateToken(32).length >= 40)
  assert.notEqual(generateToken(32), generateToken(32))
})

test('RBAC: vai trò cao nhất thắng và quyền cộng dồn', () => {
  assert.equal(primaryRole(['USER', 'ADMIN']), 'ADMIN')
  assert.equal(primaryRole(['USER', 'ADMIN', 'SUPER_ADMIN']), 'SUPER_ADMIN')
  assert.equal(primaryRole(['USER']), 'USER')

  assert.equal(can(['USER'], 'studio.use'), true)
  assert.equal(can(['USER'], 'admin.access'), false)
  assert.equal(can(['ADMIN'], 'admin.access'), true)
  assert.equal(can(['ADMIN'], 'secretKey.manage'), false)
  assert.equal(can(['SUPER_ADMIN'], 'secretKey.manage'), true)

  const adminPermissions = permissionsFor(['ADMIN'])
  assert.ok(adminPermissions.includes('projects.own'), 'ADMIN vẫn có quyền của USER')
  assert.equal(permissionsFor(['USER']).includes('users.manage'), false)
})

test('RBAC: chặn tự nâng cấp và chặn ADMIN cấp quyền quản trị', () => {
  assert.equal(canAssignRoles(['ADMIN'], 'actor', 'actor', ['USER'], ['SUPER_ADMIN']).ok, false, 'tự đổi vai trò')
  assert.equal(canAssignRoles(['ADMIN'], 'actor', 'target', ['USER'], ['SUPER_ADMIN']).ok, false, 'ADMIN cấp SUPER_ADMIN')
  assert.equal(canAssignRoles(['ADMIN'], 'actor', 'target', ['USER'], ['ADMIN']).ok, false, 'ADMIN cấp ADMIN')
  assert.equal(canAssignRoles(['ADMIN'], 'actor', 'target', ['USER'], ['USER']).ok, true)
  assert.equal(canAssignRoles(['SUPER_ADMIN'], 'root', 'target', ['USER'], ['ADMIN']).ok, true)
  assert.equal(canAssignRoles(['SUPER_ADMIN'], 'root', 'target', ['USER'], ['SUPER_ADMIN']).ok, true)
  assert.equal(canAssignRoles(['SUPER_ADMIN'], 'root', 'root', ['SUPER_ADMIN'], ['USER']).ok, false)
})

test('RBAC: ADMIN không quản lý được tài khoản bậc cao hơn hoặc chính mình', () => {
  assert.equal(canManageUser(['ADMIN'], 'actor', 'target', ['USER']), true)
  assert.equal(canManageUser(['ADMIN'], 'actor', 'target', ['ADMIN']), false)
  assert.equal(canManageUser(['ADMIN'], 'actor', 'target', ['SUPER_ADMIN']), false)
  assert.equal(canManageUser(['ADMIN'], 'actor', 'actor', ['USER']), false)
  assert.equal(canManageUser(['SUPER_ADMIN'], 'root', 'target', ['ADMIN']), true)
  assert.equal(canManageUser(['SUPER_ADMIN'], 'root', 'root', ['SUPER_ADMIN']), false)
})

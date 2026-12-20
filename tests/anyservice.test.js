const test = require('node:test')
const assert = require('node:assert/strict')
const config = require('../miniprogram/config')
const partSize = 384 * 1024
const root = 'wxfile://usr'
const photo = 'wxfile://tmp/example.jpg'
const record = { type: 'medicine', recordedAt: '2025-04-10 09:10', data: { dose: 1, unit: '片' } }
const user = { id: 'p1', role: 'patient' }
const ok = data => ({ statusCode: 200, data })

function mock(t, handler, options = { env: 'sample-env', service: 'health_1' }) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const files = new Map()
  const calls = []
  const redirects = []
  const fallback = []
  let counter = 0
  const fs = {
    getFileInfo({ filePath, success }) { success({ size: files.get(filePath).length }) },
    readFile({ filePath, position, length, encoding, success }) {
      success({ data: files.get(filePath).subarray(position, position + length).toString(encoding) })
    },
    writeFile({ filePath, data, encoding, success }) {
      files.set(filePath, Buffer.from(data, encoding))
      success()
    },
    readdirSync(dir) {
      return [...files.keys()].filter(key => key.startsWith(dir + '/')).map(key => key.slice(dir.length + 1))
    },
    unlinkSync(filePath) { files.delete(filePath) }
  }
  const blocked = () => { fallback.push(true); throw Error('不能切换网络通道') }
  global.wx = {
    login: blocked, request: blocked, downloadFile: blocked, uploadFile: blocked,
    env: { USER_DATA_PATH: root },
    getFileSystemManager: () => fs,
    getRandomValues: ({ length, success }) => success({ randomValues: new Uint8Array(length).fill(++counter).buffer }),
    reLaunch: ({ url }) => redirects.push(url),
    cloud: {
      callContainer: async request => {
        calls.push(request)
        return handler(request)
      }
    }
  }
  config.anyservice = options
  config.base = 'https://unreachable.invalid/api/v1'
  for (const file of ['remote', 'anyservice']) delete require.cache[require.resolve('../miniprogram/lib/' + file)]
  t.after(() => {
    delete global.wx
    assert.deepEqual(fallback, [])
  })
  return { api: require('../miniprogram/lib/remote'), calls, files, redirects, fs }
}

test('云登录、注册、普通记录和注销全部经配置的 AnyService 转发', async t => {
  const { api, calls } = mock(t, ({ path }) => {
    if (path.endsWith('/login')) return ok({ token: 'session_a', user: null })
    if (path.endsWith('/register')) return ok(user)
    if (path.endsWith('/care')) return ok({ user, links: [] })
    return ok({ ok: true })
  })
  assert.equal(await api.login(), null)
  assert.deepEqual(calls[0], {
    config: { env: 'sample-env' }, timeout: 15000, path: '/api/v1/login', method: 'POST', data: {},
    header: { 'X-WX-SERVICE': 'tcbanyservice', 'X-AnyService-Name': 'health_1', 'Content-Type': 'application/json' }
  })
  await api.register({ role: 'patient', name: '示例', consent: true })
  assert.deepEqual(api.me(), user)
  await api.get('/care')
  await api.get('/records?offset=0&limit=100')
  await api.createRecord({ type: 'symptom', data: { change: '改善' } })
  await api.post('/account/delete')
  assert.equal(api.me(), null)
  assert.deepEqual(calls.slice(1).map(r => r.method + ' ' + r.path), [
    'POST /api/v1/register', 'GET /api/v1/care', 'GET /api/v1/records?offset=0&limit=100',
    'POST /api/v1/records', 'POST /api/v1/account/delete'
  ])
  for (const req of calls.slice(1)) {
    assert.equal(req.header['X-Health-Session'], 'session_a')
    assert.equal(req.header.Authorization, undefined)
  }
  await api.login()
  assert.equal(calls.at(-1).header['X-Health-Session'], undefined)
})

test('云环境不可用、超时、网关错误、异常返回均不降级、不泄露内部异常', async t => {
  const { api } = mock(t, () => { throw Error('service internals') })
  await assert.rejects(api.login(), /无法连接云服务/)
  wx.cloud.callContainer = async () => ({ data: { token: 'invalid', user } })
  await assert.rejects(api.login(), /响应异常/)
  wx.cloud.callContainer = async () => ({ statusCode: 503, data: 'not json' })
  await assert.rejects(api.login(), /请求失败/)
  wx.cloud = null
  await assert.rejects(api.login(), /云服务不可用/)
  assert.equal(api.me(), null)
})

test('区分微信云权限、环境、超时和未知错误，绝不回显微信返回原文', async t => {
  let problem
  const { api } = mock(t, () => { throw problem })
  wx.getAccountInfoSync = () => ({ miniProgram: { envVersion: 'develop' } })
  for (const [errCode, detail, expected] of [
    [85088, '', /85088.*账号中心/],
    ['85088', '', /85088.*账号中心/],
    [-1, 'cloud.callContainer:fail errCode: 85088', /85088.*账号中心/],
    [-1, 'no qbase privilege', /85088.*账号中心/],
    [-601034, '没有权限，请先开通云托管', /云托管调用权限.*-601034/],
    [-1, 'errCode: -601034', /-601034.*AnyService/],
    [-1, 'errCode: -501000 | errMsg: Path access permission error', /无法访问云环境.*-501000/],
    [-1, 'request:fail timeout', /超时/],
    [-1, 'request:fail', /无法连接云服务（-1）/],
    ['private-string', 'unknown', /无法连接云服务/]
  ]) {
    problem = { errCode, errMsg: detail + ' private-string' }
    await assert.rejects(api.get('/health'), e => expected.test(e.message) && !e.message.includes('private-string'))
  }
  wx.getAccountInfoSync = () => ({ miniProgram: { envVersion: 'release' } })
  problem = { errCode: 85088, errMsg: 'private-string' }
  await assert.rejects(api.login(), e => /85088.*联系管理员/.test(e.message) && !/账号中心|private-string/.test(e.message))
  assert.equal(api.me(), null)
})

test('配置不完整时拒绝发出请求', async t => {
  const { api, calls } = mock(t, () => ok({}), {})
  await assert.rejects(api.login(), /云服务配置/)
  assert.equal(calls.length, 0)
})

test('失效会话清空，旧请求不能覆盖重新登录的用户', async t => {
  let resume
  const { api, redirects, calls } = mock(t, ({ path }) => {
    if (path.endsWith('/login')) return ok({ token: 'token_b', user })
    if (path.endsWith('/care')) return new Promise(done => { resume = done })
    if (path.endsWith('/logout')) return ok({ ok: true })
    return { ...ok({ error: '会话过期' }), header: { 'X-Cloudbase-Upstream-Status-Code': '401' } }
  })
  await api.login()
  const pending = api.get('/care')
  await assert.rejects(api.get('/records'), /会话过期/)
  assert.equal(api.me(), null)
  assert.deepEqual(redirects, ['/pages/login/index'])
  await api.login()
  resume(ok({ user: { id: 'previous' } }))
  await assert.rejects(pending, /登录状态已更改/)
  assert.deepEqual(api.me(), user)
  await api.logout()
  assert.equal(calls.at(-1).header['X-Health-Session'], 'token_b')
  assert.equal(api.me(), null)
})

test('5 MiB 照片上传为 14 个有序分块，最后提交记录，拒绝超限文件', async t => {
  const { api, files, calls } = mock(t, ({ path }) => {
    if (path.endsWith('/login')) return ok({ token: 'token', user })
    if (path.endsWith('/records')) return ok({ id: '1', hasPhoto: true })
    return ok({ ok: true })
  })
  await api.login()
  const data = Buffer.alloc(5 * 1024 * 1024)
  for (let i = 0; i < data.length; i += 1) data[i] = i % 251
  files.set(photo, data)
  assert.equal((await api.createRecord(record, photo)).hasPhoto, true)
  const parts = calls.slice(1, -1)
  const id = calls.at(-1).data.uploadId
  assert.match(id, /^[0-9a-f]{32}$/)
  assert.deepEqual(calls.at(-1).data, { ...record, uploadId: id })
  assert.equal(parts.length, 14)
  for (const [index, req] of parts.entries()) {
    assert.equal(req.path, '/api/v1/photo-parts')
    assert.equal(req.method, 'POST')
    assert.equal(req.header['X-Health-Session'], 'token')
    assert.deepEqual(req.data, {
      index, total: 14, uploadId: id, chunk: data.subarray(index * partSize, (index + 1) * partSize).toString('base64')
    })
  }
  files.set(photo, Buffer.alloc(data.length + 1))
  await assert.rejects(api.createRecord(record, photo), /5 MB/)
  assert.equal(calls.length, 16)
})

test('上传中途失败不会创建记录，切换账号时旧分块不复用新会话', async t => {
  let resume
  const { api, files, calls } = mock(t, ({ path }) => {
    if (path.endsWith('/login')) return ok({ token: 'token', user })
    if (path.endsWith('/logout')) return ok({ ok: true })
    return calls.length === 2 ? ok({ ok: false }) : new Promise(done => { resume = done })
  })
  await api.login()
  files.set(photo, Buffer.alloc(partSize + 1))
  await assert.rejects(api.createRecord(record, photo), /上传失败/)
  const pending = api.createRecord(record, photo)
  await new Promise(resolve => setImmediate(resolve))
  await api.logout()
  await api.login()
  resume(ok({ ok: true }))
  await assert.rejects(pending, /登录状态已更改/)
  assert.equal(calls.filter(r => r.path.endsWith('/photo-parts')).length, 2)
  assert.ok(!calls.some(r => r.path.endsWith('/records')))
})

test('预览逐块请求，私有副本按时清除，退出、解绑、注销立刻清除', async t => {
  const data = Buffer.alloc(partSize + 11, 117)
  const { api, files, calls } = mock(t, ({ path }) => {
    if (path.endsWith('/login')) return ok({ token: 'token', user })
    if (!path.includes('/photo-parts/')) return ok({ ok: true })
    const index = Number(path.split('/').at(-1))
    return ok({ total: 2, chunk: data.subarray(index * partSize, (index + 1) * partSize).toString('base64') })
  })
  const unrelated = root + '/other.jpg'
  const expired = root + '/xinan-preview-' + 'a'.repeat(32) + '.jpg'
  files.set(unrelated, Buffer.alloc(1))
  files.set(expired, Buffer.alloc(1))
  await api.login()
  assert.ok(!files.has(expired))
  const first = await api.photo('r/1')
  assert.match(first, /^wxfile:\/\/usr\/xinan-preview-[0-9a-f]{32}\.jpg$/)
  assert.deepEqual(files.get(first), data)
  assert.deepEqual(calls.slice(1).map(c => c.path), [
    '/api/v1/records/r%2F1/photo-parts/0', '/api/v1/records/r%2F1/photo-parts/1'
  ])
  t.mock.timers.tick(60000)
  assert.ok(!files.has(first))
  for (const action of ['/links/1/unbind', '/records/1/delete', '/account/delete', '/logout']) {
    await api.login()
    const path = await api.photo('1')
    if (action === '/logout') await api.logout()
    else await api.post(action)
    assert.ok(!files.has(path))
  }
  assert.ok(files.has(unrelated))
})

test('中途失去访问权限、分块损坏或写入失败时不保留照片', async t => {
  const chunk = Buffer.alloc(partSize).toString('base64')
  const { api, files, fs } = mock(t, ({ path }) => {
    if (path.endsWith('/login')) return ok({ token: 'token', user })
    if (path.endsWith('/0')) return ok({ chunk, total: 2 })
    return { statusCode: 403, data: { error: '无权查看照片' } }
  })
  await api.login()
  await assert.rejects(api.photo('id'), /无权查看/)
  wx.cloud.callContainer = async () => ok({ chunk, total: 15 })
  await assert.rejects(api.photo('id'), /分块数量/)
  wx.cloud.callContainer = async () => ok({ chunk: '!!', total: 1 })
  await assert.rejects(api.photo('id'), /分块格式/)
  wx.cloud.callContainer = async () => ok({ chunk, total: 1 })
  fs.writeFile = ({ filePath, fail }) => { files.set(filePath, Buffer.alloc(1)); fail() }
  await assert.rejects(api.photo('id'), /无法预览/)
  assert.equal(files.size, 0)
})

test('保留原 HTTPS 登录、Authorization 会话头和上传下载路径', async t => {
  const { api, calls } = mock(t, () => ok({}), null)
  wx.login = ({ success }) => success({ code: 'login-code' })
  wx.request = options => {
    assert.equal(options.url, config.base + '/login')
    assert.deepEqual(options.data, { code: 'login-code' })
    options.success(ok({ token: 'token', user }))
  }
  wx.uploadFile = options => {
    assert.equal(options.header.Authorization, 'Bearer token')
    assert.equal(options.name, 'photo')
    assert.equal(options.filePath, photo)
    assert.deepEqual(JSON.parse(options.formData.record), record)
    options.success(ok('{"id":"r1"}'))
  }
  wx.downloadFile = options => {
    assert.equal(options.header.Authorization, 'Bearer token')
    assert.equal(options.url, config.base + '/records/r1/photo')
    options.success({ statusCode: 200, tempFilePath: photo })
  }
  await api.login()
  const saved = await api.createRecord(record, photo)
  assert.equal(await api.photo(saved.id), photo)
  assert.equal(calls.length, 0)
})

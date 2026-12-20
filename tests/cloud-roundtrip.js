// Launched by backend/test_cloud_client.py. Only the WeChat runtime and gateway are simulated.
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { readFileSync } = require('node:fs')
const config = require('../miniprogram/config')
const [, , port, step, doctorCode, samplePath] = process.argv
const { TCB_ENV, TCB_SERVICE, WX_APPID, TCB_ORIGIN_PASSWORD } = process.env
assert.match(port, /^\d+$/)
assert.equal(TCB_ENV, 'test-abc123')
config.anyservice = { env: TCB_ENV, service: TCB_SERVICE }
config.demo = false
const responses = []
let identity = 'doctor'

async function callContainer({ config, path, method, header, data }) {
  assert.ok(path.startsWith('/api/v1/'))
  assert.equal(config.env, TCB_ENV)
  assert.equal(header['X-WX-SERVICE'], 'tcbanyservice')
  assert.equal(header['X-AnyService-Name'], TCB_SERVICE)
  assert.equal(header.Authorization, undefined)
  assert.equal(header['X-AnyService-Authorization'], undefined)
  if (path === '/api/v1/login') {
    assert.deepEqual(data, {})
    assert.equal(header['X-Health-Session'], undefined)
  } else {
    assert.ok(header['X-Health-Session'])
  }
  const res = await fetch('http://127.0.0.1:' + port + path, {
    method, redirect: 'error', body: JSON.stringify(data),
    headers: {
      ...header,
      'X-WX-APPID': WX_APPID,
      'X-WX-OPENID': 'o' + identity.padEnd(27, '0'),
      'X-WX-ENV': TCB_ENV,
      'X-AnyService-Authorization': 'Basic ' + Buffer.from('xinan:' + TCB_ORIGIN_PASSWORD).toString('base64')
    }
  })
  responses.push({ path, status: res.status })
  assert.equal(res.headers.get('cache-control'), 'no-store')
  return { statusCode: res.status, data: await res.json() }
}

const root = 'wxfile://usr'
const files = new Map()
const fs = {
  getFileInfo({ filePath, success }) { success({ size: files.get(filePath).length }) },
  readFile({ filePath, position, length, encoding, success }) {
    success({ data: files.get(filePath).subarray(position, position + length).toString(encoding) })
  },
  writeFile({ filePath, data, encoding, success }) {
    assert.ok(filePath.startsWith(root + '/'))
    files.set(filePath, Buffer.from(data, encoding))
    success()
  },
  readdirSync(dir) {
    return [...files.keys()].filter(key => key.startsWith(dir + '/')).map(key => key.slice(dir.length + 1))
  },
  unlinkSync(name) { files.delete(name) }
}
global.wx = {
  cloud: { callContainer }, env: { USER_DATA_PATH: root }, getFileSystemManager: () => fs,
  getRandomValues: ({ length, success }) => success({ randomValues: randomBytes(length) })
}
const api = require('../miniprogram/lib/api')

async function denied(request) {
  const before = responses.length
  await assert.rejects(request)
  assert.equal(responses.length, before + 1)
  assert.equal(responses.at(-1).status, 403)
}

async function exercise() {
  identity = 'patient'
  assert.equal(await api.login(), null)
  const patient = await api.register({ name: '示例患者', role: 'patient', consent: true })
  const basics = { height: 164.5, birthYear: 1964, sex: '女' }
  assert.deepEqual(await api.get('/basics'), {})
  assert.deepEqual(await api.post('/basics', basics), basics)
  assert.deepEqual(await api.get('/basics'), basics)
  assert.deepEqual((await api.get('/care')).user, patient)
  const weight = await api.createRecord({
    type: 'weight', recordedAt: '2025-07-04 07:03', data: { weight: 61.25 }, note: '晨起'
  })
  assert.deepEqual(weight.data, { weight: 61.25 })
  assert.equal(weight.note, '晨起')
  const doctor = await api.get('/doctors/' + doctorCode)
  await api.post('/links', { consent: true, doctorId: doctor.id, code: doctor.code })
  const link = '/links/' + (await api.get('/care')).links[0].id
  const source = 'wxfile://tmp/medicine.jpg'
  files.set(source, readFileSync(samplePath))
  const record = await api.createRecord({
    type: 'medicine', recordedAt: '2025-07-01 08:15', data: { dose: 0.5, unit: '片', category: '降压' }
  }, source)
  assert.equal(record.hasPhoto, true)
  const renalData = { creatinine: 83.5, egfr: 76.3, uricAcid: 310 }
  const renal = await api.createRecord({
    type: 'renal', recordedAt: '2025-07-03 08:15', data: renalData, note: '复查'
  })
  assert.deepEqual(renal.data, renalData)
  assert.equal(renal.note, '复查')
  assert.ok(responses.filter(row => row.path.endsWith('/photo-parts')).length > 1)
  const preview = await api.photo(record.id)
  const jpeg = files.get(preview)
  assert.ok(responses.filter(row => row.path.includes('/photo-parts/')).length > 1)
  assert.equal(jpeg.readUInt16BE(0), 0xffd8)
  assert.equal(jpeg.readUInt16BE(jpeg.length - 2), 0xffd9)
  assert.ok(!jpeg.includes('private test caption'))
  await api.logout()
  assert.ok(!files.has(preview))

  identity = 'doctor'
  assert.deepEqual(await api.login(), doctor)
  const records = '/records?patientId=' + patient.id + '&offset=0&limit=100'
  const info = '/basics?patientId=' + patient.id
  await denied(() => api.get(info))
  await denied(() => api.get(records))
  await denied(() => api.photo(record.id))
  await api.post(link + '/approve')
  assert.deepEqual(await api.get(info), basics)
  await denied(() => api.post(info, {}))
  assert.deepEqual(await api.get(records), [weight, renal, record])
  const copy = await api.photo(record.id)
  assert.deepEqual(files.get(copy), jpeg)
  await api.post(link + '/unbind')
  assert.ok(!files.has(copy))
  await denied(() => api.get(info))
  await denied(() => api.get(records))
  await denied(() => api.photo(record.id))
  await api.logout()

  identity = 'patient'
  assert.deepEqual(await api.login(), patient)
  assert.deepEqual(await api.get('/basics'), basics)
  assert.deepEqual(await api.post('/basics', {}), {})
  assert.deepEqual(await api.get('/basics'), {})
  assert.deepEqual((await api.get('/records'))[0], weight)
  assert.deepEqual(files.get(await api.photo(record.id)), jpeg)
  await api.post('/account/delete')
  assert.equal(api.me(), null)
  assert.deepEqual([...files.keys()], [source])
}

async function run() {
  assert.equal(api.demo, false)
  if (step === 'enroll-doctor') {
    assert.equal(await api.login(), null)
    const doctor = await api.register({ name: '示例医生', role: 'doctor', clinic: '测试医院', consent: true })
    assert.equal(doctor.verified, false)
    await api.logout()
    return
  }
  assert.equal(step, 'exercise')
  await exercise()
}

// After logout cleanup is verified the one-minute preview expiry timers need not keep Node alive.
const schedule = global.setTimeout
global.setTimeout = (fn, delay, ...args) => {
  const timer = schedule(fn, delay, ...args)
  return delay === 60000 ? timer.unref() : timer
}
run().catch(err => { console.error(err); process.exitCode = 1 })

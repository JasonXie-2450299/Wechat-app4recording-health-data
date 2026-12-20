/* Run by backend/test_client.py. Simulates only the WeChat transport and login code. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const config = require('../miniprogram/config')
config.anyservice = null
config.base = 'https://test.invalid/api/v1'
const api = require('../miniprogram/lib/remote')
const [, , port, code] = process.argv
let identity = 'patient'
const transport = async options => {
  assert.ok(options.url.startsWith(config.base))
  const url = options.url.replace('https://test.invalid', 'http://127.0.0.1:' + port)
  const headers = options.header
  const params = { method: options.method || 'GET', headers }
  if (options.filePath) {
    params.method = 'POST'
    const data = new FormData()
    data.append('record', options.formData.record)
    data.append(options.name, new Blob([fs.readFileSync(options.filePath)]), 'example.png')
    params.body = data
  } else if (options.data) {
    params.body = JSON.stringify(options.data)
    headers['Content-Type'] = 'application/json'
  }
  const res = await fetch(url, params)
  if (res.headers.get('content-type') === 'image/jpeg') {
    assert.equal((await res.bytes())[0], 255)
    options.success({ statusCode: res.status, tempFilePath: 'local://image' })
  } else {
    options.success({ statusCode: res.status, data: options.filePath ? await res.text() : await res.json() })
  }
}
global.wx = { request: transport, downloadFile: transport, uploadFile: transport,
  login: ({ success }) => success({ code: identity }) }

async function run() {
  assert.equal(await api.login(), null)
  const p = await api.register({ name: '虚构患者', role: 'patient', consent: true })
  const doctor = await api.get('/doctors/' + code)
  await assert.rejects(api.post('/links', { code, consent: true, doctorId: 'stale' }))
  await api.post('/links', { code, consent: true, doctorId: doctor.id })
  const link = '/links/' + (await api.get('/care')).links[0].id
  const record = await api.createRecord({ type: 'medicine', recordedAt: '2025-05-20 09:00',
    data: { dose: 0.5, unit: '片' } }, 'miniprogram/assets/medicine.png')
  assert.ok(record.hasPhoto)
  await api.logout()
  identity = 'doctor'
  assert.equal((await api.login()).id, doctor.id)
  await assert.rejects(api.photo(record.id))
  await api.post(link + '/approve')
  const rows = await api.get('/records?patientId=' + p.id)
  assert.equal(rows[0].data.dose, 0.5)
  assert.equal(await api.photo(record.id), 'local://image')
  await api.post(link + '/unbind')
  await assert.rejects(api.photo(record.id))
  await api.logout()
  assert.equal(api.me(), null)
}
run().catch(error => { console.error(error); process.exitCode = 1 })

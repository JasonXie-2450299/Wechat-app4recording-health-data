const test = require('node:test')
const assert = require('node:assert/strict')

function start(userId) {
  const modulePath = require.resolve('../miniprogram/lib/demo')
  delete require.cache[modulePath]
  const api = require(modulePath)
  if (userId) api.switchUser(userId)
  return api
}

const recordedAt = '2025-01-02 07:30'
const medicine = { type: 'medicine', data: { dose: 0.5, unit: '片', category: '降压' }, recordedAt }
const photoPath = 'wxfile://tmp/example.jpg'

test('演示从未登录开始，注册需明确同意，退出保留本次进程的数据', async () => {
  const api = start()
  assert.equal(await api.login(), null)
  await assert.rejects(api.get('/care'), /登录/)
  await assert.rejects(api.register({ name: '甲', role: 'patient' }), /同意/)
  await assert.rejects(api.register({ name: '乙', role: 'doctor', consent: true }), /医院/)
  const user = await api.register({ name: ' 甲 ', role: 'patient', consent: true })
  assert.equal(user.name, '甲')
  assert.equal(api.me().id, user.id)
  await api.createRecord(medicine, photoPath)
  await api.logout()
  await assert.rejects(api.get('/records'))
  assert.equal(api.me(), null)
  const doctor = await api.register({ name: '乙', clinic: '示例医院', role: 'doctor', consent: true })
  assert.equal(doctor.verified, true)
  assert.match(doctor.code, /^\d{6}$/)
  assert.equal(doctor.qaEnabled, false)
  api.accounts()[0].role = 'doctor'
  assert.equal(api.switchUser('p1').role, 'patient')
  api.switchUser(user.id)
  assert.equal((await api.get('/records')).length, 1)
  assert.deepEqual(await api.get('/doctors/' + doctor.code), doctor)
  assert.equal(start().accounts().length, 5)
})

test('同意、撤回、拒绝与重新申请都要校验身份和申请状态', async () => {
  const api = start('p3')
  const apply = async () => {
    await api.post('/links', { code: '123456', doctorId: 'd1', consent: true })
    return (await api.get('/care')).links[0].id
  }
  await assert.rejects(api.get('/doctors/111111'))
  await assert.rejects(api.post('/links', { code: '123456' }))
  const first = await apply()
  await assert.rejects(apply())
  await assert.rejects(api.post('/links/' + first + '/approve'))
  await api.post('/links/' + first + '/cancel')
  const second = await apply()
  api.switchUser('d1')
  await assert.rejects(api.post('/links/' + first + '/approve'))
  await assert.rejects(api.get('/records?patientId=p3'))
  await assert.rejects(api.get('/links/' + second + '/questions'))
  await api.post('/links/' + second + '/reject')
  api.switchUser('p3')
  const third = await apply()
  api.switchUser('d2')
  await assert.rejects(api.post('/links/' + third + '/approve'))
  api.switchUser('d1')
  await api.post('/links/' + third + '/approve')
  await assert.rejects(api.post('/links/' + third + '/reject'))
  assert.deepEqual(await api.get('/records?patientId=p3'), [])
  api.switchUser('p3')
  await api.post('/links/' + third + '/unbind')
  assert.deepEqual((await api.get('/care')).links, [])
})

test('医生关闭提问后仍能回复旧问题且仅可回复一次', async () => {
  const api = start('p1')
  const link = (await api.get('/care')).links[0]
  const route = '/links/' + link.id + '/questions'
  await assert.rejects(api.post('/qa', { enabled: false }))
  await assert.rejects(api.post(route, { text: '问'.repeat(501) }))
  await api.post(route, { text: '想确认复诊时间' })
  const question = (await api.get(route)).questions[0]
  const reply = '/questions/' + question.id + '/answer'
  await assert.rejects(api.post(reply, { text: '患者不能回答' }))
  api.switchUser('d2')
  await assert.rejects(api.post(reply, { text: '其他医生不能回答' }))
  api.switchUser('d1')
  await api.post('/qa', { enabled: false })
  assert.equal(api.me().qaEnabled, false)
  assert.equal((await api.get(route)).link.unanswered, link.unanswered + 1)
  api.switchUser('p1')
  await assert.rejects(api.post(route, { text: '不能再提问' }), /开放/)
  api.switchUser('d1')
  await api.post(reply, { text: '请按预约时间就诊。' })
  await assert.rejects(api.post(reply, { text: '不能重复回复' }))
  api.switchUser('p1')
  const { questions, link: updated } = await api.get(route)
  assert.equal(questions[0].answer, '请按预约时间就诊。')
  assert.equal(updated.unanswered, link.unanswered)
  assert.equal(updated.questionCount, link.questionCount + 1)
})

test('药盒照片仅本人和已绑定医生可见，解绑后立即失效，重绑时使用新会话', async () => {
  const api = start('p1')
  const link = (await api.get('/care')).links[0]
  const record = await api.createRecord(medicine, photoPath)
  assert.equal(record.hasPhoto, true)
  assert.equal(record.recordedAt, recordedAt)
  assert.equal(await api.photo(record.id), photoPath)
  const remove = '/records/' + record.id + '/delete'
  for (const account of ['p2', 'd2']) {
    api.switchUser(account)
    await assert.rejects(api.photo(record.id))
    await assert.rejects(api.get('/records?patientId=p1'))
    await assert.rejects(api.post(remove))
  }
  api.switchUser('d1')
  assert.equal(await api.photo(record.id), photoPath)
  assert.ok((await api.get('/records?patientId=p1')).some(item => item.id === record.id))
  await assert.rejects(api.post(remove))
  await assert.rejects(api.createRecord(medicine, photoPath))
  await api.post('/links/' + link.id + '/unbind')
  await assert.rejects(api.photo(record.id))
  await assert.rejects(api.get('/records?patientId=p1'))
  api.switchUser('p1')
  await api.post('/links', { code: '123456', doctorId: 'd1', consent: true })
  const newId = (await api.get('/care')).links[0].id
  assert.notEqual(link.id, newId)
  api.switchUser('d1')
  await api.post('/links/' + newId + '/approve')
  assert.deepEqual((await api.get('/links/' + newId + '/questions')).questions, [])
  await assert.rejects(api.get('/links/' + link.id + '/questions'))
  api.switchUser('p1')
  await api.post(remove)
  api.switchUser('d1')
  await assert.rejects(api.photo(record.id))
})

test('肾功能按化验单记录，不混用单位或自动补数，兼容零值与小数', async () => {
  const api = start('p3')
  const { makeRecord, describe } = require('../miniprogram/pages/entry/metrics')
  const renal = values => makeRecord('renal', values, recordedAt, false)
  for (const values of [{}, { egfr: '' }, { uricAcid: 'NaN' }, { creatinine: '-1' }, { egfr: '100000' }]) {
    assert.throws(() => renal(values))
  }
  const one = renal({ creatinine: '82.5', uricAcid: '', note: '复查' })
  assert.deepEqual(one.data, { creatinine: 82.5 })
  assert.equal(describe(one), '血肌酐 82.5 μmol/L')
  const all = renal({ creatinine: '82.5', egfr: '76.3', uricAcid: '0' })
  assert.equal(describe(all), '血肌酐 82.5 μmol/L · eGFR 76.3 mL/min/1.73m² · 尿酸 0 μmol/L')
  const saved = await api.createRecord(all)
  assert.deepEqual(saved.data, all.data)
  assert.deepEqual(await api.get('/records'), [saved])
})

test('其他记录校验、照片单独留档、排序分页与返回值隔离', async () => {
  const api = start('p3')
  const add = (type, data, photo) => api.createRecord({ type, data, recordedAt }, photo)
  await assert.rejects(add('pressure', { sys: 80, dia: 110 }))
  await assert.rejects(add('glucose', { value: 5.5 }))
  await assert.rejects(add('lipid', {}))
  await assert.rejects(add('medicine', {}))
  await assert.rejects(add('symptom', { change: '未知' }))
  await assert.rejects(api.createRecord({ ...medicine, recordedAt: '2025-02-30 08:00' }, photoPath))
  const first = await add('medicine', {}, photoPath)
  await add('pressure', { sys: 125, dia: 75, pulse: 75 })
  await add('lipid', { ldl: 2.5 })
  for (const period of ['空腹', '餐后', '睡前']) await add('glucose', { value: 5.6, period })
  for (let i = 0; i < 96; i++) await add('symptom', { change: '改善' })
  const page = await api.get('/records')
  assert.equal(page.length, 100)
  page[0].data.change = '加重'
  assert.equal((await api.get('/records?limit=1'))[0].data.change, '改善')
  const tail = await api.get('/records?offset=100&limit=100')
  assert.equal(tail.length, 2)
  assert.equal(tail[1].id, first.id)
  const latest = await api.createRecord({ ...medicine, recordedAt: '2025-02-01 14:30' }, photoPath)
  await add('symptom', { change: '无变化' })
  assert.equal((await api.get('/records'))[0].id, latest.id)
})

test('注销删除本人的绑定及问答，医生注销保留患者记录', async () => {
  const api = start('d1')
  const link = (await api.get('/care')).links.find(item => item.patient.id === 'p1')
  await api.post('/account/delete')
  assert.equal(api.me(), null)
  assert.throws(() => api.switchUser('d1'))
  api.switchUser('p1')
  assert.deepEqual((await api.get('/care')).links, [])
  await assert.rejects(api.get('/links/' + link.id + '/questions'))
  assert.ok((await api.get('/records')).length > 0)
  await api.post('/links', { code: '654321', doctorId: 'd2', consent: true })
  await api.post('/account/delete')
  api.switchUser('d2')
  assert.deepEqual((await api.get('/care')).links, [])
  assert.throws(() => api.switchUser('p1'))
})

test('基本信息每项选填，更新整体替换，可清空，非法输入不覆盖旧值', async () => {
  const api = start('p3')
  const year = Number(require('../miniprogram/pages/entry/metrics').beijingTime().slice(0, 4))
  const read = () => api.get('/basics')
  const write = value => api.post('/basics', value)
  assert.deepEqual(await read(), {})
  const fields = { height: 172.5, birthYear: 1967, sex: '男' }
  const saved = await write(fields)
  assert.deepEqual(saved, fields)
  saved.height = 999
  fields.sex = '女'
  for (const invalid of [
    null, [], 'x', { patientId: 'p1' }, { height: null }, { height: '170' },
    { height: 0 }, { height: 300.1 }, { height: NaN }, { height: Infinity },
    { birthYear: '1967' }, { birthYear: 1967.5 }, { birthYear: 1899 },
    { birthYear: year + 1 }, { sex: '' }, { sex: '未知' }, { sex: ['女'] }
  ]) await assert.rejects(write(invalid))
  assert.deepEqual(await read(), { height: 172.5, birthYear: 1967, sex: '男' })
  for (const value of [{ height: 300 }, { birthYear: 1900 }, { birthYear: year }, { sex: '女' }, {}]) {
    assert.deepEqual(await write(value), value)
    assert.deepEqual(await read(), value)
  }
})

test('基本信息不随登录、申请或问答泄露，医生只能在绑定期间读取', async () => {
  const api = start()
  await assert.rejects(api.get('/basics'))
  await assert.rejects(api.post('/basics', {}))
  const patient = api.switchUser('p1')
  const expected = { height: 160, birthYear: 1962, sex: '女' }
  assert.deepEqual(await api.get('/basics'), expected)
  const care = await api.get('/care')
  const id = care.links[0].id
  for (const response of [
    patient, api.accounts(), api.me(), await api.login(), care,
    await api.get('/links/' + id + '/questions'), await api.get('/records')
  ]) assert.doesNotMatch(JSON.stringify(response), /"(height|birthYear|sex|basics)":/)
  api.switchUser('p2')
  await assert.rejects(api.get('/basics?patientId=p1'))
  await api.post('/basics', { sex: '男' })
  api.switchUser('d2')
  await assert.rejects(api.get('/basics?patientId=p1'))
  api.switchUser('d1')
  await assert.rejects(api.get('/basics'))
  await assert.rejects(api.get('/basics?patientId=p2'))
  await assert.rejects(api.post('/basics', {}))
  await assert.rejects(api.post('/basics?patientId=p1', {}))
  assert.doesNotMatch(JSON.stringify(await api.get('/care')), /"(height|birthYear|sex|basics)":/)
  const shared = await api.get('/basics?patientId=p1')
  assert.deepEqual(shared, expected)
  shared.sex = '男'
  assert.deepEqual(await api.get('/basics?patientId=p1'), expected)
  await api.post('/links/' + id + '/unbind')
  await assert.rejects(api.get('/basics?patientId=p1'))
  api.switchUser('p1')
  assert.deepEqual(await api.get('/basics'), expected)
})

test('体重有五条独立演示记录，新增值须为大于零且不超过 1000 的数字', async () => {
  const api = start('p1')
  const seeded = (await api.get('/records')).filter(record => record.type === 'weight')
  assert.equal(seeded.length, 5)
  assert.equal(new Set(seeded.map(row => row.recordedAt)).size, 5)
  assert.deepEqual(seeded[0].data, { weight: 60.8 })
  api.switchUser('p3')
  const add = (data, photo) => api.createRecord({ type: 'weight', data, recordedAt }, photo)
  for (const weight of [null, '65', NaN, Infinity, -1, 0, 1000.1]) {
    await assert.rejects(add({ weight }))
  }
  await assert.rejects(add({ weight: 60, height: 168 }))
  await assert.rejects(add({ weight: 60 }, photoPath))
  for (const weight of [60.25, 1000]) assert.deepEqual((await add({ weight })).data, { weight })
  assert.deepEqual(await api.get('/basics'), {})
})

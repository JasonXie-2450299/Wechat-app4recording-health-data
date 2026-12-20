// 仅供体验。数据只保留在本次小程序进程中，照片使用选择器返回的临时路径。
const { makeRecord, beijingTime, units, categories } = require('../pages/entry/metrics')

const users = [
  patient('p1', '林阿姨'),
  patient('p2', '周伯伯'),
  patient('p3', '陈女士'),
  doctor('d1', '李医生', '安和医院 · 心内科', '123456', true),
  doctor('d2', '赵医生', '清桐医院 · 心内科', '654321', false)
]
const links = []
const records = []
// 基本信息与账号分开保存，避免通过登录资料、绑定列表或问答携带。
const basics = new Map()
let current = null
let sequence = 0
let nextDoctorCode = 730000

function patient(id, name) {
  return { id, name, role: 'patient', code: null, clinic: '', verified: false, qaEnabled: false }
}

function doctor(id, name, clinic, code, qaEnabled) {
  return { id, name, role: 'doctor', code, clinic, verified: true, qaEnabled }
}

function nextId() { return String(++sequence) }
function copy(value) { return JSON.parse(JSON.stringify(value)) }
function check(condition, message) {
  if (!condition) throw new Error(message)
}

function now(daysAgo = 0) {
  return beijingTime(-daysAgo)
}

function field(value, max, label, required = false) {
  const text = typeof value === 'string' ? value.trim() : ''
  check(!required || text, '请填写' + label)
  check(text.length <= max, label + '最多 ' + max + ' 字')
  return text
}

function accounts() { return copy(users) }
function me() { return copy(current) }
async function login() { return me() }
function logout() { current = null }

function switchUser(id) {
  const user = users.find(item => item.id === id)
  check(user, '没有找到这个体验账号')
  current = user
  return me()
}

async function register({ role, name, clinic, consent }) {
  check(consent === true, '请先阅读并同意隐私保护指引')
  check(role === 'patient' || role === 'doctor', '请选择注册身份')
  name = field(name, 30, '称呼', true)
  const user = role === 'patient'
    ? patient(nextId(), name)
    : doctor(nextId(), name, field(clinic, 80, '医院和科室', true), String(++nextDoctorCode), false)
  users.push(user)
  return switchUser(user.id)
}

function requireRole(role) {
  check(current, '请先登录')
  check(!role || current.role === role, '当前身份无法进行此操作')
}

function findDoctor(code) {
  requireRole('patient')
  const user = users.find(item => item.role === 'doctor' && item.verified && item.code === code)
  check(user, '未找到已核验的医生，请检查医生码')
  return user
}

function isParticipant(link) {
  return link.patient === current || link.doctor === current
}

function requireLink(id, status) {
  const link = links.find(item => item.id === id && isParticipant(item))
  check(link && link.status === status, '绑定状态已变化，请返回刷新')
  return link
}

function linkView({ id, status, doctor, patient, createdAt, questions }) {
  return {
    id, status, doctor, patient, createdAt,
    unanswered: questions.filter(q => !q.answer).length,
    questionCount: questions.length
  }
}

function canRead(patientId) {
  if (current.role === 'patient') return current.id === patientId
  return links.some(item => item.status === 'active' &&
    item.doctor === current && item.patient.id === patientId)
}

// 微信小程序的运行环境不依赖浏览器 URLSearchParams。
function queryParams(query) {
  const params = {}
  for (const pair of query.split('&')) {
    const [key, value] = pair.split('=')
    if (['patientId', 'limit', 'offset'].includes(key)) params[key] = decodeURIComponent(value || '')
  }
  return params
}

function saveBasics(data) {
  requireRole('patient')
  check(data && typeof data === 'object' && !Array.isArray(data), '请检查基本信息')
  const result = {}
  for (const key of Object.keys(data)) {
    const value = data[key]
    if (key === 'height') {
      check(Number.isFinite(value) && value > 0 && value <= 300, '身高须大于 0 且不超过 300 厘米')
    } else if (key === 'birthYear') {
      const year = Number(now().slice(0, 4))
      check(Number.isInteger(value) && value >= 1900 && value <= year, '出生年须在 1900 至 ' + year + ' 年之间')
    } else if (key === 'sex') {
      check(value === '男' || value === '女', '请选择性别或留空')
    } else {
      throw new Error('不支持的基本信息字段')
    }
    result[key] = value
  }
  basics.set(current.id, result)
  return copy(result)
}

function recordPage(query) {
  const { patientId = current.id, offset = '0', limit = '100' } = queryParams(query)
  check(canRead(patientId), '您没有查看这些记录的权限')
  check(/^\d+$/.test(offset) && /^\d+$/.test(limit) && +limit >= 1 && +limit <= 100, '分页参数有误')
  return copy(records.filter(row => row.patientId === patientId)
    .slice(+offset, +offset + +limit).map(row => row.record))
}

async function get(path) {
  requireRole()
  const [route, query = ''] = path.split('?')
  if (route === '/records') return recordPage(query)
  if (route === '/basics') {
    const { patientId = current.id } = queryParams(query)
    check(canRead(patientId), '您没有查看这些基本信息的权限')
    return copy(basics.get(patientId) || {})
  }
  if (route === '/care') return copy({ user: current, links: links.filter(isParticipant).map(linkView) })
  const code = route.match(/^\/doctors\/(\d{6})$/)
  if (code) return copy(findDoctor(code[1]))
  const questions = route.match(/^\/links\/([^/]+)\/questions$/)
  if (questions) {
    const link = requireLink(questions[1], 'active')
    return copy({ link: linkView(link), questions: link.questions })
  }
  throw new Error('没有找到请求的内容')
}

function updateLink(id, action, body) {
  const active = action === 'unbind' || action === 'questions'
  const link = requireLink(id, active ? 'active' : 'pending')
  if (action === 'questions') {
    requireRole('patient')
    check(link.doctor.qaEnabled, '医生暂未开放在线提问')
    const text = field(body.text, 500, '问题', true)
    link.questions.unshift({ id: nextId(), text, createdAt: now(), answer: null, answeredAt: null })
    return
  }
  if (action !== 'unbind') requireRole(action === 'cancel' ? 'patient' : 'doctor')
  if (action === 'approve') link.status = 'active'
  else links.splice(links.indexOf(link), 1)
}

function answer(id, text) {
  requireRole('doctor')
  const link = links.find(item => item.status === 'active' &&
    item.doctor === current && item.questions.some(q => q.id === id))
  check(link, '问题不存在或绑定已失效')
  const question = link.questions.find(q => q.id === id)
  check(!question.answer, '此问题已回复')
  question.answer = field(text, 500, '回复', true)
  question.answeredAt = now()
}

function deleteAccount() {
  basics.delete(current.id)
  for (let i = links.length - 1; i >= 0; i--) {
    if (isParticipant(links[i])) links.splice(i, 1)
  }
  for (let i = records.length - 1; i >= 0; i--) {
    if (records[i].patientId === current.id) records.splice(i, 1)
  }
  users.splice(users.indexOf(current), 1)
  logout()
}

async function post(path, body = {}) {
  requireRole()
  if (path === '/basics') return saveBasics(body)
  const link = path.match(/^\/links\/([^/]+)\/(approve|reject|cancel|unbind|questions)$/)
  const reply = path.match(/^\/questions\/([^/]+)\/answer$/)
  const remove = path.match(/^\/records\/([^/]+)\/delete$/)
  if (path === '/account/delete') {
    deleteAccount()
  } else if (path === '/links') {
    const doctor = findDoctor(body.code)
    check(body.consent === true, '请确认同意与医生共享记录')
    check(body.doctorId === doctor.id, '医生信息已变化，请重新查找并核对')
    check(!links.some(item => item.doctor === doctor && item.patient === current), '已申请或已绑定该医生')
    links.unshift({
      id: nextId(), doctor, patient: current, createdAt: now(), status: 'pending', questions: []
    })
  } else if (path === '/qa') {
    requireRole('doctor')
    check(typeof body.enabled === 'boolean', '请选择是否开放在线提问')
    current.qaEnabled = body.enabled
  } else if (link) {
    updateLink(link[1], link[2], body)
  } else if (reply) {
    answer(reply[1], body.text)
  } else if (remove) {
    requireRole('patient')
    const index = records.findIndex(row => row.patientId === current.id && row.record.id === remove[1])
    check(index >= 0, '记录不存在或无权删除')
    records.splice(index, 1)
  } else {
    throw new Error('没有找到请求的操作')
  }
  return { ok: true }
}

function addRecord(patientId, type, recordedAt, data, note = '', photoPath = '') {
  const record = { id: nextId(), type, recordedAt, data: copy(data), note, hasPhoto: !!photoPath }
  const index = records.findIndex(row => row.record.recordedAt <= recordedAt)
  records.splice(index < 0 ? records.length : index, 0, { patientId, record, photoPath })
  return copy(record)
}

async function createRecord({ type, recordedAt, data, note }, photoPath) {
  requireRole('patient')
  const date = new Date(String(recordedAt).replace(' ', 'T') + ':00Z')
  check(Number.isFinite(date.getTime()) && date.toISOString().slice(0, 16).replace('T', ' ') === recordedAt, '请检查记录日期和时间')
  check(data && typeof data === 'object', '请填写记录')
  if (type === 'weight') {
    check(!photoPath, '仅用药记录可附照片')
    check(Object.keys(data).length === 1 && Number.isFinite(data.weight), '请填写体重')
  }
  if (type === 'medicine') {
    field(data.name, 60, '药名')
    if (data.dose !== undefined || data.unit !== undefined) check(units.includes(data.unit), '请选择用药单位')
    if (data.category !== undefined) check(categories.includes(data.category), '请选择药物分类')
  }
  if (type === 'symptom') field(data.detail, 500, '症状描述')
  const values = Object.assign({}, data, { note: field(note, 500, '备注') })
  const record = makeRecord(type, values, recordedAt, !!photoPath)
  return addRecord(current.id, type, recordedAt, record.data, record.note, photoPath)
}

async function photo(recordId) {
  requireRole()
  const row = records.find(item => item.record.id === recordId)
  check(row && row.photoPath && canRead(row.patientId), '照片不存在或无权查看')
  return row.photoPath
}

function seed() {
  const [main, pending, , opened] = users
  basics.set(main.id, { height: 160, birthYear: 1962, sex: '女' })
  links.push({
    id: nextId(), doctor: opened, patient: pending, status: 'pending', createdAt: now(1), questions: []
  }, {
    id: nextId(), doctor: opened, patient: main, status: 'active', createdAt: now(9),
    questions: [
      { id: nextId(), text: '下次复诊可以直接给您看这里的记录吗？', createdAt: now(1), answer: null, answeredAt: null },
      { id: nextId(), text: '用药记录可以附药盒照片吗？', createdAt: now(4),
        answer: '可以，拍照时请遮住姓名和其他个人信息。', answeredAt: now(3) }
    ]
  })
  const today = now()
  for (let i = 7; i >= 0; i--) {
    const day = now(i).slice(0, 10)
    function put(time, type, data) {
      const stamp = day + ' ' + time
      if (stamp <= today) addRecord(main.id, type, stamp, data)
    }
    if (i >= 1 && i <= 5) put('07:00', 'weight', { weight: [60.8, 60.9, 60.7, 61.2, 61][i - 1] })
    put('07:10', 'pressure', { sys: [124, 127, 123, 126, 128, 125, 130, 128][i], dia: 76 + i % 4, pulse: 70 + i % 5 })
    put('07:15', 'glucose', { value: [5.5, 5.6, 5.4, 5.7, 5.9, 5.5, 5.8, 5.6][i], period: '空腹' })
    put('08:00', 'medicine', { name: '示例降压药', dose: 1, unit: '片', category: '降压' })
    if (i === 3) put('09:05', 'lipid', { tc: 4.6, tg: 1.3, ldl: 2.5, hdl: 1.4 })
    if (i === 6) put('09:15', 'renal', { creatinine: 82, egfr: 68.3, uricAcid: 345 })
    if (i === 3) put('09:15', 'renal', { creatinine: 79.5, egfr: 71, uricAcid: 323 })
    if (i === 2) put('10:00', 'glucose', { value: 7.3, period: '餐后' })
    if (i === 1) put('21:15', 'glucose', { value: 6.2, period: '睡前' })
    put('19:30', 'symptom', i > 1 ? { change: '改善', detail: '散步后的疲劳感减轻了。' } : { change: '无不适' })
  }
  addRecord(pending.id, 'pressure', now(1), { sys: 119, dia: 74, pulse: 72 })
}

seed()
module.exports = { me, login, register, logout, accounts, switchUser, get, post, createRecord, photo }

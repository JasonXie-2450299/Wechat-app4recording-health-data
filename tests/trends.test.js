const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const { runInNewContext } = require('node:vm')
const { summarize, trend, groupByDate } = require('../miniprogram/pages/history/report')
const historyPath = require.resolve('../miniprogram/pages/history/index')
const localRequire = createRequire(historyPath)
const event = dataset => ({ currentTarget: { dataset } })

function history(options = {}, api = {}, wx = {}) {
  let page
  runInNewContext(readFileSync(historyPath, 'utf8'), {
    require: name => name === '../../lib/api' ? api : localRequire(name), wx,
    Page(definition) {
      page = definition
      page.setData = patch => Object.assign(page.data, patch)
    }
  })
  page.onLoad(options)
  page.setData({ days: 0, large: true })
  return page
}

function records(type, values) {
  return values.map((data, i) => ({
    id: String(i), type, data, recordedAt: '2025-10-' + String(20 - i).padStart(2, '0') + ' 08:05'
  }))
}

function checkSegments(graph, low = false) {
  const lines = graph.lines.filter(line => line.low === low)
  const axis = low ? 'lowY' : 'y'
  assert.equal(lines.length, graph.points.length - 1)
  lines.forEach((line, i) => {
    const start = graph.points[i]
    const end = graph.points[i + 1]
    const radians = line.angle * Math.PI / 180
    assert.equal(line.x, start.x)
    assert.equal(line.y, start[axis])
    assert.ok(end.x > start.x)
    assert.ok(Math.abs(line.x + line.length * Math.cos(radians) - end.x) < 1e-6)
    assert.ok(Math.abs(line.y + line.length * Math.sin(radians) - end[axis]) < 1e-6)
  })
}

test('体重按记录先后连接两个实测点，明细和摘要保留小数、单位和日期', () => {
  const rows = records('weight', [{ weight: 63.25 }, { weight: 65.5 }])
  const graph = trend('weight', rows)
  assert.equal(graph.name, '体重')
  assert.equal(graph.unit, 'kg')
  assert.deepEqual(graph.points.map(point => point.value), [65.5, 63.25])
  assert.equal(graph.points[0].when, rows[1].recordedAt)
  assert.equal(graph.points[1].date, '10-20')
  assert.equal(graph.points[1].time, '08:05')
  assert.ok(graph.points.every(point => point.showTick && point.showLabel))
  assert.ok(graph.points[0].y < graph.points[1].y)
  checkSegments(graph)
  assert.deepEqual(summarize(rows), [{ label: '最近体重', value: '63.25 kg', date: '2025-10-20' }])
  assert.equal(groupByDate(rows)[0].items[0].value, '63.25 kg')
})

test('无数据不画图，单次只画一个点，连续等值保持水平，超长小数不截断', () => {
  assert.equal(trend('weight', []), null)
  assert.equal(trend('medicine', []), null)
  const rows = records('weight', Array(7).fill({ weight: 68.123456789 }))
  const single = trend('weight', [rows[0]])
  assert.equal(single.lines.length, 0)
  assert.equal(single.points.length, 1)
  assert.equal(single.points[0].x, 300)
  assert.equal(single.points[0].y, 150)
  const flat = trend('weight', rows)
  checkSegments(flat)
  assert.ok(flat.lines.every(line => line.angle === 0))
  assert.ok(flat.points.every(point => point.value === 68.123456789 && !point.showLabel))
  assert.ok(flat.points[0].showTick && flat.points[6].showTick)
})

test('血压双线只取最近七条，收缩压和舒张压在同一纵轴上，各线段精确接到下一读数', () => {
  const rows = records('pressure', Array.from({ length: 9 }, (_, i) => ({ sys: 120 + i, dia: 90 - 2 * i })))
  const graph = trend('pressure', rows)
  assert.equal(graph.unit, 'mmHg')
  assert.equal(graph.points.length, 7)
  assert.equal(graph.points[0].value, '126/78')
  assert.equal(graph.points[6].value, '120/90')
  assert.ok(graph.points.every(point => point.lowY > point.y && point.showLabel))
  assert.ok(graph.points.every(point => point.x >= graph.hitWidth / 2 && point.x <= 600 - graph.hitWidth / 2))
  assert.ok(graph.lines.every(line => line.low ? line.angle < 0 : line.angle > 0))
  checkSegments(graph)
  checkSegments(graph, true)
})

test('血糖可点选上次读数和时段，同一时间测量仍能单独选择，切换指标默认选最新记录', () => {
  const page = history({ type: 'glucose' })
  const glucose = records('glucose', [{ period: '餐后', value: 7.1 }, { period: '空腹', value: 5.3 }])
  glucose[1].recordedAt = glucose[0].recordedAt
  page.records = glucose.concat(records('lipid', [{ tg: 1.5 }, { hdl: 2 }, { tg: 2.2 }]))
  page.updateReport()
  checkSegments(page.data.graph)
  assert.equal(page.data.selectedIndex, 1)
  page.selectPoint(event({ index: '0' }))
  const point = page.data.graph.points[page.data.selectedIndex]
  assert.equal(point.period, '空腹')
  assert.equal(point.value, 5.3)
  page.setType(event({ type: 'lipid' }))
  assert.equal(page.data.selectedIndex, 1)
  assert.equal(page.data.graph.unit, 'mmol/L')
  assert.deepEqual(page.data.graph.points.map(item => item.value), [2.2, 1.5])
  checkSegments(page.data.graph)
})

test('全部筛选支持七类记录入口，单一分类直接新增，医生没有新增权限', () => {
  const urls = []
  const wx = { navigateTo: ({ url }) => urls.push(url) }
  const page = history({}, {}, wx)
  assert.equal(page.data.filters.length, 8)
  assert.equal(page.data.entryTypes.length, 7)
  for (const { key } of page.data.entryTypes) {
    page.add()
    assert.equal(page.data.showAdd, true)
    page.chooseEntry(event({ type: key }))
    assert.equal(page.data.showAdd, false)
    assert.equal(urls.pop(), '/pages/entry/index?type=' + key)
  }
  page.setType(event({ type: 'weight' }))
  page.add()
  assert.equal(urls.pop(), '/pages/entry/index?type=weight')
  const doctor = history({ patientId: 'p1' }, {}, wx)
  doctor.add()
  assert.equal(doctor.data.showAdd, false)
  doctor.chooseEntry(event({ type: 'weight' }))
  assert.equal(urls.length, 0)
})

test('医生先校验绑定再读取基本资料，绑定失效、记录读取失败或页面隐藏时均不留患者数据', async () => {
  const calls = []
  let bound = false
  let fail = false
  const page = history({ patientId: 'p1' }, { async get(path) {
    calls.push(path)
    if (path === '/care') return { links: [{ status: bound ? 'active' : 'pending', patient: { id: 'p1', name: '患者' } }] }
    if (path === '/basics?patientId=p1') return { sex: '女', birthYear: 1977, height: 165.5 }
    if (fail) throw new Error('无权读取')
    return records('weight', [{ weight: 55 }])
  } })
  await page.refresh()
  assert.deepEqual(calls, ['/care'])
  assert.match(page.data.error, /未绑定/)
  bound = true
  await page.refresh()
  assert.deepEqual(calls.slice(1), ['/care', '/basics?patientId=p1', '/records?offset=0&limit=100&patientId=p1'])
  assert.deepEqual([...page.data.basics], ['女', '1977 年出生', '身高 165.5 cm'])
  page.onHide()
  assert.equal(page.data.name, '')
  assert.equal(page.data.basics.length, 0)
  assert.equal(page.records.length, 0)
  fail = true
  await page.refresh()
  assert.equal(page.data.error, '无权读取')
  assert.equal(page.data.name, '')
  assert.equal(page.data.basics.length, 0)
  assert.equal(page.data.groups.length, 0)
})

test('隐藏页面后迟到的基本资料响应不会恢复患者信息或继续读取记录', async () => {
  let resolveBasics
  const calls = []
  const page = history({ patientId: 'p1' }, { get(path) {
    calls.push(path)
    if (path === '/care') return { links: [{ status: 'active', patient: { id: 'p1', name: '患者' } }] }
    return new Promise(resolve => { resolveBasics = resolve })
  } })
  const pending = page.refresh()
  await Promise.resolve()
  page.onHide()
  resolveBasics({ sex: '女' })
  await pending
  assert.deepEqual(calls, ['/care', '/basics?patientId=p1'])
  assert.equal(page.data.basics.length, 0)
  assert.equal(page.data.name, '')
})

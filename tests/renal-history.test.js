const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const { runInNewContext } = require('node:vm')
const { summarize, trend, metricOptions, groupByDate } = require('../miniprogram/pages/history/report')

const historyPath = require.resolve('../miniprogram/pages/history/index')
const localRequire = createRequire(historyPath)
const stamp = day => '2025-09-' + String(day).padStart(2, '0') + ' 09:30'
const renal = (day, data) => ({ id: String(day), recordedAt: stamp(day), type: 'renal', data, note: '' })
const rows = [
  renal(6, { egfr: 0 }), renal(5, { uricAcid: 320.7 }), renal(3, { creatinine: 70.25, egfr: 94.2 }),
  renal(1, { creatinine: 71.45, egfr: 96.1, uricAcid: 305 })
]

function history(api = {}) {
  let page
  runInNewContext(readFileSync(historyPath, 'utf8'), {
    require: name => name === '../../lib/api' ? api : localRequire(name),
    Page(definition) {
      page = definition
      page.setData = patch => Object.assign(page.data, patch)
    }
  })
  return page
}

function select(page, index, key = 'metricIndex') {
  page.setMetric({ currentTarget: { dataset: { key } }, detail: { value: String(index) } })
}

test('各项肾功能趋势只使用该指标的数值和单位，包括零值和小数', () => {
  for (const [key, unit, values] of [
    ['creatinine', 'μmol/L', [71.45, 70.25]],
    ['egfr', 'mL/min/1.73m²', [96.1, 94.2, 0]],
    ['uricAcid', 'μmol/L', [305, 320.7]]
  ]) {
    const graph = trend('renal', rows, key)
    assert.equal(graph.name, '肾功能')
    assert.equal(graph.unit, unit)
    assert.deepEqual(graph.points.map(point => point.value), values)
    assert.ok(graph.points.every(point => point.y >= 0 && point.y <= 300))
    assert.equal(graph.lines.length, values.length - 1)
  }
  assert.equal(trend('renal', rows, 'egfr').description, '估算肾小球滤过率')
  assert.equal(trend('renal', [rows[0]], 'egfr').points[0].value, 0)
  assert.equal(trend('renal', [rows[0]], 'uricAcid'), null)
  const sparse = Array.from({ length: 20 }, (_, i) =>
    renal(20 - i, i % 2 ? { egfr: 20 - i } : { creatinine: 88 }))
  assert.deepEqual(trend('renal', sparse, 'egfr').points.map(point => point.value), [7, 9, 11, 13, 15, 17, 19])
})

test('就诊摘要逐项附最近检查日期，缺少某项时不填零，明细保留完整化验单', () => {
  const expected = [
    { label: '最近血肌酐', value: '70.25 μmol/L', date: '2025-09-03' },
    { label: '最近 eGFR', value: '0 mL/min/1.73m²', date: '2025-09-06' },
    { label: '最近尿酸', value: '320.7 μmol/L', date: '2025-09-05' }
  ]
  assert.deepEqual(summarize(rows), expected)
  assert.deepEqual(summarize(rows.slice(0, 2)), expected.slice(1))
  assert.deepEqual(summarize([]), [])
  const groups = groupByDate(rows)
  assert.equal(groups[0].items[0].label, '肾功能')
  assert.equal(groups[0].items[0].value, 'eGFR 0 mL/min/1.73m²')
  assert.equal(groups[3].items[0].value, '血肌酐 71.45 μmol/L\neGFR 96.1 mL/min/1.73m²\n尿酸 305 μmol/L')
})

test('筛选器只列已有指标，按名称保留选择，项目消失后回到可用指标', () => {
  const page = history()
  page.onLoad({ type: 'renal' })
  assert.ok(page.data.filters.some(item => item.key === 'renal' && item.name === '肾功能'))
  page.records = rows
  page.updateReport()
  assert.deepEqual(page.data.metricOptions.map(option => option.name), ['血肌酐', 'eGFR', '尿酸'])
  select(page, 1)
  assert.equal(page.data.graph.unit, 'mL/min/1.73m²')
  assert.equal(page.data.total, rows.length)
  page.records = rows.slice(0, 2)
  page.updateReport()
  assert.equal(page.data.metricIndex, 0)
  assert.equal(page.data.graph.unit, 'mL/min/1.73m²')
  assert.deepEqual(page.data.metricOptions.map(option => option.name), ['eGFR', '尿酸'])
  select(page, 1)
  assert.equal(page.data.graph.unit, 'μmol/L')
  assert.equal(page.data.graph.points[0].value, 320.7)
  page.records = [rows[0]]
  page.updateReport()
  assert.equal(page.data.metricIndex, 0)
  assert.equal(page.data.graph.unit, 'mL/min/1.73m²')
  assert.equal(page.data.graph.points[0].value, 0)
  page.records = []
  page.updateReport()
  assert.deepEqual(page.data.metricOptions, [])
  assert.equal(page.data.graph, null)
})

test('已绑定医生和患者共用趋势与摘要，失去绑定后清空视图', async () => {
  let bound = true
  const api = { async get(path) {
    if (path === '/care') return { links: bound ? [{ status: 'active', patient: { id: 'p1', name: '示例' } }] : [] }
    if (path === '/basics?patientId=p1') return { height: 165 }
    assert.match(path, /^\/records\?offset=0&limit=100(&patientId=p1)?$/)
    return rows
  } }
  for (const patientId of ['', 'p1']) {
    const page = history(api)
    page.onLoad({ patientId })
    page.setData({ days: 0, large: true })
    await page.refresh()
    assert.equal(page.data.readOnly, !!patientId)
    assert.deepEqual([...page.data.basics], patientId ? ['身高 165 cm'] : [])
    assert.deepEqual(page.data.summary, summarize(rows))
    page.setType({ currentTarget: { dataset: { type: 'renal' } } })
    select(page, 1)
    assert.deepEqual(structuredClone(page.data.graph), trend('renal', rows, 'egfr'))
    if (patientId) {
      bound = false
      await page.refresh()
      assert.match(page.data.error, /未绑定/)
      assert.equal(page.data.graph, null)
      assert.equal(page.data.groups.length, 0)
      assert.equal(page.data.summary.length, 0)
      assert.equal(page.data.metricOptions.length, 0)
      assert.equal(page.data.basics.length, 0)
    }
  }
})

test('血脂部分检测项及血糖时段筛选、双血压趋势维持原单位', () => {
  const page = history()
  page.onLoad({ type: 'lipid' })
  page.records = [
    { id: '1', type: 'lipid', data: { tg: 1.8 }, recordedAt: stamp(5) },
    { id: '2', type: 'lipid', data: { ldl: 2.4 }, recordedAt: stamp(4) },
    { id: '3', type: 'pressure', data: { sys: 125, dia: 81 }, recordedAt: stamp(3) },
    { id: '4', type: 'glucose', data: { value: 6.5, period: '餐后' }, recordedAt: stamp(2) },
    { id: '5', type: 'glucose', data: { value: 5.3, period: '空腹' }, recordedAt: stamp(1) }
  ]
  page.updateReport()
  assert.deepEqual(page.data.metricOptions.map(option => option.name), ['TG', 'LDL-C'])
  select(page, 1)
  assert.equal(page.data.graph.unit, 'mmol/L')
  assert.equal(page.data.graph.points[0].value, 2.4)
  page.setType({ currentTarget: { dataset: { type: 'pressure' } } })
  assert.equal(page.data.graph.unit, 'mmHg')
  assert.equal(page.data.graph.points[0].value, '125/81')
  assert.equal(page.data.graph.points[0].secondary, 81)
  page.setType({ currentTarget: { dataset: { type: 'glucose' } } })
  select(page, 1, 'periodIndex')
  assert.equal(page.data.graph.unit, 'mmol/L')
  assert.deepEqual(page.data.graph.points.map(point => point.value), [5.3])
  assert.deepEqual(metricOptions('glucose', page.records), [])
})

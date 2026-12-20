const { periods, changes, fields, describe, names } = require('../entry/metrics')

function mean(rows, key) {
  const sum = rows.reduce((total, row) => total + row.data[key], 0)
  return Math.round(sum / rows.length)
}

function renalLabel(field) {
  return field.key === 'egfr' ? field.short : field.label
}

function metricOptions(type, records) {
  if (type !== 'renal' && type !== 'lipid') return []
  return fields[type]
    .filter(field => records.some(row => row.data[field.key] != null))
    .map(field => ({ key: field.key, name: type === 'renal' ? renalLabel(field) : field.short }))
}

function summarize(records) {
  const summary = []
  const rowsOf = type => records.filter(row => row.type === type)
  function add(label, value) { summary.push({ label, value }) }
  const pressure = rowsOf('pressure')
  if (pressure.length) {
    add('平均血压', mean(pressure, 'sys') + '/' + mean(pressure, 'dia') + ' mmHg（' + pressure.length + ' 次）')
  }
  const glucose = rowsOf('glucose')
  periods.forEach(period => {
    const values = glucose.filter(row => row.data.period === period).map(row => row.data.value)
    if (!values.length) return
    const low = values.reduce((a, b) => Math.min(a, b))
    const high = values.reduce((a, b) => Math.max(a, b))
    const range = low === high ? low : low + ' – ' + high
    add(period + '血糖', range + ' mmol/L（' + values.length + ' 次）')
  })
  const lipid = rowsOf('lipid')[0]
  if (lipid) add('最近血脂', describe(lipid))
  // 接口按时间倒序返回。同一次化验可能只测部分项目，每个指标独立取最近一次。
  const renal = rowsOf('renal')
  fields.renal.forEach(field => {
    const latest = renal.find(row => row.data[field.key] != null)
    if (latest) summary.push({
      label: '最近' + (field.key === 'egfr' ? ' ' : '') + renalLabel(field),
      value: latest.data[field.key] + ' ' + field.unit,
      date: latest.recordedAt.slice(0, 10)
    })
  })
  const medicine = rowsOf('medicine')
  if (medicine.length) {
    const names = [...new Set(medicine.map(row => row.data.name).filter(Boolean))]
    const labels = names.slice(0, 3).join('、') + (names.length > 3 ? ' 等' : '')
    add('用药记录', medicine.length + ' 条' + (labels ? ' · ' + labels : ''))
  }
  const symptoms = rowsOf('symptom')
  if (symptoms.length) {
    const counts = changes.map(change => {
      const count = symptoms.filter(row => row.data.change === change).length
      return count ? change + ' ' + count + ' 次' : ''
    })
    add('症状变化', counts.filter(Boolean).join('、'))
  }
  return summary
}

function trend(type, records, key) {
  if (!fields[type]) return null
  const pressure = type === 'pressure'
  const metric = pressure ? 'sys' : type === 'glucose' ? 'value' : key
  const field = fields[type].find(item => item.key === metric)
  if (!field) return null
  const recent = records.filter(row => row.data[metric] != null).slice(0, 7).reverse()
  if (!recent.length) return null
  const max = Math.max(1, ...recent.map(row => row.data[metric]))
  const bars = recent.map(({ id, recordedAt, data }) => ({
    id, when: recordedAt.slice(5), period: data.period || '',
    value: pressure ? data.sys + '/' + data.dia : data[metric],
    width: Math.round(data[metric] / max * 100),
    secondary: pressure ? Math.round(data.dia / max * 100) : 0
  }))
  return { bars, name: names[type], unit: field.unit, description: metric === 'egfr' ? field.label : '' }
}

function groupByDate(records) {
  const groups = []
  records.forEach(record => {
    const date = record.recordedAt.slice(0, 10)
    let current = groups[groups.length - 1]
    if (!current || current.date !== date) {
      current = { date, items: [] }
      groups.push(current)
    }
    current.items.push({
      id: record.id, type: record.type, label: names[record.type],
      time: record.recordedAt.slice(11),
      value: record.type === 'renal' ? fields.renal.filter(field => record.data[field.key] != null)
        .map(field => renalLabel(field) + ' ' + record.data[field.key] + ' ' + field.unit).join('\n') : describe(record),
      detail: record.data.detail || '',
      note: record.note, hasPhoto: record.hasPhoto
    })
  })
  return groups
}

module.exports = { summarize, trend, metricOptions, groupByDate }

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
  const weight = rowsOf('weight')[0]
  if (weight) summary.push({
    label: '最近体重', value: describe(weight), date: weight.recordedAt.slice(0, 10)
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

// 坐标与样式共用 600 × 300 rpx 的绘图区。按记录次序等距排布，同一时刻的多条结果仍可单独点选。
function segment(a, b, low) {
  const y = low ? a.lowY : a.y
  const dx = b.x - a.x
  const dy = (low ? b.lowY : b.y) - y
  return {
    id: a.id + (low ? '-low' : '-main'), low, x: a.x, y,
    length: Math.sqrt(dx * dx + dy * dy),
    angle: Math.atan2(dy, dx) * 180 / Math.PI
  }
}

function trend(type, records, key) {
  if (!fields[type]) return null
  const pressure = type === 'pressure'
  const metric = type === 'renal' || type === 'lipid' ? key : fields[type][0].key
  const field = fields[type].find(item => item.key === metric)
  if (!field) return null
  const recent = records.filter(row => row.type === type && row.data[metric] != null).slice(0, 7).reverse()
  if (!recent.length) return null
  // 血压双线共用纵轴。给变化较小的数据保留上下空白，数值相同时居中画水平线。
  const min = Math.min(...recent.map(row => row.data[pressure ? 'dia' : metric]))
  const max = Math.max(...recent.map(row => row.data[metric]))
  const span = Math.max(max - min, { pressure: 20, renal: 5, weight: 2 }[type] || 1)
  const toY = value => Math.round(150 - (value - (min + max) / 2) * 172 / span)
  const count = recent.length
  const inset = count === 1 ? 300 : count <= 4 ? 68 : 48
  const step = count === 1 ? 0 : (600 - 2 * inset) / (count - 1)
  const points = recent.map(({ id, recordedAt, data }, index) => {
    const primary = data[metric]
    // 超出相邻点间距的长小数完整显示在图下读数区，避免挤压或舍入原始读数。
    const labelWidth = String(primary).replace('.', '').length * 19 + 14
    return {
      id, when: recordedAt, date: recordedAt.slice(5, 10), time: recordedAt.slice(11), period: data.period || '',
      primary, secondary: pressure ? data.dia : null,
      value: pressure ? data.sys + '/' + data.dia : primary,
      x: Math.round(inset + step * index), y: toY(primary), lowY: pressure ? toY(data.dia) : null,
      showLabel: labelWidth <= Math.min(step || 600, inset * 2),
      showTick: count <= 5 || index === 0 || index === count - 1 || (index % 2 === 0 && index < count - 2)
    }
  })
  const lines = []
  for (let i = 1; i < points.length; i++) {
    lines.push(segment(points[i - 1], points[i], false))
    if (pressure) lines.push(segment(points[i - 1], points[i], true))
  }
  return {
    points, lines, hitWidth: Math.min(2 * inset, Math.floor(step) || 600),
    name: names[type], unit: field.unit, description: metric === 'egfr' ? field.label : ''
  }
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

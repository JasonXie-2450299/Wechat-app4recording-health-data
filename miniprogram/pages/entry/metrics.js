const names = { pressure: '血压', glucose: '血糖', lipid: '血脂', renal: '肾功能', weight: '体重', medicine: '用药', symptom: '症状' }
const types = Object.keys(names)
const periods = ['空腹', '餐后', '睡前', '其他']
const changes = ['无不适', '新出现', '改善', '无变化', '加重']
const categories = ['降压', '降糖', '调脂', '其他']
const units = ['片', '粒', '毫升', '袋', '支', '毫克', '单位', '次']
const fields = {
  pressure: [
    { key: 'sys', label: '收缩压（高压）', unit: 'mmHg', min: 30, max: 350 },
    { key: 'dia', label: '舒张压（低压）', unit: 'mmHg', min: 10, max: 250 },
    { key: 'pulse', label: '心率', unit: '次/分', min: 20, max: 300, optional: true }
  ],
  glucose: [{ key: 'value', label: '血糖', unit: 'mmol/L', min: 0.1, max: 100 }],
  weight: [{ key: 'weight', label: '体重', unit: 'kg', min: 0, max: 1000, positive: true }],
  lipid: [
    { key: 'tc', label: '总胆固醇', short: 'TC' },
    { key: 'tg', label: '甘油三酯', short: 'TG' },
    { key: 'ldl', label: '低密度脂蛋白胆固醇', short: 'LDL-C' },
    { key: 'hdl', label: '高密度脂蛋白胆固醇', short: 'HDL-C' }
  ].map(field => Object.assign(field, { unit: 'mmol/L', min: 0, max: 100, optional: true })),
  renal: [
    { key: 'creatinine', label: '血肌酐', short: 'SCr', unit: 'μmol/L' },
    { key: 'egfr', label: '估算肾小球滤过率', short: 'eGFR', unit: 'mL/min/1.73m²' },
    { key: 'uricAcid', label: '尿酸', short: 'SUA', unit: 'μmol/L' }
  ].map(field => Object.assign(field, { min: 0, max: 99999, optional: true }))
}

function beijingTime(offsetDays = 0) {
  const date = new Date(Date.now() + (offsetDays * 24 + 8) * 3600000)
  return date.toISOString().slice(0, 16).replace('T', ' ')
}

function numeric(value, field, integer = false) {
  const pattern = integer ? /^\d+$/ : /^(?:\d+\.?\d*|\.\d+)$/
  const number = Number(value)
  if (!pattern.test(value) || number < field.min || number > field.max || (field.positive && number === 0)) {
    if (field.positive) throw new Error('请填写大于 0 且不超过 ' + field.max + ' ' + field.unit + ' 的' + field.label)
    throw new Error(field.label + '请填 ' + field.min + ' 至 ' + field.max + ' 的' + (integer ? '整数' : '数值'))
  }
  return number
}

function makeRecord(type, values, recordedAt, hasPhoto) {
  if (recordedAt > beijingTime()) throw new Error('记录时间不能晚于当前时间，请检查日期和时间')
  const data = {}
  if (fields[type]) {
    if (type === 'glucose') {
      if (!periods.includes(values.period)) throw new Error('请先选择血糖测量时段')
      data.period = values.period
    }
    fields[type].forEach(field => {
      const value = values[field.key]
      if (value === '' || value == null) {
        if (field.optional) return
        throw new Error('请填写' + field.label)
      }
      data[field.key] = numeric(value, field, type === 'pressure')
    })
    if (type === 'pressure' && data.sys <= data.dia) throw new Error('请核对数值，收缩压应大于舒张压')
    if (type === 'lipid' && !Object.keys(data).length) throw new Error('请至少填写一项血脂结果')
    if (type === 'renal' && !Object.keys(data).length) throw new Error('请至少填写一项肾功能检查结果')
  } else if (type === 'medicine') {
    const name = (values.name || '').trim()
    if (!name && !hasPhoto) throw new Error('拍一张药盒照片，或填写药名')
    if (name) data.name = name
    if (values.dose != null && values.dose !== '') {
      data.dose = numeric(values.dose, { label: '用药量', min: 0.01, max: 9999 })
      data.unit = values.unit || '片'
    }
    if (values.category) data.category = values.category
  } else if (type === 'symptom') {
    if (!changes.includes(values.change)) throw new Error('请选择症状变化')
    data.change = values.change
    const detail = (values.detail || '').trim()
    if (detail) data.detail = detail
  } else {
    throw new Error('请重新选择记录类型')
  }
  return { type, recordedAt, data, note: (values.note || '').trim() }
}

function describe({ type, data }) {
  if (type === 'renal') {
    return fields.renal.filter(field => data[field.key] != null)
      .map(field => (field.key === 'egfr' ? field.short : field.label) + ' ' + data[field.key] + ' ' + field.unit)
      .join(' · ')
  }
  if (type === 'pressure') return data.sys + '/' + data.dia + ' mmHg' + (data.pulse ? ' · ' + data.pulse + ' 次/分' : '')
  if (type === 'glucose') return data.period + ' ' + data.value + ' mmol/L'
  if (type === 'weight') return data.weight + ' kg'
  if (type === 'lipid') {
    const present = fields.lipid.filter(field => data[field.key] != null)
    return present.map(field => field.short + ' ' + data[field.key]).join(' · ') + ' mmol/L'
  }
  if (type === 'medicine') {
    return [data.category, data.name || '药品照片', data.dose ? data.dose + ' ' + data.unit : ''].filter(Boolean).join(' · ')
  }
  return data.change
}

module.exports = { names, types, periods, changes, categories, units, fields, beijingTime, makeRecord, describe }

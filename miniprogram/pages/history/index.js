const api = require('../../lib/api')
const { types, names, periods, beijingTime } = require('../entry/metrics')
const { summarize, trend, metricOptions, groupByDate } = require('./report')

const ranges = [{ days: 7, name: '近 7 天' }, { days: 30, name: '近 30 天' }, { days: 0, name: '全部时间' }]
const filters = [{ key: 'all', name: '全部' }].concat(types.map(key => ({ key, name: names[key] })))
const batchSize = 100
const pageSize = 20

function alertError(err) {
  wx.showModal({ title: '操作未完成', content: err.message || '请稍后重试', showCancel: false, confirmColor: '#126c60' })
}

function patientBasics({ sex, birthYear, height }) {
  const details = []
  if (sex) details.push(sex)
  if (birthYear) details.push(birthYear + ' 年出生')
  if (height) details.push('身高 ' + height + ' cm')
  return details
}

Page({
  data: {
    large: false, readOnly: false, name: '', loading: true, error: '', ranges, filters, days: 30, type: 'all',
    basics: [], entryTypes: filters.slice(1), showAdd: false, selectedIndex: 0,
    periodOptions: ['全部时段'].concat(periods), periodIndex: 0, metricOptions: [], metricIndex: 0,
    summary: [], graph: null, groups: [], total: 0, page: 1, pageCount: 1
  },

  onLoad(options) {
    this.loadId = 0
    this.records = []
    this.patientId = options.patientId || ''
    this.setData({
      readOnly: !!this.patientId,
      type: types.includes(options.type) ? options.type : 'all'
    })
  },

  onShow() {
    const user = api.me()
    if (!user) return wx.reLaunch({ url: '/pages/login/index' })
    if (user.role === 'doctor' && !this.patientId) return wx.reLaunch({ url: '/pages/care/index' })
    if (user.role === 'patient' && this.patientId) return wx.reLaunch({ url: '/pages/home/index' })
    this.setData({ large: getApp().globalData.large })
    this.refresh()
  },

  onHide() {
    // 离开后丢弃病历视图，再次进入时从服务端重新核实权限。
    this.loadId++
    this.clearReport()
  },
  clearReport(error = '') {
    this.records = []
    this.setData({
      groups: [], graph: null, summary: [], metricOptions: [], total: 0, name: '', basics: [],
      showAdd: false, selectedIndex: 0, loading: !error, error
    })
  },
  onUnload() { this.loadId++ },
  onPullDownRefresh() { this.refresh().finally(() => wx.stopPullDownRefresh()) },

  async refresh() {
    const requestId = ++this.loadId
    const { days } = this.data
    const cutoff = days ? beijingTime(1 - days).slice(0, 10) : ''
    const patient = this.patientId ? '&patientId=' + encodeURIComponent(this.patientId) : ''
    this.clearReport()
    try {
      // 页面路径中只传 ID，姓名取自当前医生获准查看的关联。
      if (this.patientId) {
        const { links } = await api.get('/care')
        if (requestId !== this.loadId) return
        const active = links.find(link => link.status === 'active' && link.patient.id === this.patientId)
        if (!active) throw new Error('当前未绑定该患者，无法查看记录')
        const basics = await api.get('/basics?patientId=' + encodeURIComponent(this.patientId))
        if (requestId !== this.loadId) return
        this.setData({ name: active.patient.name, basics: patientBasics(basics) })
      }
      // 接口按记录时间倒序。读到所选日期之前即停止，避免只按首屏求均值。
      for (let offset = 0; ; offset += batchSize) {
        const batch = await api.get('/records?offset=' + offset + '&limit=' + batchSize + patient)
        if (requestId !== this.loadId) return
        this.records.push(...batch.filter(row => row.recordedAt >= cutoff))
        if (batch.length < batchSize || batch[batch.length - 1].recordedAt < cutoff) break
      }
      this.updateReport()
    } catch (err) {
      if (requestId !== this.loadId) return
      this.clearReport(err.message || '记录加载失败')
    }
  },

  updateReport() {
    const { type, periodOptions, periodIndex } = this.data
    let rows = type === 'all' ? this.records : this.records.filter(row => row.type === type)
    if (type === 'glucose' && periodIndex) rows = rows.filter(row => row.data.period === periodOptions[periodIndex])
    const options = metricOptions(type, rows)
    // 数据范围变化后，同一指标可能换了下标，也可能已不在结果内。
    const index = Math.max(0, options.findIndex(item => item.key === this.metricKey))
    this.metricKey = options.length ? options[index].key : ''
    const graph = trend(type, rows, this.metricKey)
    const pageCount = Math.max(1, Math.ceil(rows.length / pageSize))
    const page = Math.min(this.data.page, pageCount)
    const groups = groupByDate(rows.slice((page - 1) * pageSize, page * pageSize))
    this.setData({
      groups, page, pageCount, total: rows.length, graph, metricOptions: options, metricIndex: index, loading: false,
      selectedIndex: graph ? graph.points.length - 1 : 0, summary: graph ? [] : summarize(rows)
    })
  },

  setRange(event) {
    const days = Number(event.currentTarget.dataset.days)
    if (days === this.data.days) return
    this.setData({ days, page: 1, periodIndex: 0 })
    this.refresh()
  },

  setType(event) {
    this.metricKey = ''
    this.setData({ type: event.currentTarget.dataset.type, page: 1, periodIndex: 0 })
    if (!this.data.loading && !this.data.error) this.updateReport()
  },

  setMetric(event) {
    const index = Number(event.detail.value)
    if (event.currentTarget.dataset.key === 'metricIndex') {
      const selected = this.data.metricOptions[index]
      if (!selected) return
      this.metricKey = selected.key
    } else {
      this.setData({ periodIndex: index })
    }
    this.setData({ page: 1 })
    this.updateReport()
  },

  selectPoint(event) {
    const index = Number(event.currentTarget.dataset.index)
    if (this.data.graph && this.data.graph.points[index]) this.setData({ selectedIndex: index })
  },

  changePage(event) {
    this.setData({ page: this.data.page + Number(event.currentTarget.dataset.step) })
    this.updateReport()
    wx.pageScrollTo({ selector: '#details', duration: 200 })
  },

  add() {
    if (this.data.readOnly) return
    if (this.data.type === 'all') return this.setData({ showAdd: true })
    this.openEntry(this.data.type)
  },

  closeAdd() { this.setData({ showAdd: false }) },

  chooseEntry(event) {
    this.closeAdd()
    this.openEntry(event.currentTarget.dataset.type)
  },

  openEntry(type) {
    if (!this.data.readOnly && types.includes(type)) wx.navigateTo({ url: '/pages/entry/index?type=' + type })
  },

  async viewPhoto(event) {
    if (this.viewing) return
    const requestId = this.loadId
    this.viewing = true
    wx.showLoading({ title: '读取照片' })
    try {
      const path = await api.photo(event.currentTarget.dataset.id)
      if (this.loadId === requestId) wx.previewImage({ urls: [path] })
    } catch (err) {
      if (this.loadId === requestId) alertError(err)
    } finally {
      this.viewing = false
      wx.hideLoading()
    }
  },

  remove(event) {
    if (this.data.readOnly || this.removing) return
    const { id, label } = event.currentTarget.dataset
    const requestId = this.loadId
    wx.showModal({
      title: '删除这条' + label + '记录？', content: '删除后无法恢复，附带的照片也将一并删除。',
      confirmText: '删除', confirmColor: '#ab433b',
      success: async ({ confirm }) => {
        if (!confirm || this.removing || this.loadId !== requestId) return
        this.removing = true
        try {
          await api.post('/records/' + encodeURIComponent(id) + '/delete')
          if (this.loadId === requestId) {
            wx.showToast({ title: '已删除' })
            await this.refresh()
          }
        } catch (err) {
          if (this.loadId === requestId) alertError(err)
        } finally { this.removing = false }
      }
    })
  }
})

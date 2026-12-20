const api = require('../../lib/api')
const { names, types, beijingTime, describe } = require('../entry/metrics')
Page({
  data: { demo: api.demo, name: '', date: '', large: false, count: 0, recent: [], loading: true,
    error: '', actions: types.map(key => ({ key, name: names[key] })) },
  onShow() {
    const user = api.me()
    if (!user) return wx.reLaunch({ url: '/pages/login/index' })
    if (user.role !== 'patient') return getApp().enter(user)
    this.setData({ name: user.name, large: getApp().globalData.large })
    this.refresh()
  },
  onPullDownRefresh() { this.refresh().finally(() => wx.stopPullDownRefresh()) },
  async refresh() {
    const today = beijingTime().slice(0, 10)
    const weekday = '日一二三四五六'[new Date(today + 'T00:00:00Z').getUTCDay()]
    const date = Number(today.slice(5, 7)) + '月' + Number(today.slice(-2)) + '日  星期' + weekday
    this.setData({ loading: true, error: '', date })
    try {
      const rows = await api.get('/records?limit=100')
      const count = rows.filter(r => r.recordedAt.startsWith(today)).length
      const recent = rows.slice(0, 5).map(row => ({
        id: row.id, type: row.type, name: names[row.type], description: describe(row),
        when: row.recordedAt.startsWith(today) ? row.recordedAt.slice(-5) : row.recordedAt.slice(5,10)
      }))
      this.setData({ count: count === 100 ? '100+' : count, recent })
    } catch (e) { this.setData({ error: e.message, recent: [] }) }
    finally { this.setData({ loading: false }) }
  },
  entry(e) { wx.navigateTo({ url: '/pages/entry/index?type=' + e.currentTarget.dataset.type }) },
  editBasics() { wx.navigateTo({ url: '/pages/profile/index?editBasics=1' }) },
  history(e) {
    const type = e.currentTarget.dataset.type || 'all'
    wx.reLaunch({ url: '/pages/history/index?type=' + type })
  },
  zoom() {
    getApp().setLarge(!this.data.large)
    wx.reLaunch({ url: '/pages/home/index' })
  }
})

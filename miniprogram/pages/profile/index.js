const api = require('../../lib/api')
const config = require('../../config')
const { beijingTime } = require('../entry/metrics')

function editable(basics) {
  return {
    height: String(basics.height || ''),
    birthYear: String(basics.birthYear || ''),
    sex: basics.sex || '不填'
  }
}

function basicsPayload(draft) {
  const result = {}
  const height = draft.height.trim()
  const year = draft.birthYear.trim()
  if (height) {
    if (!/^(?:\d+\.?\d*|\.\d+)$/.test(height) || +height <= 0 || +height > 300) {
      throw new Error('身高须大于 0 且不超过 300 厘米')
    }
    result.height = Number(height)
  }
  if (year) {
    const current = Number(beijingTime().slice(0, 4))
    if (!/^\d{4}$/.test(year) || +year < 1900 || +year > current) {
      throw new Error('出生年请填 1900 至 ' + current + ' 之间的四位年份')
    }
    result.birthYear = Number(year)
  }
  if (draft.sex !== '不填') result.sex = draft.sex
  return result
}

Page({
  data: {
    large: false, demo: api.demo, user: null, busy: false, contact: config.contact, voice: config.voice,
    basics: null, draft: null, basicsError: '', sexes: ['男', '女', '不填']
  },
  onLoad(options) {
    this.editOnReady = options.editBasics === '1'
  },
  onShow() {
    const user = api.me()
    if (!user) return wx.reLaunch({ url: '/pages/login/index' })
    if (this.data.user && this.data.user.id !== user.id) {
      this.setData({ basics: null, draft: null, basicsError: '' })
    }
    this.setData({ user, large: getApp().globalData.large })
    if (user.role === 'doctor') api.get('/care').then(({ user }) => this.setData({ user })).catch(() => {})
    else if (!this.data.draft) this.loadBasics()
  },
  async loadBasics() {
    const owner = this.data.user.id
    const attempt = this.requestId = (this.requestId || 0) + 1
    this.setData({ basics: null, basicsError: '' })
    try {
      const basics = await api.get('/basics')
      if (this.requestId !== attempt || (api.me() || {}).id !== owner) return
      this.setData({ basics, draft: this.editOnReady ? editable(basics) : null })
      this.editOnReady = false
    } catch (e) {
      if (this.requestId === attempt) this.setData({ basicsError: e.message })
    }
  },
  editBasics() {
    this.setData({ draft: editable(this.data.basics), basicsError: '' })
  },
  updateBasics(e) {
    const { key, sex } = e.currentTarget.dataset
    if (sex) this.setData({ 'draft.sex': sex, basicsError: '' })
    else this.setData({ ['draft.' + key]: e.detail.value, basicsError: '' })
  },
  clearBasics() {
    this.setData({ draft: editable({}), basicsError: '' })
  },
  cancelBasics() {
    this.setData({ draft: null, basicsError: '' })
  },
  async saveBasics() {
    const { busy, draft, user } = this.data
    if (busy || !draft || user.role !== 'patient' || (api.me() || {}).id !== user.id) return
    this.setData({ busy: true, basicsError: '' })
    try {
      const basics = await api.post('/basics', basicsPayload(draft))
      if ((api.me() || {}).id !== user.id) return
      this.setData({ basics, draft: null })
      wx.showToast({ title: '基本信息已保存', icon: 'none' })
    } catch (e) {
      this.setData({ basicsError: e.message })
    } finally {
      this.setData({ busy: false })
    }
  },
  resize(e) {
    getApp().setLarge(e.detail.value)
    if (this.data.draft) return this.setData({ large: e.detail.value })
    wx.reLaunch({ url: '/pages/profile/index' })
  },
  help() { wx.navigateTo({ url: '/pages/privacy/index' }) },
  async leave() {
    if (this.data.busy) return
    this.setData({ busy: true })
    try { await api.logout() } catch (_) { /* 登录凭证已在本机清除 */ }
    wx.reLaunch({ url: '/pages/login/index' })
  },
  remove() {
    if (this.data.busy) return
    wx.showModal({
      title: '确定注销账号？',
      content: '这会删除账号资料、个人健康记录及照片、所有绑定和相关问答，无法恢复。其他人的健康记录不受影响。',
      confirmText: '注销账号', confirmColor: '#b64939',
      success: async res => {
        if (!res.confirm) return
        this.setData({ busy: true })
        try {
          await api.post('/account/delete')
          wx.reLaunch({ url: '/pages/login/index' })
        } catch (e) { wx.showModal({ title: '注销失败', content: e.message, showCancel: false }) }
        finally { this.setData({ busy: false }) }
      }
    })
  }
})

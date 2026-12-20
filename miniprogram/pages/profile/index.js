const api = require('../../lib/api')
const config = require('../../config')
Page({
  data: { large: false, demo: api.demo, user: null, busy: false, contact: config.contact, voice: config.voice },
  onShow() {
    const user = api.me()
    if (!user) return wx.reLaunch({ url: '/pages/login/index' })
    this.setData({ user, large: getApp().globalData.large })
    if (user.role === 'doctor') api.get('/care').then(({ user }) => this.setData({ user })).catch(() => {})
  },
  resize(e) {
    getApp().setLarge(e.detail.value)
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

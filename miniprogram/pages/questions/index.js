const api = require('../../lib/api')

function notice(title) {
  wx.showToast({ title, icon: 'none' })
}

Page({
  data: {
    large: false, loading: true, error: '', sending: false, doctor: false,
    link: null, questions: [], draft: '', replying: '', unanswered: 0, filter: false
  },

  onLoad(options) {
    this.owner = (api.me() || {}).id
    this.path = '/links/' + encodeURIComponent(options.id) + '/questions'
  },

  onShow() {
    if (!this.owner || this.owner !== (api.me() || {}).id) return wx.reLaunch({ url: '/pages/login/index' })
    this.setData({ large: getApp().globalData.large })
    this.reload()
  },

  onPullDownRefresh() {
    this.reload().finally(() => wx.stopPullDownRefresh())
  },

  async reload() {
    const attempt = this.requestId = (this.requestId || 0) + 1
    this.setData({ loading: true, error: '' })
    try {
      const { link, questions } = await api.get(this.path)
      if (attempt !== this.requestId) return
      const doctor = api.me().role === 'doctor'
      const unanswered = questions.filter(q => !q.answer)
      const replying = unanswered.some(q => q.id === this.data.replying) ? this.data.replying : ''
      const keepDraft = doctor ? !!replying : link.doctor.qaEnabled
      this.setData({
        link, questions, doctor, loading: false, replying,
        unanswered: unanswered.length, filter: !!unanswered.length && this.data.filter,
        draft: keepDraft ? this.data.draft : ''
      })
    } catch (err) {
      if (attempt !== this.requestId) return
      this.setData({
        loading: false, error: err.message, link: null, questions: [],
        replying: '', draft: '', filter: false
      })
    }
  },

  onDraft(e) {
    this.setData({ draft: e.detail.value })
  },

  onVoice(e) {
    if (this.data.sending) return
    const draft = this.data.draft + e.detail.text
    if (draft.length > 500) return notice('超出 500 字，请分段输入')
    this.setData({ draft })
  },

  filterQuestions() {
    this.setData({ filter: !this.data.filter })
  },

  reply(e) {
    const replying = e.currentTarget.dataset.id || ''
    if (this.data.draft.trim()) {
      wx.showModal({
        title: '放弃当前回复？', content: '尚未发送的内容会丢失。',
        confirmText: '放弃', cancelText: '继续写',
        success: res => {
          if (res.confirm) this.setData({ replying, draft: '' })
        }
      })
    } else {
      this.setData({ replying, draft: '' })
    }
  },

  async send() {
    const { sending, doctor, replying, draft, link } = this.data
    if (sending || !link || (doctor ? !replying : !link.doctor.qaEnabled)) return
    const text = draft.trim()
    if (!text) return notice(doctor ? '请先填写回复' : '请先填写问题')
    if (text.length > 500) return notice('请控制在 500 字以内')
    const path = doctor ? '/questions/' + encodeURIComponent(replying) + '/answer' : this.path
    this.setData({ sending: true })
    try {
      await api.post(path, { text })
      this.setData({ draft: '', replying: '' })
      await this.reload()
      notice(doctor ? '回复已发送' : '问题已发送')
    } catch (err) {
      await this.reload()
      notice(err.message)
    } finally {
      this.setData({ sending: false })
    }
  }
})

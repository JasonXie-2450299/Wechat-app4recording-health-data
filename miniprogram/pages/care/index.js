const api = require('../../lib/api')

function groupLinks(links, doctor, search) {
  const keyword = search.trim().toLowerCase()
  const active = links.filter(link => link.status === 'active')
  return {
    pending: links.filter(link => link.status === 'pending'),
    activeCount: active.length,
    active: active.filter(link => !doctor || link.patient.name.toLowerCase().includes(keyword))
  }
}

function notify(title) {
  wx.showToast({ title, icon: 'none' })
}

Page({
  data: {
    large: false, demo: api.demo, user: null, doctor: false, loading: true,
    error: '', busy: '', code: '', candidate: null, search: '',
    pending: [], active: [], activeCount: 0
  },

  onShow() {
    if (!api.me()) return wx.reLaunch({ url: '/pages/login/index' })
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
      const { user, links } = await api.get('/care')
      if (attempt !== this.requestId) return
      const doctor = user.role === 'doctor'
      const changed = !this.data.user || user.id !== this.data.user.id
      const search = changed ? '' : this.data.search
      this.links = links
      this.setData({
        user, doctor, search, loading: false, candidate: null,
        code: changed ? '' : this.data.code,
        ...groupLinks(links, doctor, search)
      })
      wx.setNavigationBarTitle({ title: doctor ? '患者管理' : '我的医生' })
    } catch (err) {
      if (attempt !== this.requestId) return
      this.links = []
      this.setData({
        loading: false, error: err.message, user: null,
        pending: [], active: [], candidate: null
      })
    }
  },

  onSearch(e) {
    const search = e.detail.value
    this.setData({ search, ...groupLinks(this.links, true, search) })
  },

  copyCode() {
    wx.setClipboardData({ data: this.data.user.code })
  },

  onCode(e) {
    this.setData({ code: e.detail.value, candidate: null })
  },

  async findDoctor() {
    const { code, busy } = this.data
    if (busy) return
    if (!/^\d{6}$/.test(code)) return notify('请输入六位医生码')
    this.setData({ busy: 'lookup', candidate: null })
    try {
      const doctor = await api.get('/doctors/' + code)
      if (this.data.code !== code) return
      const link = this.links.find(row => row.doctor.id === doctor.id)
      if (link) return notify(link.status === 'pending' ? '已申请，等待医生确认' : '已绑定这位医生')
      this.setData({ candidate: doctor })
    } catch (err) {
      notify(err.message)
    } finally {
      this.setData({ busy: '' })
    }
  },

  async write(action, path, body, message) {
    if (this.data.busy) return
    this.setData({ busy: action })
    try {
      await api.post(path, body)
      if (action === 'apply') this.setData({ code: '', candidate: null })
      await this.reload()
      notify(message)
    } catch (err) {
      // 恢复开关，并移除已被对方解除的关系。
      await this.reload()
      notify(err.message)
    } finally {
      this.setData({ busy: '' })
    }
  },

  apply() {
    const { candidate, code } = this.data
    if (!candidate || candidate.code !== code) return
    this.write('apply', '/links', { code, doctorId: candidate.id, consent: true }, '申请已发送')
  },

  toggleQa(e) {
    const enabled = e.detail.value
    this.setData({ 'user.qaEnabled': enabled })
    this.write('qa', '/qa', { enabled }, enabled ? '已开放在线提问' : '已暂停新提问')
  },

  changeLink(e) {
    if (this.data.busy) return
    const { id, action } = e.currentTarget.dataset
    const link = this.links.find(row => row.id === id)
    if (!link) return
    const name = this.data.doctor ? link.patient.name : link.doctor.name
    const actions = {
      approve: ['同意绑定', '请核实「' + name + '」是您的患者。绑定后您可以查看对方的基本信息、健康记录和用药照片。', '已同意绑定'],
      reject: ['拒绝申请', '拒绝「' + name + '」的申请后，对方仍可再次申请。', '已拒绝申请'],
      cancel: ['撤回申请', '确定撤回发给「' + name + '」的绑定申请吗？', '已撤回申请'],
      unbind: ['解除绑定', '与「' + name + '」解绑后，医生不能再查看患者记录，本次问答将永久删除。患者的个人记录会保留。', '已解除绑定']
    }
    const [title, content, message] = actions[action]
    wx.showModal({
      title, content, confirmText: title,
      confirmColor: action === 'approve' ? '#126c60' : '#ab433c',
      success: res => {
        if (res.confirm) this.write(id, '/links/' + encodeURIComponent(id) + '/' + action, {}, message)
      }
    })
  },

  showHistory(e) {
    const { patient } = this.links.find(row => row.id === e.currentTarget.dataset.id)
    wx.navigateTo({ url: '/pages/history/index?patientId=' + encodeURIComponent(patient.id) })
  },

  showQuestions(e) {
    wx.navigateTo({ url: '/pages/questions/index?id=' + encodeURIComponent(e.currentTarget.dataset.id) })
  }
})

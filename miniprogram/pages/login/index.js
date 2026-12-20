const api = require('../../lib/api')
const config = require('../../config')
Page({
  data: { demo: api.demo, diagnostic: false, status: '', role: 'patient', large: false, busy: false, consent: false, sensitive: false,
    register: false, name: '', clinic: '', error: '', examples: [] },
  onShow() {
    const user = api.me()
    if (user) return getApp().enter(user)
    const diagnostic = !api.demo && !!config.anyservice && !!wx.getAccountInfoSync &&
      wx.getAccountInfoSync().miniProgram.envVersion !== 'release'
    this.setData({ large: getApp().globalData.large, diagnostic, examples: api.demo ? api.accounts() : [] })
  },
  async diagnose() {
    if (!this.data.diagnostic || this.data.busy) return
    this.setData({ busy: true, error: '', status: '正在通过微信云开发检查服务…' })
    try {
      const health = await api.get('/health')
      if (health.ok !== true || health.auth !== 'anyservice') throw new Error('服务配置不匹配，请核对环境和服务标识。')
      this.setData({ status: '已通过 AnyService 连接心安手记。请用微信登录验证身份。' })
    } catch (e) {
      this.setData({ status: e.message || '未能连接服务，请稍后重试。' })
    } finally { this.setData({ busy: false }) }
  },
  largeMode() {
    getApp().setLarge(!this.data.large)
    this.setData({ large: getApp().globalData.large })
  },
  example(e) { getApp().enter(api.switchUser(e.currentTarget.dataset.id)) },
  toggleForm() { this.setData({ register: !this.data.register, error: '' }) },
  select(e) { this.setData({ role: e.currentTarget.dataset.role, sensitive: false, error: '' }) },
  update(e) { this.setData({ [e.currentTarget.dataset.key]: e.detail.value, error: '' }) },
  check(e) { const key = e.currentTarget.dataset.key; this.setData({ [key]: !this.data[key], error: '' }) },
  privacy() { wx.navigateTo({ url: '/pages/privacy/index' }) },
  async submit() {
    const { busy, consent, sensitive, register, role, name, clinic } = this.data
    if (busy) return
    this.setData({ busy: true, error: '', status: '' })
    try {
      if (!consent) throw new Error('请阅读隐私说明并确认同意')
      if (register && !name.trim()) throw new Error('请填写称呼或姓名')
      if (register && role === 'doctor' && !clinic.trim()) throw new Error('请填写医院及科室')
      if (register && !sensitive) throw new Error('请单独确认数据处理授权')
      const user = register ? await api.register({ role, name, clinic, consent: true }) : await api.login()
      if (user) getApp().enter(user)
      else this.setData({ register: true })
    } catch (e) { this.setData({ error: e.message || '操作失败，请重试' }) }
    finally { this.setData({ busy: false }) }
  }
})

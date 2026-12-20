const api = require('../../lib/api')
Component({
  properties: { current: String },
  data: { items: [], large: false },
  lifetimes: { attached() { this.update() } },
  pageLifetimes: { show() { this.update() } },
  methods: {
    update() {
      const doctor = (api.me() || {}).role === 'doctor'
      const labels = doctor ? { care: '我的患者', profile: '我的' } : {
        home: '首页', history: '记录', care: '医生', profile: '我的'
      }
      this.setData({
        items: Object.keys(labels).map(key => ({ key, label: labels[key] })),
        large: getApp().globalData.large
      })
    },
    go(e) {
      const { key } = e.currentTarget.dataset
      if (key !== this.data.current) wx.reLaunch({ url: '/pages/' + key + '/index' })
    }
  }
})

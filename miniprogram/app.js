const config = require('./config')
App({
  globalData: { large: false },
  onLaunch() {
    this.globalData.large = wx.getStorageSync('large') === true
    if (!config.demo && config.anyservice) {
      try {
        wx.cloud.init({ env: config.anyservice.env })
      } catch (_) {
        wx.showModal({ title: '云服务未能初始化', content: '请检查微信版本和小程序云环境关联。', showCancel: false })
      }
    }
  },
  setLarge(large) {
    this.globalData.large = !!large
    wx.setStorageSync('large', !!large)
  },
  enter(user) {
    const page = user.role === 'doctor' ? 'care' : 'home'
    wx.reLaunch({ url: '/pages/' + page + '/index' })
  }
})

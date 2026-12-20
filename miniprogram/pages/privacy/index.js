const config = require('../../config')
Page({
  data: { large: false, demo: config.demo, cloud: !!config.anyservice || config.demo, contact: config.contact, voice: config.voice },
  onShow() { this.setData({ large: getApp().globalData.large }) }
})

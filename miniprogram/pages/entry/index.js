const api = require('../../lib/api')
const { names, types, periods, changes, categories, units, fields, beijingTime, makeRecord } = require('./metrics')

function notice(message) {
  wx.showModal({ title: '请确认', content: message, showCancel: false, confirmText: '知道了', confirmColor: '#126c60' })
}

const maxPhotoSize = 5 * 1024 * 1024

function smallerPhoto(file) {
  if (file.size <= maxPhotoSize) return Promise.resolve(file.tempFilePath)
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error('照片太大，请换一张小于 5 MB 的照片'))
    wx.compressImage({
      src: file.tempFilePath, quality: 60, fail,
      success({ tempFilePath }) {
        wx.getFileSystemManager().getFileInfo({
          filePath: tempFilePath, fail,
          success({ size }) { if (size > maxPhotoSize) fail(); else resolve(tempFilePath) }
        })
      }
    })
  })
}

Page({
  data: {
    large: false, type: '', title: '', fields: [], values: {}, date: '', time: '', today: '',
    periods, changes, units, categories, unitIndex: 0, saving: false, selecting: false, photo: ''
  },

  onLoad(options) {
    this.owner = (api.me() || {}).id
    this.drafts = {}
    this.openType(types.includes(options.type) ? options.type : 'pressure')
  },

  onShow() {
    const user = api.me()
    if (!user || this.owner !== user.id) return wx.reLaunch({ url: '/pages/login/index' })
    if (user.role !== 'patient') return wx.reLaunch({ url: '/pages/care/index' })
    this.setData({ large: getApp().globalData.large, today: beijingTime().slice(0, 10) })
  },

  openType(type) {
    const now = beijingTime()
    this.setData({
      type, title: names[type], fields: fields[type] || [],
      ...(this.drafts[type] || { date: now.slice(0, 10), time: now.slice(11), values: {} })
    })
  },

  switchType() {
    if (this.data.saving || this.data.selecting) return
    // 仅列出其余六项，当前分类的草稿在切换后保留。
    const choices = types.filter(type => type !== this.data.type)
    wx.showActionSheet({
      itemList: choices.map(type => names[type]),
      success: ({ tapIndex }) => {
        const { type, values, date, time } = this.data
        if (!choices[tapIndex]) return
        this.drafts[type] = { values, date, time }
        this.openType(choices[tapIndex])
      }
    })
  },

  updateField(event) {
    const key = event.currentTarget.dataset.key
    this.setData({ ['values.' + key]: event.detail.value })
  },

  chooseOption(event) {
    const { key, value } = event.currentTarget.dataset
    const unselect = key === 'category' && this.data.values[key] === value
    this.setData({ ['values.' + key]: unselect ? '' : value })
  },

  changeUnit(event) {
    this.setData({ unitIndex: Number(event.detail.value), 'values.unit': units[event.detail.value] })
  },

  changeTime(event) {
    this.setData({ [event.currentTarget.dataset.key]: event.detail.value })
  },

  onVoice(event) {
    const key = this.data.type === 'symptom' ? 'detail' : 'note'
    const existing = this.data.values[key] || ''
    const addition = (event.detail.text || '').trim()
    if (!addition) return
    const next = existing ? existing + '，' + addition : addition
    if (next.length > 500) return notice('合并后超过 500 字，请精简文字再试')
    this.setData({ ['values.' + key]: next })
  },

  choosePhoto() {
    if (this.data.saving || this.data.selecting) return
    this.setData({ selecting: true })
    wx.chooseMedia({
      count: 1, mediaType: ['image'], sourceType: ['camera', 'album'], sizeType: ['compressed'],
      success: async ({ tempFiles }) => {
        try {
          this.setData({ photo: await smallerPhoto(tempFiles[0]) })
        } catch (err) {
          notice(err.message || '照片处理失败，请重新选择')
        } finally {
          this.setData({ selecting: false })
        }
      },
      fail: err => {
        this.setData({ selecting: false })
        if (!/cancel/i.test(err.errMsg || '')) notice('无法获取照片，请检查相机或相册授权。也可以只填写药名。')
      }
    })
  },

  viewPhoto() { wx.previewImage({ urls: [this.data.photo] }) },
  clearPhoto() { this.setData({ photo: '' }) },

  async save() {
    const { saving, selecting, type, values, date, time, photo } = this.data
    if (saving || selecting) return
    if (this.owner !== (api.me() || {}).id) return wx.reLaunch({ url: '/pages/login/index' })
    try {
      const path = type === 'medicine' ? photo : ''
      const record = makeRecord(type, values, date + ' ' + time, !!path)
      this.setData({ saving: true })
      await api.createRecord(record, path || undefined)
      wx.showToast({ title: '记录已保存' })
      if (getCurrentPages().length > 1) wx.navigateBack()
      else wx.reLaunch({ url: '/pages/home/index' })
    } catch (err) {
      this.setData({ saving: false })
      notice(err.message || '保存失败，请重试')
    }
  }
})

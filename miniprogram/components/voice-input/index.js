const { voice } = require('../../config')

// 微信同声传译只有一个录音管理器。旧录音停止前，其他输入框不能接管回调。
let active = null
const duration = 30000

function notice(title) {
  wx.showToast({ title, icon: 'none', duration: 2600 })
}

function finish(session, message) {
  if (active !== session) return
  active = null
  clearTimeout(session.timer)
  if (session.owner) {
    session.owner.setData({ stage: 'idle' })
    if (message) notice(message)
  }
  session.owner = null
}

function stop(session) {
  if (active !== session || session.stopping) return
  session.stopping = true
  clearTimeout(session.timer)
  if (session.owner) session.owner.setData({ stage: 'waiting' })
  session.timer = setTimeout(() => finish(session, '转写超时，请重试或打字输入'), 10000)
  try {
    session.manager.stop()
  } catch (_) {
    finish(session, '语音服务异常，请改用键盘输入')
  }
}

function cancel(owner) {
  const session = active
  if (!session || session.owner !== owner) return
  owner.setData({ stage: 'idle' })
  session.owner = null
  if (session.manager) stop(session)
  else finish(session)
}

function review(session, result) {
  if (active !== session || !session.manager) return
  clearTimeout(session.timer)
  session.manager = null
  const text = String(result && result.result || '').trim()
  if (!session.owner || !text) return finish(session, '没有听清，请再试一次')
  wx.showModal({
    title: '请核对识别结果', content: text,
    confirmText: '填入文字', cancelText: '放弃', confirmColor: '#126c60',
    success(res) {
      if (active !== session) return
      const owner = session.owner
      finish(session)
      if (res.confirm && owner) owner.triggerEvent('result', { text })
    },
    fail: () => finish(session)
  })
}

function record(session) {
  if (active !== session) return
  try {
    const manager = requirePlugin('WechatSI').getRecordRecognitionManager()
    session.manager = manager
    manager.onError = () => finish(session, '语音识别失败，请重试或打字输入')
    manager.onStop = result => review(session, result)
    manager.onStart = () => {
      if (active !== session || session.stopping) return
      session.owner.setData({ stage: 'recording' })
      clearTimeout(session.timer)
      session.timer = setTimeout(() => stop(session), duration)
    }
    session.timer = setTimeout(() => stop(session), 10000)
    manager.start({ lang: 'zh_CN', duration })
  } catch (_) {
    finish(session, '语音服务不可用，请改用键盘输入')
  }
}

function requestMic(session) {
  if (active !== session) return
  wx.authorize({
    scope: 'scope.record',
    success: () => record(session),
    fail: () => finish(session, '未获麦克风权限，请打字或在小程序设置中开启')
  })
}

function readSize() {
  this.setData({ large: getApp().globalData.large })
}

Component({
  properties: {
    context: { type: String, value: '', observer() { cancel(this) } }
  },
  data: { enabled: voice === true, large: false, stage: 'idle' },
  lifetimes: {
    attached: readSize,
    detached() { cancel(this) }
  },
  pageLifetimes: {
    show: readSize,
    hide() { cancel(this) }
  },
  methods: {
    begin() {
      if (!this.data.enabled) return
      if (active) return notice('请先结束上一次语音输入')
      const session = active = { owner: this }
      this.setData({ stage: 'preparing' })
      wx.showModal({
        title: '使用语音输入？',
        content: '录音会实时发送给微信同声传译插件转成文字，可能包含健康信息。每次最多 30 秒。小程序不保存录音，请勿说出证件号等信息。',
        confirmText: '同意录音', cancelText: '改打字', confirmColor: '#126c60',
        success(res) {
          if (active !== session || !res.confirm) return finish(session)
          if (!wx.requirePrivacyAuthorize) return requestMic(session)
          wx.requirePrivacyAuthorize({
            success: () => requestMic(session),
            fail: () => finish(session, '未获得隐私授权，可用键盘输入')
          })
        },
        fail: () => finish(session)
      })
    },
    stop() {
      if (active && active.owner === this && active.manager) stop(active)
    },
    cancel() { cancel(this) }
  }
})

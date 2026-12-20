const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { runInNewContext } = require('node:vm')
const source = readFileSync(require.resolve('../miniprogram/components/voice-input/index.js'), 'utf8')

function harness(voice = true) {
  let component
  const timers = new Map()
  const calls = { modals: [], notices: [], output: [], permissions: [], loads: 0, starts: 0, stops: 0 }
  const manager = {
    start(options) {
      assert.equal(options.lang, 'zh_CN')
      assert.equal(options.duration, 30000)
      calls.starts++
      this.onStart()
    },
    stop() { calls.stops++ }
  }
  const wx = {
    showModal(options) { calls.modals.push(options) },
    showToast(options) { calls.notices.push(options.title) },
    requirePrivacyAuthorize(options) { calls.permissions.push('privacy'); options.success() },
    authorize(options) { calls.permissions.push(options.scope); options.success() }
  }
  runInNewContext(source, {
    Component(definition) { component = definition },
    require: () => ({ voice }),
    getApp: () => ({ globalData: { large: true } }),
    requirePlugin(name) {
      assert.equal(name, 'WechatSI')
      calls.loads++
      return { getRecordRecognitionManager: () => manager }
    },
    wx,
    setTimeout(fn, ms) { timers.set(fn, ms); return fn },
    clearTimeout(fn) { timers.delete(fn) }
  })
  function mount() {
    const instance = {
      ...component.methods, data: { ...component.data },
      setData(patch) { Object.assign(this.data, patch) },
      triggerEvent(name, event) { assert.equal(name, 'result'); calls.output.push(event.text) },
      hide() { component.pageLifetimes.hide.call(this) },
      detach() { component.lifetimes.detached.call(this) },
      changeField() { component.properties.context.observer.call(this) }
    }
    component.lifetimes.attached.call(instance)
    return instance
  }
  function fireTimer(ms) {
    const entry = [...timers.entries()].find(([, delay]) => delay === ms)
    assert.ok(entry, 'expected a ' + ms + ' ms timeout')
    timers.delete(entry[0])
    entry[0]()
  }
  const choose = (confirm = true) => calls.modals.at(-1).success({ confirm })
  return { instance: mount(), mount, manager, calls, wx, choose, fireTimer, timers }
}

test('语音未启用时不加载插件、不发起授权，继承大字模式', () => {
  const { instance, calls } = harness(false)
  instance.begin()
  assert.equal(instance.data.large, true)
  assert.equal(calls.modals.length + calls.permissions.length + calls.loads, 0)
})

test('录音前须同意，停录后须确认文字，重复点击不重复录音或提交', () => {
  const { instance, manager, calls, choose, timers } = harness()
  instance.begin()
  instance.begin()
  assert.equal(calls.modals.length, 1)
  assert.equal(calls.loads + calls.permissions.length, 0)
  choose(false)
  assert.equal(calls.starts, 0)
  instance.begin()
  choose()
  assert.deepEqual(calls.permissions, ['privacy', 'scope.record'])
  instance.begin()
  assert.equal(calls.starts, 1)
  instance.stop()
  instance.stop()
  assert.equal(calls.stops, 1)
  manager.onStop({ result: '  今天散步  ' })
  assert.deepEqual(calls.output, [])
  choose()
  choose()
  assert.deepEqual(calls.output, ['今天散步'])
  assert.equal(timers.size, 0)
  instance.begin()
  choose()
  manager.onStop({ result: '不采用' })
  choose(false)
  assert.deepEqual(calls.output, ['今天散步'])
})

test('未获隐私或录音授权、离开后授权才返回，均不调用语音插件', () => {
  const { instance, calls, wx, choose } = harness()
  wx.requirePrivacyAuthorize = opts => opts.fail()
  instance.begin()
  choose()
  delete wx.requirePrivacyAuthorize
  wx.authorize = opts => opts.fail()
  instance.begin()
  choose()
  let grant
  wx.authorize = opts => { grant = opts.success }
  instance.begin()
  choose()
  instance.hide()
  grant()
  assert.equal(calls.loads, 0)
  assert.equal(instance.data.stage, 'idle')
})

test('隐藏、卸载、切换记录类型或取消后立即停录并丢弃迟到结果', () => {
  for (const action of ['hide', 'detach', 'changeField', 'cancel']) {
    const { instance, manager, calls, choose, mount } = harness()
    const next = mount()
    instance.begin()
    choose()
    instance[action]()
    next.begin()
    assert.equal(calls.stops, 1)
    assert.equal(calls.modals.length, 1)
    const late = manager.onStop
    late({ result: '旧内容' })
    next.begin()
    choose()
    late({ result: '迟到的旧内容' })
    manager.onStop({ result: '新内容' })
    choose()
    assert.deepEqual(calls.output, ['新内容'])
  }
})

test('计时停录，转写超时后可重试，插件报错或无结果不填入', () => {
  const { instance, manager, calls, choose, fireTimer, timers } = harness()
  instance.begin()
  choose()
  fireTimer(30000)
  assert.equal(calls.stops, 1)
  fireTimer(10000)
  manager.onStop({ result: '超时到达' })
  instance.begin()
  choose()
  manager.onError({ retcode: -30004 })
  instance.begin()
  choose()
  manager.onStop({ result: '' })
  assert.equal(instance.data.stage, 'idle')
  assert.equal(timers.size, 0)
  assert.equal(calls.starts, 3)
  assert.deepEqual(calls.output, [])
})

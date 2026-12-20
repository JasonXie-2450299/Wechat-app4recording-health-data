const assert = require('node:assert/strict')
const test = require('node:test')
const { readFileSync } = require('node:fs')
const { runInNewContext } = require('node:vm')
const config = require('../miniprogram/config')
const project = require('../project.config.json')
const app = readFileSync(require.resolve('../miniprogram/app.js'), 'utf8')
const login = readFileSync(require.resolve('../miniprogram/pages/login/index.js'), 'utf8')

test('微信启动使用指定云环境，演示版不访问云开发', () => {
  assert.match(project.appid, /^wx[0-9a-f]{16}$/)
  assert.equal(config.demo, false)
  assert.match(config.anyservice.service, /^[a-z0-9]+$/)
  const calls = []
  const wx = { getStorageSync: () => true, cloud: { init: x => calls.push(x.env) } }
  for (const demo of [false, true]) {
    runInNewContext(app, { wx, require: () => ({...config, demo}), App: def => def.onLaunch() })
  }
  assert.deepEqual(calls, [config.anyservice.env])
})

test('仅在微信开发和体验环境手动检查路由，不能将健康检查误判为登录成功', async () => {
  for (const envVersion of ['develop', 'trial', 'release']) {
    const calls = []
    let page
    const api = { demo: false, me: () => null, get: async path => {
      calls.push(path)
      return { ok: true, auth: 'anyservice' }
    } }
    const wx = { getAccountInfoSync: () => ({ miniProgram: { envVersion } }) }
    runInNewContext(login, {
      wx, getApp: () => ({ globalData: { large: false } }),
      require: p => p.endsWith('config') ? config : api,
      Page(def) { page = def; page.setData = data => Object.assign(page.data, data) }
    })
    page.onShow()
    assert.equal(calls.length, 0)
    await page.diagnose()
    if (envVersion === 'release') {
      assert.equal(page.data.diagnostic, false)
      assert.deepEqual(calls, [])
    } else {
      assert.deepEqual(calls, ['/health'])
      assert.match(page.data.status, /请用微信登录/)
      api.get = async () => ({ ok: true, auth: 'wechat' })
      await page.diagnose()
      assert.match(page.data.status, /配置不匹配/)
      assert.equal(page.data.busy, false)
      api.login = async () => { throw Error('小程序未取得云开发权限（85088）。') }
      page.setData({ consent: true })
      await page.submit()
      assert.match(page.data.error, /85088/)
      assert.equal(page.data.status, '')
      api.get = async () => { throw Error('无法连接云服务（-1）。') }
      await page.diagnose()
      assert.equal(page.data.status, '无法连接云服务（-1）。')
      assert.equal(page.data.error, '')
      assert.equal(page.data.busy, false)
    }
  }
})

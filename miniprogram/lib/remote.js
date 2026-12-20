const config = require('../config')
const cloud = require('./anyservice')
const useCloud = config.anyservice != null
let token = ''
let user = null
let generation = 0
const me = () => user

function clear() {
  generation++
  token = ''
  user = null
  if (useCloud) cloud.clearPreviews()
}

if (useCloud) cloud.clearPreviews()

function requireGeneration(expected) {
  if (generation !== expected) throw new Error('登录状态已更改')
}

function https(session, method, path, data, filePath) {
  return new Promise((resolve, reject) => {
    if (!/^https:\/\//.test(config.base)) return reject(new Error('请配置 HTTPS 服务域名'))
    const options = {
      url: config.base + path,
      header: session ? { Authorization: 'Bearer ' + session } : {},
      timeout: 20000,
      success: resolve,
      fail() { reject(new Error('无法连接服务，请检查网络后重试')) }
    }
    if (filePath) {
      wx.uploadFile(Object.assign(options, { filePath, name: 'photo', formData: { record: JSON.stringify(data) } }))
    } else if (method === 'PHOTO') {
      wx.downloadFile(options)
    } else {
      wx.request(Object.assign(options, { method, data }))
    }
  })
}

// 构建时确定唯一传输方式，云环境出错时不向其他地址发送数据。
const send = useCloud
  ? (session, method, path, data) => cloud.call(config.anyservice, session, method, path, data)
  : https

async function request(method, path, data, filePath, expected = generation) {
  requireGeneration(expected)
  const res = await send(token, method, path, data, filePath)
  requireGeneration(expected)
  if (res.statusCode === 401 && token) {
    clear()
    wx.reLaunch({ url: '/pages/login/index' })
  }
  let payload = res.data
  if (typeof payload === 'string') {
    try { payload = JSON.parse(payload) } catch (_) { payload = null }
  }
  if (!Number.isInteger(res.statusCode) || res.statusCode < 200 || res.statusCode >= 300) {
    throw new Error((payload && payload.error) || '请求失败，请稍后重试')
  }
  if (method === 'PHOTO') return res.tempFilePath
  if (!payload || typeof payload !== 'object') throw new Error('服务响应异常，请稍后重试')
  if (path === '/care') user = payload.user
  if (path === '/register') user = payload
  if (path === '/account/delete') clear()
  if (useCloud && /^\/(?:links\/[^/]+\/unbind|records\/[^/]+\/delete)$/.test(path)) cloud.clearPreviews()
  return payload
}

const post = (path, data = {}) => request('POST', path, data)
async function login() {
  clear()
  const expected = generation
  const data = {}
  if (!useCloud) {
    data.code = await new Promise((resolve, reject) => wx.login({
      success: res => res.code ? resolve(res.code) : reject(new Error('未取得微信凭证')),
      fail: () => reject(new Error('微信登录失败，请重试'))
    }))
  }
  const session = await request('POST', '/login', data, undefined, expected)
  requireGeneration(expected)
  if (!session.token || typeof session.token !== 'string' || session.user === undefined) {
    clear()
    throw new Error('登录响应异常，请重试')
  }
  token = session.token
  user = session.user
  return user
}

async function logout() {
  const previous = token
  clear()
  if (previous) {
    const res = await send(previous, 'POST', '/logout', {})
    if (res.statusCode < 200 || res.statusCode >= 300) throw new Error('本机已退出，服务端注销会话失败')
  }
}

async function createRecord(record, filePath) {
  if (!filePath || !useCloud) return request('POST', '/records', record, filePath)
  const expected = generation
  const uploadId = await cloud.upload(filePath, (path, body) => request('POST', path, body, undefined, expected))
  return request('POST', '/records', { ...record, uploadId }, undefined, expected)
}

function photo(id) {
  if (!useCloud) return request('PHOTO', '/records/' + encodeURIComponent(id) + '/photo')
  const expected = generation
  return cloud.download(id, path => request('GET', path, undefined, undefined, expected))
}

module.exports = {
  demo: false, me, login, logout, post, createRecord, photo,
  register: values => post('/register', values),
  get: path => request('GET', path),
}

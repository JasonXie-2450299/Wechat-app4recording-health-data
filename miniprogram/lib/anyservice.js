// 云开发只作受控转发，图片与记录均经过同一个后端做身份和绑定校验。
const PART = 384 * 1024
const MAX = 5 * 1024 * 1024
const prefix = 'xinan-preview-'
const staleName = /^xinan-preview-[0-9a-f]{32}\.jpg$/
let previewVersion = 0

// 微信有时把具体错误放在 -1 的 errMsg 里。只提取已知类别和数字，不显示原文或请求参数。
function cloudError(err) {
  const detail = String(err && (err.errMsg || err.message) || '')
  const outer = err && (err.errCode != null ? err.errCode : err.errcode)
  const nested = detail.match(/\berrCode\s*[:=]\s*(-?\d{1,7})\b/i)
  const code = /^-?\d{1,7}$/.test(String(outer)) ? Number(outer) : null
  const value = (code == null || code === -1) && nested ? Number(nested[1]) : code
  const suffix = value == null ? '' : '（' + value + '）'
  const dev = wx.getAccountInfoSync && wx.getAccountInfoSync().miniProgram.envVersion === 'develop'
  if (value === 85088 || /no qbase privilege|未开通云开发/i.test(detail)) {
    return new Error('小程序未取得云开发权限（85088）。' + (dev
      ? '请在腾讯云账号中心关联本小程序，再在开发者工具中核对云开发开通状态并重新编译。'
      : '请联系管理员。'))
  }
  if (value === -601034) {
    const reason = /开通云托管|no tcbr privilege|no permission|permission denied|没有权限/i.test(detail)
      ? '微信提示缺少云托管调用权限' : '微信未允许访问此云服务'
    return new Error(reason + '（-601034）。' + (dev
      ? '请核对当前环境的云托管权限与 AnyService 套餐支持。'
      : '请联系管理员。'))
  }
  if (/path access permission error|environment not found|invalid env|无权访问环境|环境不存在/i.test(detail)) {
    return new Error('无法访问云环境' + suffix + '。' + (dev ? '请核对小程序关联的腾讯云账号和环境 ID。' : '请联系管理员。'))
  }
  if (/timeout|timed out|超时/i.test(detail)) return new Error('连接云服务超时' + suffix + '，请稍后重试。')
  if (/service not found|服务不存在/i.test(detail)) {
    return new Error('未找到云服务' + suffix + '。' + (dev ? '请核对 AnyService 服务标识。' : '请联系管理员。'))
  }
  return new Error('无法连接云服务' + suffix + '。' + (dev ? '请检查网络和云开发开通状态。' : '请稍后重试。'))
}

async function call(config, session, method, path, data) {
  if (!config.env || !/^[a-zA-Z0-9_]+$/.test(config.service || '')) throw new Error('请检查云服务配置')
  if (!wx.cloud || !wx.cloud.callContainer) throw new Error('微信云服务不可用，请升级微信后重试')
  const header = {
    'X-WX-SERVICE': 'tcbanyservice',
    'X-AnyService-Name': config.service,
    'Content-Type': 'application/json'
  }
  if (session) header['X-Health-Session'] = session
  const options = { config: { env: config.env }, path: '/api/v1' + path, method, header, timeout: 15000 }
  if (data !== undefined) options.data = data
  let result
  try {
    result = await wx.cloud.callContainer(options)
  } catch (err) {
    throw cloudError(err)
  }
  if (!result || !Number.isInteger(result.statusCode)) throw new Error('云服务响应异常，请稍后重试')
  // 部分网关会另附源站状态，网关和源站任一失败均不能判为成功。
  const headers = result.header || {}
  const key = Object.keys(headers).find(k => k.toLowerCase() === 'x-cloudbase-upstream-status-code')
  if (key && result.statusCode >= 200 && result.statusCode < 300) {
    return { statusCode: Number(headers[key]) || 502, data: result.data }
  }
  return result
}

function invoke(target, method, options, message) {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error(message))
    try { target[method]({ ...options, success: resolve, fail }) } catch (_) { fail() }
  })
}

async function randomId() {
  const { randomValues } = await invoke(wx, 'getRandomValues', { length: 16 }, '无法生成照片编号，请升级微信后重试')
  const bytes = new Uint8Array(randomValues)
  if (bytes.length !== 16) throw new Error('照片编号生成失败')
  return Array.from(bytes, value => ('0' + value.toString(16)).slice(-2)).join('')
}

function byteLength(chunk) {
  if (typeof chunk !== 'string' || !chunk || chunk.length > PART * 4 / 3 ||
      chunk.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(chunk)) throw new Error('照片分块格式有误')
  return chunk.length / 4 * 3 - (chunk.endsWith('==') ? 2 : chunk.endsWith('=') ? 1 : 0)
}

async function upload(filePath, post) {
  const fs = wx.getFileSystemManager()
  const message = '读取照片失败，请重新选择'
  const { size } = await invoke(fs, 'getFileInfo', { filePath }, message)
  if (!Number.isInteger(size) || size <= 0 || size > MAX) throw new Error('请使用不超过 5 MB 的照片')
  const total = Math.ceil(size / PART)
  const uploadId = await randomId()
  for (let index = 0; index < total; index++) {
    const position = index * PART
    const length = Math.min(PART, size - position)
    const { data: chunk } = await invoke(fs, 'readFile', { filePath, position, length, encoding: 'base64' }, message)
    if (byteLength(chunk) !== length) throw new Error(message)
    const result = await post('/photo-parts', { uploadId, index, total, chunk })
    if (!result || result.ok !== true) throw new Error('照片上传失败，请重试')
  }
  return uploadId
}

function discard(filePath) {
  try { wx.getFileSystemManager().unlinkSync(filePath) } catch (_) { /* 下次启动重试 */ }
}

function clearPreviews() {
  previewVersion++
  try {
    const root = wx.env.USER_DATA_PATH
    const files = wx.getFileSystemManager().readdirSync(root)
    for (const name of files) if (staleName.test(name)) discard(root + '/' + name)
  } catch (_) { /* 微信文件管理器暂时不可用 */ }
}

async function download(recordId, get) {
  clearPreviews()
  const version = previewVersion
  const path = '/records/' + encodeURIComponent(recordId) + '/photo-parts/'
  const parts = []
  let total = 1
  for (let index = 0; index < total; index++) {
    const part = await get(path + index)
    if (version !== previewVersion) throw new Error('照片预览已失效')
    if (!part || !Number.isInteger(part.total) || part.total < 1 || part.total > Math.ceil(MAX / PART) ||
        (index > 0 && part.total !== total)) throw new Error('照片分块数量有误')
    total = part.total
    const size = byteLength(part.chunk)
    if ((index < total - 1 && size !== PART) || index * PART + size > MAX) throw new Error('照片分块大小有误')
    parts.push(part.chunk)
  }
  // 384 KiB 可被 3 整除，只有末块可能有填充。所有分块获准读取后才写入一张本地预览图。
  const filePath = wx.env.USER_DATA_PATH + '/' + prefix + await randomId() + '.jpg'
  if (version !== previewVersion) throw new Error('照片预览已失效')
  try {
    await invoke(wx.getFileSystemManager(), 'writeFile',
      { filePath, data: parts.join(''), encoding: 'base64' }, '无法预览照片，请检查可用空间')
    if (version !== previewVersion) throw new Error('照片预览已失效')
    setTimeout(() => discard(filePath), 60000)
    return filePath
  } catch (err) {
    discard(filePath)
    throw err
  }
}

module.exports = { call, upload, download, clearPreviews }

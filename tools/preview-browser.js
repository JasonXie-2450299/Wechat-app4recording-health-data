// 与小程序共享页面、组件和演示数据。这个适配层只实现本项目使用的微信接口。
const byId = id => document.getElementById(id)
const main = byId('screen')
const roles = byId('roles')
const modal = byId('modal')
const panel = byId('panel')
const toast = byId('toast')
const title = byId('barTitle')
const storage = new Map()
const pages = []
const cache = new Map()
const getCurrentPages = () => pages.slice()
const topPage = () => pages.at(-1)
const getApp = () => app
let app, toastTimer, scheduled

function App(definition) { app = definition }
function load(id) {
  if (id === 'lib/api') return api
  if (id === 'config') return { demo: true, voice: false, base: '', contact: '' }
  if (cache.has(id)) return cache.get(id)
  const module = { exports: {} }
  const require = relative => {
    const path = id.split('/').slice(0, -1)
    for (const part of relative.split('/')) {
      if (part === '..') path.pop()
      else if (part !== '.') path.push(part)
    }
    return load(path.join('/'))
  }
  const register = definition => { module.exports = definition }
  factories[id](require, module, module.exports, register, register)
  cache.set(id, module.exports)
  return module.exports
}

function cssUnits(value) {
  return value.replace(/(-?\d*\.?\d+)rpx/g, 'calc($1 * var(--rpx))')
}

function styles(css, scope = ':where(#screen)') {
  return cssUnits(css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/([^{}]+){/g, (_, selectors) =>
    selectors.split(',').map(raw => {
      const selector = raw.trim().replace(/(^|[\s>+~])image\b/g, '$1img').replace(/(^|[\s>+~])switch\b/g, '$1input[role=switch]')
      return selector === 'page' ? '#screen' : scope + ' ' + selector
    }).join(',') + '{'))
}

function bind(value, data) {
  if (typeof value !== 'string' || !value.includes('{{')) return value
  const full = /^{{((?:(?!}})[\s\S])*?)}}$/.exec(value)
  if (full) return bindings[full[1].trim()](data)
  return value.replace(/{{([\s\S]*?)}}/g, (_, key) => bindings[key.trim()](data) ?? '')
}

function setData(patch, done) {
  for (const [key, value] of Object.entries(patch)) {
    const names = key.replace(/\[(\d+)\]/g, '.$1').split('.')
    let obj = this.data
    for (const name of names.slice(0, -1)) obj = obj[name] ||= {}
    obj[names.at(-1)] = value
  }
  if (this === topPage()) scheduleRender()
  if (done) queueMicrotask(() => done.call(this))
}

function component(tag, attrs) {
  const id = 'components/' + tag + '/index'
  const definition = load(id)
  const state = { ...definition.methods, data: { ...definition.data, ...attrs }, setData }
  definition.lifetimes.attached.call(state)
  const wrapper = document.createElement(tag)
  children(wrapper, bundle.views[id].nodes, state.data, state)
  return wrapper
}

function picker(attrs) {
  const typed = ['date', 'time'].includes(attrs.mode)
  const control = document.createElement(typed ? 'input' : 'select')
  if (typed) {
    control.type = attrs.mode
    if (attrs.start) control.min = attrs.start
    if (attrs.end) control.max = attrs.end
    control.onclick = event => event.currentTarget.showPicker?.()
  } else {
    attrs.range.forEach((entry, i) => control.add(new Option(attrs['range-key'] ? entry[attrs['range-key']] : entry, i)))
  }
  control.value = attrs.value
  control.disabled = !!attrs.disabled
  if (attrs['aria-label']) control.setAttribute('aria-label', attrs['aria-label'])
  return control
}

function element(tag, props, state) {
  const htmlTag = { image: 'img', switch: 'input', checkbox: 'input', navigator: 'button' }[tag] || tag
  const node = document.createElement(htmlTag)
  const checkbox = tag === 'switch' || tag === 'checkbox'
  if (checkbox) {
    node.type = 'checkbox'
    node.checked = !!props.checked
    if (tag === 'switch') node.setAttribute('role', 'switch')
  } else if (tag === 'image') {
    const src = bundle.images[props.src] || props.src
    if (/^(data:image\/|blob:)/.test(src)) node.src = src
    node.alt = ''
    node.style.objectFit = props.mode === 'aspectFill' ? 'cover' : 'contain'
  } else if (tag === 'input' || tag === 'textarea') {
    node.value = props.value ?? ''
    node.autocomplete = 'off'
    node.spellcheck = false
    if (props.type === 'digit') node.inputMode = 'decimal'
    if (props.type === 'number') node.inputMode = 'numeric'
    if (props.maxlength) node.maxLength = +props.maxlength
    if (props.placeholder) node.placeholder = props.placeholder
  }
  if (tag === 'navigator') node.onclick = () => wx.navigateTo({ url: props.url })
  if (props.disabled) node.disabled = true
  if (props.hidden) node.hidden = true
  if (props.style) node.style.cssText += cssUnits(props.style)
  for (const [key, value] of Object.entries(props)) {
    if (/^(class$|id$|data-|aria-)/.test(key)) node.setAttribute(key, value ?? '')
    const match = /^(bind|catch):?(tap|input|change|confirm)$/.exec(key)
    if (!match) continue
    const event = { tap: 'onclick', input: 'oninput', change: 'onchange', confirm: 'onkeydown' }[match[2]]
    if (match[2] === 'tap') node.dataset.tap = ''
    node[event] = e => {
      if (match[1] === 'catch') e.stopPropagation()
      if (event === 'onkeydown' && (e.key !== 'Enter' || e.isComposing)) return
      const valueOfEvent = checkbox ? e.target.checked : e.target.value
      state[value]({ currentTarget: e.currentTarget, target: e.target, detail: { value: valueOfEvent } })
    }
  }
  return node
}

function children(parent, nodes, data, state) {
  let matched = false
  for (const item of nodes) {
    if (typeof item === 'string') {
      parent.append(String(bind(item, data) ?? ''))
      continue
    }
    const { tag, props } = item
    if (props['wx:for']) {
      const attrs = { ...props }
      delete attrs['wx:for']
      const list = bind(props['wx:for'], data) || []
      list.forEach((entry, i) => children(parent, [{ ...item, props: attrs }], {
        ...data, [props['wx:for-item'] || 'item']: entry, [props['wx:for-index'] || 'index']: i
      }, state))
      continue
    }
    if (props['wx:if']) {
      matched = !!bind(props['wx:if'], data)
      if (!matched) continue
    } else if (props['wx:elif']) {
      if (matched) continue
      matched = !!bind(props['wx:elif'], data)
      if (!matched) continue
    } else if (props['wx:else'] && matched) continue
    if (tag === 'template') {
      if (props.is) {
        const template = bundle.views[state.route].nodes.find(x => x.tag === 'template' && x.props.name === props.is)
        children(parent, template.children, data, state)
      }
      continue
    }
    if (tag === 'block') {
      children(parent, item.children, data, state)
      continue
    }
    const attrs = {}
    for (const [key, value] of Object.entries(props)) {
      if (!key.startsWith('wx:')) attrs[key] = bind(value, data)
    }
    if (tag === 'bottom-nav' || tag === 'voice-input') {
      parent.append(component(tag, attrs))
      continue
    }
    const node = element(tag, attrs, state)
    children(node, item.children, data, state)
    if (tag === 'picker') node.append(picker(attrs))
    parent.append(node)
  }
}

// 保留已聚焦的输入框、中文输入法组合状态、滚动位置和系统日期选择器。
function reconcile(parent, fragment) {
  const fresh = Array.from(fragment.childNodes)
  fresh.forEach((node, i) => {
    const old = parent.childNodes[i]
    if (!old) return parent.append(node)
    if (old.nodeName !== node.nodeName) return old.replaceWith(node)
    if (node.nodeType === Node.TEXT_NODE) {
      if (old.data !== node.data) old.data = node.data
      return
    }
    for (const key of old.getAttributeNames()) if (!node.hasAttribute(key)) old.removeAttribute(key)
    for (const attr of node.attributes) if (old.getAttribute(attr.name) !== attr.value) old.setAttribute(attr.name, attr.value)
    for (const key of ['onclick', 'oninput', 'onchange', 'onkeydown']) old[key] = node[key]
    reconcile(old, node)
    if ('value' in old && old.value !== node.value) old.value = node.value
    if ('checked' in old) old.checked = node.checked
  })
  while (parent.childNodes.length > fresh.length) parent.lastChild.remove()
}

function scheduleRender() {
  if (scheduled) return
  scheduled = true
  queueMicrotask(() => {
    scheduled = false
    const page = topPage()
    const tree = document.createDocumentFragment()
    children(tree, bundle.views[page.route].nodes, page.data, page)
    reconcile(main, tree)
  })
}

function showPage(page, options) {
  const view = bundle.views[page.route]
  main.replaceChildren()
  byId('back').hidden = pages.length < 2
  title.textContent = view.title
  byId('wxstyles').textContent = [
    styles(bundle.base), styles(view.css),
    styles(bundle.views['components/bottom-nav/index'].css, '#screen bottom-nav'),
    styles(bundle.views['components/voice-input/index'].css, '#screen voice-input')
  ].join('\n')
  roles.replaceChildren(new Option('登录或注册', ''))
  for (const user of api.accounts()) {
    roles.add(new Option((user.role === 'doctor' ? '医生' : '患者') + ' · ' + user.name, user.id))
  }
  roles.value = api.me()?.id || ''
  if (options) page.onLoad?.(options)
  if (topPage() !== page) return
  page.onShow?.()
  scheduleRender()
  requestAnimationFrame(() => {
    if (page === topPage()) main.scrollTop = page.scroll || 0
  })
}

function openPage({ url }, replace = 0) {
  const [path, query] = url.split('?')
  const route = path.replace(/^\//, '')
  if (topPage()) {
    topPage().scroll = main.scrollTop
    topPage().onHide?.()
  }
  while (replace-- > 0 && pages.length) pages.pop().onUnload?.()
  const definition = load(route)
  const page = { ...definition, data: structuredClone(definition.data), route, setData }
  pages.push(page)
  showPage(page, Object.fromEntries(new URLSearchParams(query)))
}

function goBack() {
  if (pages.length < 2) return
  pages.pop().onUnload?.()
  showPage(topPage())
}

function notify({ title, duration = 1900 }) {
  clearTimeout(toastTimer)
  toast.textContent = title
  toast.hidden = false
  toastTimer = setTimeout(() => { toast.hidden = true }, duration)
}

function promptUser(heading, message, buttons, image) {
  panel.replaceChildren()
  main.inert = true
  modal.hidden = false
  if (heading) panel.append(Object.assign(document.createElement('h2'), { textContent: heading }))
  if (message) panel.append(Object.assign(document.createElement('p'), { textContent: message }))
  if (image) panel.append(Object.assign(document.createElement('img'), { src: image }))
  for (const [label, handler, color] of buttons) {
    const button = document.createElement('button')
    button.textContent = label
    if (color) button.style.color = color
    button.onclick = () => {
      modal.hidden = true
      main.inert = false
      panel.replaceChildren()
      handler?.()
    }
    panel.append(button)
  }
  panel.querySelector('button').focus()
}

function chooseMedia({ success, fail }) {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = 'image/jpeg,image/png,image/webp'
  input.oncancel = () => fail({ errMsg: 'cancel' })
  input.onchange = () => {
    const file = input.files[0]
    if (!file || !/^image\/(jpeg|png|webp)$/.test(file.type)) return fail({ errMsg: 'format' })
    success({ tempFiles: [{ tempFilePath: URL.createObjectURL(file), size: file.size }] })
  }
  input.click()
}

const compressedSizes = new Map()
async function compressImage({ src, quality, success, fail }) {
  try {
    const source = new Image()
    source.src = src
    await source.decode()
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, 2048 / Math.max(source.width, source.height))
    canvas.width = Math.round(source.width * scale)
    canvas.height = Math.round(source.height * scale)
    canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height)
    const file = await new Promise(done => canvas.toBlob(done, 'image/jpeg', quality / 100))
    const tempFilePath = URL.createObjectURL(file)
    compressedSizes.set(tempFilePath, file.size)
    URL.revokeObjectURL(src)
    success({ tempFilePath })
  } catch {
    fail()
  }
}

const wx = {
  reLaunch: options => openPage(options, pages.length),
  redirectTo: options => openPage(options, 1),
  navigateTo: options => openPage(options),
  navigateBack: goBack,
  setNavigationBarTitle: opts => { title.textContent = opts.title },
  getStorageSync: key => storage.get(key),
  setStorageSync: (key, value) => storage.set(key, value),
  pageScrollTo: ({ selector, scrollTop }) => queueMicrotask(() => {
    if (selector) main.querySelector(selector)?.scrollIntoView({ block: 'start' })
    else main.scrollTop = scrollTop || 0
  }),
  stopPullDownRefresh() {},
  showToast: notify,
  showLoading: notify,
  hideLoading() { toast.hidden = true },
  showModal({ title, content, confirmText, cancelText, confirmColor, showCancel, success }) {
    const actions = [[confirmText || '确定', () => success?.({ confirm: true }), confirmColor]]
    if (showCancel !== false) actions.push([cancelText || '取消', () => success?.({ confirm: false, cancel: true }), '#536a64'])
    promptUser(title, content, actions)
  },
  showActionSheet({ itemList, success, fail }) {
    const options = itemList.map((text, tapIndex) => [text, () => success({ tapIndex })])
    promptUser('', '', [...options, ['取消', () => fail?.({ errMsg: 'cancel' }), '#536a64']])
  },
  async setClipboardData({ data }) {
    try {
      await navigator.clipboard.writeText(data)
      notify({ title: '已复制' })
    } catch {
      promptUser('请手动复制', data, [['知道了']])
    }
  },
  chooseMedia, compressImage,
  getFileSystemManager: () => ({
    getFileInfo({ filePath, success, fail }) {
      if (!compressedSizes.has(filePath)) return fail()
      success({ size: compressedSizes.get(filePath) })
    }
  }),
  previewImage: ({ urls }) => promptUser('', '', [['关闭']], urls[0])
}

const api = Object.assign({ demo: true }, load('lib/demo'))
load('app')
app.onLaunch()
roles.onchange = () => {
  modal.hidden = true
  main.inert = false
  panel.replaceChildren()
  toast.hidden = true
  if (roles.value) return app.enter(api.switchUser(roles.value))
  api.logout()
  wx.reLaunch({ url: '/pages/login/index' })
}
byId('back').onclick = goBack
function resize() {
  main.style.setProperty('--rpx', main.clientWidth / 750 + 'px')
}
new ResizeObserver(resize).observe(main)
resize()
wx.reLaunch({ url: '/pages/login/index' })

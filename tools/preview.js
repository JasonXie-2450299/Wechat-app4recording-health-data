// node tools/preview.js — 仅编译本项目使用的 WXML 子集，不打包线上接口、密钥或本地配置。
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname, '..', 'miniprogram')
const output = path.resolve(__dirname, '..', 'preview', '心安手记.html')
const file = name => path.join(root, name)
const read = name => fs.readFileSync(file(name), 'utf8').replace(/^\uFEFF/, '')
const tool = name => fs.readFileSync(path.join(__dirname, name), 'utf8')
const json = value => JSON.stringify(value).replace(/</g, '\\u003c')
const expressions = new Map()

// 编译期收集源码里的表达式。预览时不把用户文本作为 JavaScript 或 HTML 执行。
function collect(text) {
  for (const match of text.matchAll(/{{([\s\S]*?)}}/g)) {
    const expression = match[1].trim()
    expressions.set(expression, 'function(data) { with (data) { return (' + expression + ') } }')
  }
  return text
}

function parse(source) {
  const root = { children: [] }
  const stack = [root]
  const text = value => {
    if (value.trim()) stack.at(-1).children.push(collect(value.replace(/\s+/g, ' ')))
  }
  source = source.replace(/<!--[\s\S]*?-->/g, '')
  let start = 0
  for (const match of source.matchAll(/<(\/?)([\w-]+)((?:[^>"']|"[^"]*"|'[^']*')*)>/g)) {
    text(source.slice(start, match.index))
    start = match.index + match[0].length
    const [, closing, tag, raw] = match
    if (closing) {
      if (stack.pop().tag !== tag) throw Error('WXML 结束标签不匹配 ' + tag)
      continue
    }
    const props = {}
    for (const attr of raw.matchAll(/([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g)) {
      props[attr[1]] = collect((attr[2] ?? attr[3] ?? 'true').replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>'))
    }
    const item = { tag, props, children: [] }
    stack.at(-1).children.push(item)
    if (!raw.endsWith('/')) stack.push(item)
  }
  text(source.slice(start))
  if (stack.length !== 1) throw Error('WXML 标签未闭合')
  return root.children
}

const resources = { views: {}, images: {}, base: '' }
const modules = []
function include(id) {
  modules.push(json(id) + ': function(require, module, exports, Page, Component) {\n' + read(id + '.js') + '\n}')
}
function includeView(id) {
  include(id)
  const config = JSON.parse(read(id + '.json'))
  resources.views[id] = {
    title: config.navigationBarTitleText || '心安手记',
    css: read(id + '.wxss'), nodes: parse(read(id + '.wxml'))
  }
}
for (const id of ['app', 'lib/demo', 'pages/entry/metrics', 'pages/history/report']) include(id)
for (const name of ['login', 'home', 'entry', 'history', 'care', 'questions', 'profile', 'privacy']) {
  includeView('pages/' + name + '/index')
}
includeView('components/bottom-nav/index')
includeView('components/voice-input/index')
resources.base = read('app.wxss')
for (const name of fs.readdirSync(file('assets'))) {
  if (!/\.png$/.test(name)) continue
  resources.images['/assets/' + name] = 'data:image/png;base64,' + fs.readFileSync(file('assets/' + name)).toString('base64')
}
const source = [
  'const bundle = ' + json(resources),
  'const factories = {' + modules.join(',\n') + '}',
  'const bindings = {' + [...expressions].map(([key, fn]) => json(key) + ': ' + fn).join(',\n') + '}',
  tool('preview-browser.js')
].join('\n')
const html = tool('preview-shell.html').replace('/*BUNDLE*/', () => source.replace(/<\/script/ig, '<\\/script'))
fs.mkdirSync(path.dirname(output), { recursive: true })
fs.writeFileSync(output, html)
console.log(output, fs.statSync(output).size, 'bytes')

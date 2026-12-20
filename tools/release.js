/* Produces a separate WeChat upload project. No credentials other than the public app ID. */
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname, '..')
const read = name => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'))
const project = read('project.config.json')
const cloud = process.argv[2] === '--anyservice'
const [appid, origin, contact, voiceVersion] = cloud
  ? [project.appid, null, ...process.argv.slice(3)]
  : process.argv.slice(2)
const route = cloud ? require('../miniprogram/config').anyservice : null
if (!/^wx[0-9a-f]{16}$/i.test(appid || '') ||
    (cloud ? !route?.env || !/^[a-z0-9]+$/.test(route.service) :
      !/^https:\/\/(?:[a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}$/.test(origin || '')) ||
    !contact?.trim() ||
    (voiceVersion && !/^\d+\.\d+\.\d+$/.test(voiceVersion))) {
  console.error('node tools/release.js --anyservice "机构名及隐私联系方式" [已授权的同声传译插件版本]')
  process.exit(1)
}
const app = read('miniprogram/app.json')
const config = { demo: false, voice: !!voiceVersion, base: cloud ? '' : origin + '/api/v1', contact }
if (cloud) config.anyservice = { env: route.env, service: route.service }
if (voiceVersion) app.plugins = { WechatSI: { provider: 'wx069ba97219f66d99', version: voiceVersion } }
project.appid = appid
const target = fs.mkdtempSync(path.join(root, 'release-'))
const write = (name, value) => fs.writeFileSync(path.join(target, name),
  (typeof value === 'string' ? value : JSON.stringify(value, null, 2)) + '\n')
const copy = name => fs.cpSync(path.join(root, 'miniprogram', name), path.join(target, 'miniprogram', name),
  { recursive: true, filter: file => fs.statSync(file).isDirectory() || /\.(js|wxss|wxml|json|png)$/.test(file) })
for (const name of ['pages','components','assets','app.js','app.wxss','lib/remote.js','lib/anyservice.js','sitemap.json']) copy(name)
write('project.config.json', project)
write('miniprogram/app.json', app)
write('miniprogram/config.js', 'module.exports = ' + JSON.stringify(config))
write('miniprogram/lib/api.js', "module.exports = require('./remote')")
console.log(target)

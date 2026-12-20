# 心安手记 · 服务器与微信接入

## 已部署的私有服务

当前服务器使用 Ubuntu 24.04、Python 3.12 和 SQLite。检查时未发现运行中的 MySQL 或 PostgreSQL 服务，已有数据库文件属于其他应用。本项目沿用系统 SQLite，新建独立数据库，未改动现有网站、数据库、Caddy 配置或防火墙。服务运行在专用系统账号下，未对公网开放，未将任何微信密钥或 SSH 口令放入代码。

| 项目 | 位置 |
| --- | --- |
| 应用与虚拟环境 | `/opt/xinan-health/` |
| 独立数据库 | `/var/lib/xinan-health/data.sqlite3` |
| 服务配置和加密密钥 | `/etc/xinan-health.env`，仅 root 可读 |
| AnyService 环境和回源凭证 | `/etc/xinan-anyservice.env`，仅 root 可读 |
| 接入方式 | 腾讯云 Lighthouse 内网，`10.0.0.10:8921` |
| systemd 单元 | `/etc/systemd/system/xinan-health.service` |
| 服务器本机健康检查 | `http://127.0.0.1:8921/api/v1/health` |

基本信息保存在现有加密用户资料的 `basics` 字段内，体重用独立的 `weight` 记录保存。两者均无需变更表结构。更新服务器时成对部署 `backend/app.py` 和 `backend/validation.py`，重启服务后再更新微信客户端。回退时须保留 `public()` 中对可返回字段的限制，避免旧代码将基本信息带入登录、绑定列表或问答。可在隔离测试库运行 `python -m unittest discover -s backend` 验证授权、清空和解绑行为。

在服务器本机检查服务。

```bash
sudo systemctl is-active xinan-health
sudo systemctl is-enabled xinan-health
curl -fsS http://127.0.0.1:8921/api/v1/health
ss -lnt | grep ':8921'
```

当前预期返回 `{"auth":"anyservice","ok":true,"wechatConfigured":true}`。这只说明服务端配置已载入，仍须通过微信验证。后端禁止使用演示账号或指定用户 ID 代替微信登录。此阶段不应向真实患者开放。

如需重装或升级，先备份数据库和密钥，将项目中的 backend、deploy 两个目录放在服务器同一上级目录，在该目录执行 `sudo bash deploy/install.sh`。需有 Python 3、venv、curl、systemd，安装过程会创建专用系统账号、虚拟环境、目录及服务，保留已存在的环境文件与数据。表结构变更需另做数据库迁移。更新前请核对依赖来源与版本。

## 医生核验

新医生先通过微信注册，在「我的」查看医生码。请由机构管理员线下核对执业资质、姓名、医院和科室，确认登录者为本人。仅拿到六位码无法证明执业身份。请勿将服务器登录权限交给普通医生。

下列命令中的 `123456` 应替换为实际医生码。在服务器终端运行管理员命令。先 check 核对资料，检查无误且线下核验通过后再执行 verify。

```bash
sudo bash -c 'set -a; source /etc/xinan-health.env; set +a; exec /opt/xinan-health/venv/bin/python /opt/xinan-health/admin.py check 123456'
sudo bash -c 'set -a; source /etc/xinan-health.env; set +a; exec /opt/xinan-health/venv/bin/python /opt/xinan-health/admin.py verify 123456'
```

如医生停用，管理员可将命令中的 verify 改成 revoke。该操作会关闭问答并解除名下全部绑定，同时永久删除对应问答，患者的个人记录保留。操作前请确认影响范围及记录留存要求。

## 现有腾讯云接入

已在 [CloudBase 的 AnyService 列表](https://tcb.cloud.tencent.com/dev?envId=xinan-shouji-d6ghcd7lec816f60c#/any-service)创建「心安手记」。服务标识为 `xinanhealth`，小程序 AppID 为 `wx54671bb939dd0948`。服务器只监听回环和本机内网地址，systemd 单元保留回环和原有内网规则，另外逐个放行实测网关 IP。腾讯云控制台显示 Lighthouse HTTP 内网回源，未开通公网访问，不得将该配置改作公网明文转发。真实患者试点前需评估内网传输保护和信任边界。

服务端使用[腾讯云转发的身份字段](https://docs.cloudbase.net/anyservice/usage)，必须同时验证来源凭证。微信小程序不接触回源凭证或 AppSecret。体验环境经微信开发者工具和手机预览登录实测通过，无付费升级。后续使用需核对环境有效期及[腾讯云套餐说明](https://cloud.tencent.com/document/product/876/140498)。

### 本次微信联调的排查结果

1. 手机和模拟器同报超时 `-1` 时，先看本机健康检查。若本机返回 200，再对照微信检查时间，只核对内网 8921 的 TCP 握手。若反复收到连接请求却无握手回应，检查云端规则、主机规则与 `systemctl show xinan-health -p IPAddressAllow -p IPAddressDeny -p DropInPaths`。不要据此向公网开放端口。
2. 本次在同一轻量实例上，微信测试观测到 `11.163.6.208`、`11.163.6.212`、`11.163.6.216`、`11.163.6.220`。四个来源分别按 /32 授权。这些是本环境的实测结果，平台没有承诺地址固定。回源地址轮换后可能需要重新核验。不要放行整个网段或直接套用于其他主机。
3. 若健康检查通过但登录报「无法验证云服务来源」，先核对专用回源凭证。本次网关在完整凭证前再加了一次 Basic。后端仅兼容一个或两个准确的 Basic 前缀，仍须验证完整密钥、AppID、环境、服务名和微信身份。排查时禁止记录请求头原文，不要把来源 IP 当成用户身份。
4. 每次调整后，同时验证本机健康检查 200、无凭证登录 403 和真实微信登录。新用户看到身份选择页即已通过登录，排查时无需提交诊疗或注册资料。

### 检查与恢复

以下命令仅在重建或恢复时使用，当前服务器已执行过配置。迁移主机先恢复服务器密钥和数据库，并以新主机内网地址替换示例。更新时保留 `/etc/xinan-anyservice.env` 和 `/etc/systemd/system/xinan-health.service.d/` 中的 `anyservice.conf`、`origin-peers.conf`、`verified-origin-212.conf`。下面的 listen 命令只写监听配置。同一实例从空目录恢复时，还需在核实来源后恢复后两份单地址配置，执行 `sudo systemctl daemon-reload` 并重启 `xinan-health`。

```bash
sudo python3 /opt/xinan-health/anyservice.py prepare wx54671bb939dd0948 xinan-shouji-d6ghcd7lec816f60c xinanhealth
sudo python3 /opt/xinan-health/anyservice.py listen 10.0.0.10
```

如需恢复为仅本机访问，执行 `sudo python3 /opt/xinan-health/anyservice.py local`。在私密终端用 `sudo python3 /opt/xinan-health/anyservice.py credential` 可读取专用 Basic 回源凭证整行，仅限授权管理员在腾讯云「源站访问凭证」中配置。不要粘贴到聊天、仓库或前端。重新部署时务必核对来源地址、密码强度、端口和内网范围。

### 微信开发者工具联调

1. 导入包含 project.config.json 的目录，登录具备该 AppID 开发权限的微信账号，确认使用已有环境 `xinan-shouji-d6ghcd7lec816f60c`。如遇环境权限问题，参照[腾讯云官方关联步骤](https://docs.cloudbase.net/quick-start/create-env)确认微信公众平台与腾讯云账号关联，扫码授权由管理员本人完成。
2. 登录页选择「检查云端连接」。成功后用微信登录，首次应进入注册页。检查失败时核对环境、套餐能力、服务标识和回源端口。出现“无法验证云服务来源”需核对 Basic 凭证。若提示未关联，先检查 AppID、云环境与微信平台转发字段，再处理账号权限。不要关闭后端鉴权。
3. 请用两名测试者验证注册、线下医生核验、绑定审批、照片、问答、权限撤销和注销。联调仅用虚构数据。真实登录和语音插件尚未完成真机验证。

### 准备正式发布

1. 由运营机构核对服务类目、资质、[小程序备案](https://www.miit.gov.cn/zwgk/zcwj/wjfb/tz/art/2023/art_920db564162e4312916a01bed6540ad8.html)、医生核验、隐私指引和运营方联系方式。API 免自备域名并不免除小程序本身的备案和审核。
2. 按需在小程序后台添加[微信同声传译插件](https://mp.weixin.qq.com/wxopen/pluginbasicprofile?action=intro&appid=wx069ba97219f66d99)，确认主体支持、版本、授权与数据处理条款。构建命令最后可附上已获授权的插件版本。默认仅提示键盘语音。
3. 用机构真实联系方式替换以下示例。导入输出的独立工程目录，复核已移除演示数据，隐私说明与机构实际处理方式一致。征得运营方同意后再上传和提交审核。上线后检查小程序名称搜索可见性，保留内部页面禁止索引设置。

```powershell
node tools/release.js --anyservice "机构名称及隐私联系方式"
```

## 进入患者试点前

- 更换曾经在聊天或其他不安全渠道中共享的 SSH 口令。优先使用密钥登录，并在保留可用回退的情况下核实新的登录方式。禁止把应用凭证放入源代码、截图或日志。
- 部署使用 Fernet 加密个人资料、健康内容、问答正文和照片。数据库仍保存时间、关系、医生码、状态及访问审计等元数据。微信标识以带密钥的摘要关联，令牌以摘要存储。加密密钥位于同一服务器，主机管理员仍有权访问，需评估共享主机和管理员的风险。
- 生产前建立分离存放的密钥备份、数据库在线备份、恢复演练和异常访问告警。数据库为 WAL 模式，运行时用 SQLite 备份接口获取一致快照。**不要直接改动或丢失 HEALTH_KEY**，否则现有数据无法解密，账号映射也会变化。当前安装未配置自动备份。
- 建立明确的保存期限及删除流程，包括访问日志、离线备份与终端临时照片。明确医生查阅管理、个人权利申请和安全事件处置责任。当前审计数据不会随账号注销一并删除，尚未设置自动清理。反向代理日志应避免记录身份令牌、正文、照片和可识别患者的查询串。
- 当前支持同一账号一次有效登录、接口限流与角色检查。仍需结合预计人数对数据库写入、照片存储、登录限流和接口容量进行压测，完成安全审查。以上步骤和代码均不构成上线合规认证。

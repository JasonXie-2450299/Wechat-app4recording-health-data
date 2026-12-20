# 心安手记 · 接口约定

小程序页面引用 `const api = require('../../lib/api')`。所有 ID 为字符串。异步失败抛出 Error，message 是可直接显示的中文。HTTP 前缀 /api/v1，成功直接返回 JSON，失败 {error:中文}。日期按北京时间。

- api.demo 是布尔值。api.me() 同步取当前用户或 null。用户 {id,name,role:'patient'|'doctor',code:医生6位数字字符串或null,verified:bool,qaEnabled:bool,clinic:医院科室字符串}。
- api.login() 在 AnyService 模式下通过网关凭证及微信身份校验获取会话，在直连 HTTPS 模式下以 wx.login code 换取会话，返回用户或 null（未注册）。api.register({role,name,clinic,consent:true}) 返回用户。api.logout()。演示版另有 api.accounts() 同步返回可切换用户数组，api.switchUser(id) 同步切换当前用户返回用户对象。演示默认未登录，在登录页可选示例身份或注册。医生注册默认未核验，正式版由运营方后台核验，演示版注册自动通过。
- api.get(path) / api.post(path, body={}) 都返回 Promise，path 含前导 /，无前缀。演示版 demo.js 导出 {me,login,register,logout,accounts,switchUser,get,post,createRecord,photo}，参数及返回值均相同，演示退出保留内存数据。以下 GET/POST 均指这两个函数。
- GET /care 返回 {user:当前用户,links:[{id,status:'pending'|'active',doctor:用户,patient:用户,createdAt:'YYYY-MM-DD HH:mm',unanswered:未答数,questionCount:总提问数}]}，最新在前。GET /doctors/123456 返回已核验医生用户。POST /links {code,doctorId,consent:true} 需与查找结果一致。POST /links/{id}/approve 或 /reject（医生），/cancel（患者），/unbind（双方）。POST /qa {enabled:bool} 医生更新开关。写操作返回 {ok:true}，通过重载 GET /care 刷新，api 内部取 /care 时同步更新 me()。拒绝和取消后可重新申请，多医生。解绑删除双方的本次问答，医生无权继续读数据，重绑新会话。
- GET /basics 返回患者本人的基本信息。医生仅在有效绑定期间可通过 GET /basics?patientId=xxx 读取。响应仅含已填项，如 `{"height":164.5,"birthYear":1964,"sex":"女"}`。未填写时返回 `{}`。登录、绑定列表和问答中的用户对象均不含这些字段。
- POST /basics 仅限患者本人。请求体和响应体均为基本信息对象，整组替换，传 `{}` 可清空。height 为厘米，范围 (0,300]，birthYear 为 1900 至北京当前年份的整数，sex 可选男或女。不填写的字段直接省略。加密保存在用户资料中，不随时间增加历史条目。
- GET /links/{id}/questions 返回 {link:上面的链接对象, questions:[{id,text,createdAt,answer:字符串或null,answeredAt:时间或null}]} 仅 active，倒序。POST /links/{id}/questions {text} 患者提问，POST /questions/{id}/answer {text} 医生答一次，限 500 字。关闭仅阻止新增问题。返回 {ok:true}。
- GET /records 或 /records?patientId=xxx，返回记录数组，按 recordedAt 倒序，默认首 100 条。支持 &offset=100&limit=100，最多 100 条/次。个人历史建议按需加载，选定时间范围确保加载完整。POST /records/{id}/delete 删除本人记录，返回 {ok:true}。api.createRecord(record, photoPath可选) 返回新记录。api.photo(recordId) 返回 Promise<图片临时本地路径>。记录 {id,type,recordedAt:'YYYY-MM-DD HH:mm',data:{...},note:字符串,hasPhoto:bool}，创建时省略 id,hasPhoto，note 最多 500 字。data 类型如下，选填字段无值时忽略，数字用 number。
- pressure {sys,dia,pulse可选} mmHg，整数范围 sys 30–350 dia 10–250 sys>dia pulse 20–300
- glucose {value,period:'空腹'|'餐后'|'睡前'|'其他'} mmol/L 范围 0.1–100
- weight {weight} kg，范围 (0,1000]，支持小数。每次新建独立的带时间记录，可写备注。修改或清空基本信息不会删除体重记录。
- lipid {tc,tg,ldl,hdl} mmol/L 至少一项，0–100
- renal {creatinine,egfr,uricAcid} 至少一项，缺项省略，0–99999 仅为录入限制。血肌酐 creatinine 和尿酸 uricAcid 使用 μmol/L，估算肾小球滤过率 egfr 使用 mL/min/1.73m²。按化验单输入数值，不计算、不换算单位。recordedAt 为化验时间。
- medicine {name:药名可选最多60字,dose:数量可选 0.01–9999,unit:'片'|'粒'|'毫升'|'袋'|'支'|'毫克'|'单位'|'次' 可选,category:'降压'|'降糖'|'调脂'|'其他' 可选} 有药名或照片即可，剂量填写时须有单位
- symptom {change:'无不适'|'新出现'|'改善'|'无变化'|'加重',detail:可选最多500字}

## 当前传输方式

微信工程的默认传输方式为 [CloudBase AnyService](https://docs.cloudbase.net/anyservice/usage)。`wx.cloud.init` 初始化一次，接口通过 `wx.cloud.callContainer` 发往 `X-WX-SERVICE: tcbanyservice`、`X-AnyService-Name: xinanhealth`，业务路径加 `/api/v1`。云端不可用时停止请求。

- `GET /health` 返回服务状态和鉴权模式，无需登录，只用于连通性检查。
- `POST /login` 请求体为空对象。服务端先验证回源凭证和平台转发的 AppID、环境 ID、服务标识、OpenID，再生成 12 小时会话。后续接口附带 `X-Health-Session` 原始令牌，每次验证会话与平台身份一致。客户端不能指定 OpenID。回源凭证不进入小程序。
- 每张照片至多 5 MiB。按原始 384 KiB 分块后用 Base64 编码，向 `POST /photo-parts` 发送 `{uploadId,index,total,chunk}`。uploadId 是 32 位小写十六进制随机字符串，index 从 0 开始。未完成的照片在 15 分钟后失效，下次上传时清理。每位患者最多暂存 3 张，每分钟最多提交 60 块。
- 最后调用 `POST /records`，在 JSON 顶层加 uploadId。同一事务内完成归属校验、重组、图像净化、记录保存、分块清除。下载通过 `GET /records/{id}/photo-parts/{index}` 逐块返回 `{total,chunk}`，每块独立验证权限。预览副本保留约一分钟，退出、解绑、注销或删除时主动清理，启动时再次尝试清理。

## 备用 HTTPS 方式及通用操作

- `GET /health` 返回服务状态和微信凭证是否已配置，未配置仍可健康检查。
- `POST /login` 传 `{code}`，由服务端向微信换取身份，返回 `{token,user}`。其余请求加 `Authorization: Bearer <token>`，会话有效期 12 小时，重新登录撤销之前的会话。本机仅内存保留令牌。
- `POST /register` 传上述注册参数。仅限登录后尚未注册的账号调用。患者敏感数据同意、医生资料授权在界面分开确认，注册请求提交 consent 标识，服务记录版本与时间。
- `POST /records` 无相片时传 JSON，有相片时以 multipart/form-data 上传。record 为记录 JSON 字符串，photo 为单张不超过 5 MB 的 JPEG、PNG 或 WebP 文件。服务端检查格式、像素上限，重新编码并加密。读取 `GET /records/{id}/photo` 时重新验证本人或有权的医生身份，返回 JPEG。
- `POST /logout` 注销当前会话。`POST /account/delete` 注销本人账号并级联删除本人的记录、照片、关联和问答。其他人的独立记录不受影响。

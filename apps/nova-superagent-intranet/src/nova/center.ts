/** 一个项目的共享工作台。只有登录代理能提交身份；Host 管理 API 仍仅供本机使用。 */
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { latestReport } from '../core/model.ts'
import { ticketStage } from '../core/index.ts'
import type { HttpHost } from '../app/http.ts'
import { credential, type NovaDeployment } from './config.ts'
import { decide, drafts } from './actions.ts'
import { teams } from './team.ts'
import { lxReceipts } from './lanxin-native.ts'
import { approveReply } from './source.ts'
import { family } from '../kv.ts'

const root='/nova-center'
const approvals=family<{ user:string;at:string }>('nova:v2:reply:')
const esc=(v:unknown)=>String(v??'').replace(/[&<>"']/g,c=>({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]!))
const digest=(s:string)=>createHash('sha256').update(s).digest()
const when=()=>new Date().toISOString()
const msg=(s:string)=>'<p>'+esc(s)+'</p>'
const pre=(v:unknown)=>'<pre>'+esc(typeof v==='string'?v:JSON.stringify(v,null,2))+'</pre>'
function page(res:ServerResponse, code:number, title:string, body:string) {
  res.writeHead(code,{ 'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
    'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    'Referrer-Policy':'no-referrer' })
  res.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
    '<title>'+esc(title)+'</title><style>*{box-sizing:border-box}body{margin:auto;max-width:980px;padding:32px 20px;color:#203047;background:#f5f7fa;font:16px/1.6 system-ui,sans-serif}nav,section{padding:18px 22px;background:white;border:1px solid #d5dce6;border-radius:10px;margin-bottom:14px}a{color:#145294}h1{font-size:1.55rem}h2{font-size:1.1rem}label{display:block;margin:.6em 0}textarea,select,input{font:inherit;max-width:100%}textarea{width:100%;min-height:6em}button{background:#164e80;color:white;padding:7px 14px;border:0;border-radius:5px;cursor:pointer;margin:3px}pre{max-height:34em;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font-size:.9rem}small{color:#4a5868}</style>'+
    '<nav><a href="'+root+'">项目共享工作台</a></nav><h1>'+esc(title)+'</h1>'+body+'</html>')
}
const hidden=(k:string,v:string)=>'<input type="hidden" name="'+k+'" value="'+esc(v)+'">'
function form(op:string, fields:string, label:string) {return '<form method="post" action="'+root+'">'+hidden('op',op)+fields+'<button>'+esc(label)+'</button></form>'}
function ref(ticket:string) {return root+'?ticket='+encodeURIComponent(ticket)}
async function fields(req:IncomingMessage) {
  if (req.headers['content-type']?.split(';')[0]!=='application/x-www-form-urlencoded') throw new Error('需要浏览器表单')
  const chunks:Buffer[]=[]; let size=0
  for await (const chunk of req) {const b=Buffer.from(chunk);size+=b.length;if(size>100000)throw new Error('表单过大');chunks.push(b)}
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'))
}
async function jsonFields(req:IncomingMessage):Promise<unknown> {
  const chunks:Buffer[]=[]
  let size=0
  for await (const chunk of req) {
    const bytes=Buffer.from(chunk)
    size+=bytes.length
    if (size>48000) throw new Error('派单请求过大')
    chunks.push(bytes)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}
type CenterConfig=NonNullable<NovaDeployment['center']>
export function principal(config:CenterConfig,req:Pick<IncomingMessage,'headers'>) {
  const token=req.headers['x-nova-proxy-token'], user=req.headers['x-nova-user']
  const secret=credential(config.proxyTokenEnv)
  if (!secret || secret.length<32 || typeof token!=='string' || !timingSafeEqual(digest(secret),digest(token)) ||
    typeof user!=='string' || !config.members.includes(user)) return undefined
  return { user,approve:config.approvers.includes(user) }
}
export function registerCenter(ctx:Context,host:HttpHost,config:NovaDeployment,
  submit:(body:unknown,user:string)=>Promise<{ trigger:string }>) {
  const center=config.center!
  if ((credential(center.proxyTokenEnv)?.length??0)<32) throw new Error('共享工作台代理密钥至少需要 32 个字符')
  const store=host.store
  for (const k of store.keys(drafts)) {
    const d=store.get(k)
    if (d?.status==='sending') store.set(k,{ ...d,status:'unknown',detail:'服务曾在发送期间退出，请到目标平台核查。' })
  }
  return ctx.webServer.register({ kind:'exact',path:root,handler:async(req,res)=>{
    try {
      const identity=principal(center,req)
      if (!identity) {page(res,403,'无项目访问权',msg('请用项目成员账号通过企业登录入口访问。'));return}
      await host.ready
      const url=new URL(req.url??root,'http://localhost')
      if (req.method==='POST') {
        if (req.headers.origin!==center.origin.origin) {page(res,403,'来源不匹配','');return}
        // Hub 在企业登录代理之后以用户身份派单。重复 request ID 由原有 intake 去重。
        if (req.headers['content-type']?.split(';')[0]==='application/json') {
          if (!config.applyRoles) {res.writeHead(409);res.end();return}
          const result=await submit(await jsonFields(req),identity.user)
          res.writeHead(200,{ 'Content-Type':'application/json','Cache-Control':'no-store' })
          res.end(JSON.stringify(result));return
        }
        const data=await fields(req), read=(name:string)=>data.get(name)??'', op=read('op')
        let dest=root
        if (op==='submit') {
          const result=await submit({ id:read('id'),task:read('task'),...(read('scenario')?{ scenario:read('scenario') }:{}) },identity.user)
          dest+='?trigger='+encodeURIComponent(result.trigger)
        } else {
          if (!identity.approve) {page(res,403,'需要项目审批权限','');return}
          const ticket=read('ticket'), id=read('id')
          if (!store.tickets.get(ticket)) throw new Error('找不到工作单')
          if (op==='lx-sent' || op==='lx-absent') {
            const m=store.receipts.get(id), state=host.nova?.context({ kind:'lanxin',health:[] }).state, k=lxReceipts(id)
            const evidence=read('evidence').trim()
            if (!m || m.ticketId!==ticket || m.channel.source!=='lanxin' || state?.get(k)?.status!=='unknown' || !evidence || evidence.length>300)
              throw new Error('找不到待核查的蓝信回执或缺少凭据')
            state.set(k,op==='lx-sent'?{ status:'sent',msgId:evidence }:undefined)
            store.set(family<{ by:string;at:string;op:string;evidence:string }>('nova:v2:lx-audit:')(randomUUID()),{ by:identity.user,at:when(),op,evidence })
            host.requestPass()
          } else if (op==='reply') {
            const m=store.receipts.get(id)
            if (!host.nova || !m || m.ticketId!==ticket || m.status!=='pending' || !host.sources.channelAllowed(m.channel)) throw new Error('回复已处理或目标不可用')
            store.atomic(()=>{if (!store.get(approvals(id)))store.set(approvals(id),{ user:identity.user,at:when() });approveReply(host.nova!,m.channel.source,id)})
            host.requestPass()
          } else {
            const d=store.get(drafts(id))
            if (!d || d.ticket!==ticket) throw new Error('草案不属于本工作单')
            if (op==='approve'||op==='reject') await decide(store,config,id,identity.user,op==='approve')
            else if (op==='confirm-done'||op==='confirm-absent') {
              const evidence=read('evidence').trim()
              if (d.status!=='unknown'||!evidence||evidence.length>700) throw new Error('请填写核查凭据')
              store.set(drafts(id),{ ...d,status:op==='confirm-done'?'done':'rejected',detail:(d.detail??'')+'；人工核查 '+identity.user+' '+when()+' '+evidence })
            } else throw new Error('操作无效')
            const outcome=store.get(drafts(id))
            if (outcome && !store.tickets.get(ticket)?.ended) {
              host.nova?.engine.note(ticket,'平台草案 '+id+' '+outcome.action.kind+' '+outcome.status+' '+(outcome.detail??''))
            }
          }
          dest=ref(ticket)
        }
        res.writeHead(303,{ Location:dest,'Cache-Control':'no-store' });res.end();return
      }
      if (req.method!=='GET') {page(res,405,'方法不支持','');return}
      const ticket=url.searchParams.get('ticket')
      if (ticket) {
        const t=store.tickets.get(ticket)
        if (!t) {page(res,404,'工作单不存在','');return}
        let body='<section>'+msg(ticket+' · '+ticketStage(t).stage)+pre(latestReport(t)??t.attention?.question??'等待执行报告')+'</section>'
        const team=store.get(teams('worker-'+ticket))
        if (team) body+='<section><h2>团队启动记录</h2>'+pre(team)+'</section>'
        for (const m of store.receipts.waiting().filter(m=>m.ticketId===ticket)) {
          body+='<section><h2>待回写评论</h2>'+pre(m.channel.address)+pre(m.text)+(identity.approve?form('reply',hidden('ticket',ticket)+hidden('id',m.id),'批准发送'):'')+'</section>'
        }
        for (const m of store.receipts.waiting().filter(m=>m.ticketId===ticket && m.channel.source==='lanxin')) {
          if(identity.approve && host.nova?.context({ kind:'lanxin',health:[] }).state.get(lxReceipts(m.id))?.status==='unknown'){
            const f=hidden('ticket',ticket)+hidden('id',m.id)+'<label>群消息或核查凭据 <input name="evidence" required></label>'
            body+='<section><h2>蓝信发送结果待核查</h2>'+form('lx-sent',f,'已在群内找到')+form('lx-absent',f,'已核实未发，允许重新发送')+'</section>'
          }
        }
        for (const k of store.keys(drafts)) {
          const d=store.get(k)
          if (d?.ticket!==ticket) continue
          const ids=hidden('ticket',ticket)+hidden('id',d.id)
          body+='<section><h2>'+esc(d.action.kind)+' · '+esc(d.status)+'</h2>'+pre({ branch:d.branch,target:d.target,...d.action })+
            msg([d.by,d.at,d.detail].filter(Boolean).join(' · '))+(identity.approve&&d.status==='pending'?form('approve',ids,'批准执行')+form('reject',ids,'拒绝'):'')+
            (identity.approve&&d.status==='unknown'?['confirm-done','confirm-absent'].map((op,i)=>form(op,ids+'<label>目标平台核查凭据 <input name="evidence" required maxlength="700"></label>',i?'已核实未执行，关闭草案':'已核实执行成功')).join(''):'')+'</section>'
        }
        page(res,200,t.title,body);return
      }
      const trigger=url.searchParams.get('trigger')
      const items=store.tickets.list().sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))
      const offset=Math.max(0,Number.parseInt(url.searchParams.get('offset')??'0')||0)
      const linked=trigger && items.find(t=>t.origin.triggerIds.includes(trigger))
      const status=trigger?(linked?'<p><a href="'+ref(linked.id)+'">前往此次工作单</a></p>':msg('已接收。刷新查看路由结果。')+pre(store.triggers.disposition(trigger)??'等待路由')):''
      const select='<label>场景 <select name="scenario"><option value="">部署默认</option>'+config.scenarios.map(s=>'<option value="'+esc(s.id)+'">'+esc(s.name)+'</option>').join('')+'</select></label>'
      const intake=form('submit',hidden('id',randomUUID())+select+'<label>工作内容<textarea name="task" required maxlength="8000"></textarea></label>','发送工作单')
      page(res,200,config.repository,msg('登录账号 '+identity.user+(identity.approve?' · 可审批':''))+status+'<section><h2>新建工作单</h2>'+intake+'</section><section><h2>项目工作单</h2>'+items.slice(offset,offset+50).map(t=>'<p><a href="'+ref(t.id)+'">'+esc(t.title)+'</a> <small>'+esc(ticketStage(t).stage)+' · '+esc(t.updatedAt)+'</small></p>').join('')+
        (items.length>offset+50?'<a href="?offset='+(offset+50)+'">下一页</a>':'')+'</section>')
    } catch(error) { page(res,400,'操作未完成',msg(error instanceof Error?error.message:'请查看服务日志')) }
  } })
}

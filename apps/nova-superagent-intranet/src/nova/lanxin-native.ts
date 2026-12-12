/** 蓝信智能机器人群消息回调及群回复。签名覆盖原始密文，解密后的应用和组织也要匹配。 */
import { createHash,createDecipheriv,timingSafeEqual } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { credential,type NovaDeployment } from './config.ts'
import { requestPlatform } from './client.ts'
import { family } from '../kv.ts'
import type { SourceHost } from '../sources/host.ts'
import { event,type PlatformAdapter } from './platforms.ts'
import { threadKey } from '../core/index.ts'
import { Later } from '../app/effects.ts'
import { body,respond,mountPlatform } from './source.ts'
type Config=NonNullable<NovaDeployment['lanxin']>
type Native=NonNullable<Config['native']>
const part=z.string().regex(/^[\w-]{1,160}$/)
const Callback=z.object({ appId:part,orgId:part,events:z.array(z.object({ id:part,eventType:z.string(),data:z.unknown() })).max(256) })
const Group=z.object({ groupId:part,from:part,msgType:z.string(),msgData:z.object({ text:z.object({ content:z.string().max(16000),sendTime:z.string().optional() }).optional() }) })
export const lxReceipts=family<{ status:'sending'|'unknown'|'sent';msgId?:string }>('nova:v2:lanxin-send:')
export function unpackLanxin(c:Native,signToken:string,url:URL,raw:unknown) {
  const { dataEncrypt }=z.object({ dataEncrypt:z.string().min(1).max(600000) }).parse(raw)
  const timestamp=z.string().regex(/^\d{1,20}$/).parse(url.searchParams.get('timestamp'))
  const nonce=z.string().min(1).max(256).parse(url.searchParams.get('nonce'))
  const sig=z.string().regex(/^[a-f\d]{40}$/).parse(url.searchParams.get('signature'))
  const expected=createHash('sha1').update([signToken,timestamp,nonce,dataEncrypt].sort().join('')).digest()
  if (!timingSafeEqual(expected,Buffer.from(sig,'hex'))) throw new Error('蓝信签名不符')
  const aes=Buffer.from(credential(c.aesKeyEnv)!,'base64')
  if(aes.length!==32)throw new Error('蓝信 AES 密钥长度错误')
  const decipher=createDecipheriv('aes-256-cbc',aes,aes.subarray(0,16));decipher.setAutoPadding(false)
  const plain=Buffer.concat([decipher.update(Buffer.from(dataEncrypt,'base64')),decipher.final()])
  const pad=plain.at(-1)??0
  if(pad<1||pad>32||pad>plain.length||!plain.subarray(-pad).every(v=>v===pad)) throw new Error('蓝信填充无效')
  const obj:unknown=JSON.parse(plain.subarray(0,-pad).toString('utf8'))
  const payload=z.union([Callback,z.object({ dataEncrypt:Callback }).transform(v=>v.dataEncrypt)]).parse(obj)
  if(payload.appId!==c.appId||payload.orgId!==c.orgId)throw new Error('应用或组织不匹配')
  return payload.events
}
export function mountNativeLanxin(ctx:Context,host:SourceHost,config:Config,native:Native) {
  const runtime=host.context({ kind:'lanxin',health:['lanxin'] })
  for (const k of runtime.state.keys(lxReceipts)) if (runtime.state.get(k)?.status==='sending') runtime.state.set(k,{ status:'unknown' })
  const connection={ url:config.url }
  let token:Promise<{ value:string;expires:number }>|undefined
  async function appToken():Promise<string>{
    if(token){const old=await token;if(Date.now()<old.expires)return old.value}
    const pending=(async()=>{
      const q=new URLSearchParams({ grant_type:'client_credential',appid:native.appId,secret:credential(native.appSecretEnv)! })
      const r=z.object({ errCode:z.literal(0),data:z.object({ appToken:z.string().min(1),expiresIn:z.number().int().positive() }) }).parse(await requestPlatform(connection,'apptoken/create?'+q))
      return { value:r.data.appToken,expires:Date.now()+Math.max(0,r.data.expiresIn-60)*1000 }
    })()
    token=pending
    try{return (await pending).value} catch(error){if(token===pending)token=undefined;throw error}
  }
  const adapter:PlatformAdapter={ id:'lanxin',label:'蓝信',scopes:config.groups,replyMode:config.reply,webhookEnv:config.webhookEnv,
    webhookHeader:'x-nova-unused',decode:()=>undefined,
    async read(scope,object){if(!config.groups.includes(scope))throw new Error('蓝信群未授权')
      return { text:runtime.triggers.latest(threadKey({ source:'lanxin',id:scope+'/thread/'+object }))?.text??'' }},
    async post(scope,object,_type,text,delivery){
      if(!config.groups.includes(scope))throw new Error('蓝信群未授权')
      const k=lxReceipts(delivery), old=runtime.state.get(k)
      if(old?.status==='sent')return
      if(old)throw new Later('蓝信回执不明，请核对群消息并在工作台登记结果')
      const access=await appToken()
      runtime.state.set(k,{ status:'sending' })
      try {
        const result=await requestPlatform(connection,'messages/group/create?'+new URLSearchParams({ app_token:access }),
          { json:{ groupId:scope,msgType:'text',msgData:{ text:{ content:text+'\n[NOVA:'+object+']' } } } })
        const success=z.object({ errCode:z.literal(0),data:z.object({ msgId:z.string().min(1) }) }).parse(result)
        runtime.state.set(k,{ status:'sent',msgId:success.data.msgId })
      } catch(error) {runtime.state.set(k,{ status:'unknown' });throw error}
    } }
  mountPlatform(ctx,host,adapter,false)
  for (const env of [native.aesKeyEnv,native.appSecretEnv,config.webhookEnv])credential(env)
  ctx.effect(()=>ctx.webServer.register({ kind:'exact',path:'/nova-events/v1/lanxin',handler:async(req,res)=>{
    if(req.method!=='POST'){respond(res,405,{ errCode:-4 });return}
    let events
    try{events=unpackLanxin(native,credential(config.webhookEnv)!,new URL(req.url??'/','http://localhost'),await body(req))}
    catch {respond(res,400,{ errCode:-2,errMsg:'callback rejected' });return}
    try{
      await runtime.ready
      if(!runtime.configured()||!runtime.config('lanxin')) {respond(res,503,{ errCode:-4 });return}
      for(const item of events){
        if(item.eventType!=='bot_group_message')continue
        const m=Group.parse(typeof item.data==='string'?JSON.parse(item.data):item.data)
        if(m.msgType!=='text'||!m.msgData.text||!config.groups.includes(m.groupId)||config.robotIds.includes(m.from))continue
        const text=m.msgData.text.content
        const ref=text.match(/\[NOVA:([\w-]{1,160})\]/)?.[1]
        const existing=ref&&runtime.triggers.latest(threadKey({ source:'lanxin',id:m.groupId+'/thread/'+ref }))
        const t=event({ source:'lanxin',id:item.id,scope:m.groupId,object:existing?ref!:item.id,type:'thread',actor:m.from,
          human:true,mention:config.mention,at:new Date().toISOString(),text })
        t.addressed='mention'
        await runtime.receive(t)
      }
      respond(res,200,{ errCode:0,errMsg:'ok' })
    }catch{respond(res,503,{ errCode:-4,errMsg:'processing failed' })}
  } }))
}

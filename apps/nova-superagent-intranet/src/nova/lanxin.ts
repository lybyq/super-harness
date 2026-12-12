/** 蓝信独立平台部署可用消息网关做签名、解密和 OpenId 映射；此处处理归一化消息。 */
import { z } from 'zod'
import { event, type PlatformAdapter } from './platforms.ts'
import type { NovaDeployment } from './config.ts'
import { requestPlatform } from './client.ts'
const part = z.string().regex(/^[A-Za-z0-9_-]{1,160}$/)
const Message = z.object({ eventId:part, groupId:part, threadId:part, senderId:part, text:z.string().max(16000),
  isBot:z.boolean(), mentionedBot:z.boolean(), at:z.iso.datetime({ offset:true }) }).strict()
export function lanxinAdapter(c: NonNullable<NovaDeployment['lanxin']>): PlatformAdapter {
  function thread(group:string, id:string) {
    if (!c.groups.includes(group)) throw new Error('蓝信群未授权')
    return 'groups/'+part.parse(group)+'/threads/'+part.parse(id)
  }
  return { id:'lanxin',label:'蓝信',webhookEnv:c.webhookEnv,webhookHeader:'x-nova-webhook-token',scopes:c.groups,replyMode:c.reply,
    decode(body) {
      const m=Message.parse(body)
      if (m.isBot || c.robotIds.includes(m.senderId) || !c.groups.includes(m.groupId)) return undefined
      const trigger=event({ source:'lanxin',id:m.eventId,scope:m.groupId,object:m.threadId,type:'thread',actor:m.senderId,
        human:true,mention:c.mention,at:m.at,text:m.text })
      if (m.mentionedBot) trigger.addressed='mention'
      return { trigger }
    },
    read:(g,id,_type,signal)=>requestPlatform(c,thread(g,id),{ signal }),
    async post(g,id,_type,text,deliveryId) { await requestPlatform(c,thread(g,id)+'/replies',{ json:{ text,deliveryId } }) },
  }
}

/** 中文点名、持久队列、审批、项目隔离和团队部分启动的回归。 */
import { afterEach, expect,it,vi } from 'vitest'
import { mkdtempSync,rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../src/app/store.ts'
import { type Ticket } from '../src/core/index.ts'
import { NovaConfig } from '../src/nova/config.ts'
import { gitlabAdapter,jiraAdapter } from '../src/nova/platforms.ts'
import { lanxinAdapter } from '../src/nova/lanxin.ts'
import { Proposal,decide,drafts,propose } from '../src/nova/actions.ts'
import { principal } from '../src/nova/center.ts'
import { applyTeam,teams } from '../src/nova/team.ts'
const url='http://127.0.0.1:10200'
const source={url,webhookEnv:'NOVA_HOOK',robotIds:['90']}
const config=NovaConfig.parse({repository:'nova/demo',hub:{url},gitlab:{...source,projects:[12]},jira:{...source,projects:['DEV']},
 wiki:{url,spaces:['QA']},lanxin:{...source,groups:['g1']},applyRoles:true,scenarios:[{id:'release',name:'发版核对',templateId:'release-team'}],
 center:{origin:url,proxyTokenEnv:'NOVA_TEST_SECRET',members:['qa','lead'],approvers:['lead'],
 actions:['git-commit','git-mr','git-review','git-approve','jira-transition','jira-assign','wiki-append']}})
const git=gitlabAdapter(config.gitlab!), p={project:{id:12},user:{id:7}}, attrs={id:31,iid:8}
const ticket={id:'ticket-test',execution:{name:'task-one'}} as Ticket
const dir=()=>mkdtempSync(join(tmpdir(),'nova-enterprise-'))
const cleanups:(()=>void)[]=[]
function db() {const root=dir(), store=new Store(join(root,'data.db'));cleanups.push(()=>{store.close();rmSync(root,{recursive:true,force:true})});return store}
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();while(cleanups.length)cleanups.pop()!()})
it.each(['@nova查一下','请@nova 核实','@nova。','@nova-agent 查一下'])('Issue 正文能收到点名 %s',text=>{
 const t=git.decode({...p,object_kind:'issue',object_attributes:{...attrs,title:'缺陷',description:text}},{})!.trigger
 expect(t.addressed).toBe('mention');expect(t.threads[0]?.id).toBe('12/issue/8')
})
it.each(['a@nova.com','@novabot','@nova-x','历史描述见附件'])('本次未点名 %s',note=>{
 const t=git.decode({...p,object_kind:'note',issue:{iid:8,title:'@nova 过去的任务'},object_attributes:{...attrs,note}},{})!.trigger
 expect(t.addressed).toBeUndefined();expect(t.text).toContain('过去的任务')
})
it('Issue 评论与工单归入同一讨论，MR 评论使用 MR 自己的线程',()=>{
 for (const [field,type] of [['issue','issue'],['merge_request','merge-request']] as const) {
 const payload={...p,object_kind:'note',[field]:{iid:8,description:'验收范围'},object_attributes:{...attrs,note:'@nova 对照验收'}}
 const first=git.decode(payload,{'x-gitlab-event-uuid':'a'})!.trigger
 expect(first).toMatchObject({addressed:'mention',threads:[{id:'12/'+type+'/8'}]});expect(first.text).toContain('验收范围')
 expect(git.decode(payload,{'x-gitlab-event-uuid':'a'})!.trigger.id).toBe(first.id)
 expect(git.decode({...payload,user:{id:90}},{})).toBeUndefined()
 expect(git.decode({...payload,object_attributes:{...payload.object_attributes,system:true}},{})).toBeUndefined()
 }
})
it('Jira 原生点名与蓝信结构化提及，过滤蓝信机器人回声',()=>{
 const jira=jiraAdapter(config.jira!)
 expect(jira.decode({webhookEvent:'comment_created',timestamp:12000,comment:{id:'4',body:'[~nova] 帮忙检查',author:{key:'alice'}},
 issue:{key:'DEV-9',fields:{project:{key:'DEV'},summary:'原工单'}}},{})!.trigger).toMatchObject({addressed:'mention',actor:{id:'alice'}})
 const lx=lanxinAdapter(config.lanxin!), event={eventId:'m1',groupId:'g1',threadId:'root',senderId:'p5',text:'帮忙',mentionedBot:true,isBot:false,at:new Date().toISOString()}
 expect(lx.decode(event,{})?.trigger.addressed).toBe('mention');expect(lx.decode({...event,isBot:true},{})).toBeUndefined()
 expect(lx.decode({...event,groupId:'x'},{})).toBeUndefined()
})
it('代理凭据与项目账号须同时匹配，成员与审批人分开',()=>{
 const secret='s'.repeat(48);vi.stubEnv('NOVA_TEST_SECRET',secret)
 const req=(u:string,s:string)=>({headers:{'x-nova-user':u,'x-nova-proxy-token':s}})
 expect(principal(config.center!,req('qa',secret))).toEqual({user:'qa',approve:false})
 expect(principal(config.center!,req('lead',secret))?.approve).toBe(true)
 expect(principal(config.center!,req('lead','fake'))).toBeUndefined();expect(principal(config.center!,req('outsider',secret))).toBeUndefined()
})
const sha='a'.repeat(40)
const cases=[
 [{kind:'git-commit',project:12,base:sha,message:'增加说明',files:[{action:'create',file_path:'notes.md',content:'说明'}]},'POST','/repository/commits'],
 [{kind:'git-mr',project:12,head:sha,title:'变更',description:'依据'},'POST','/merge_requests'],
 [{kind:'git-review',project:12,mr:6,base:sha,start:sha,head:sha,oldPath:'a.ts',newPath:'a.ts',newLine:8,body:'核对空输入'},'POST','/discussions'],
 [{kind:'git-approve',project:12,mr:6,head:sha},'POST','/approve'],
 [{kind:'jira-transition',issue:'DEV-9',fromStatusId:'1',transition:'21'},'POST','/transitions'],
 [{kind:'jira-assign',issue:'DEV-9',username:'alice'},'PUT','/assignee'],
 [{kind:'wiki-append',space:'QA',page:8,version:2,text:'<验收>'},'PUT','/content/8']
] as const
it.each(cases)('平台操作经过审批，并且重复并发点击只发生一次写入 %o',async(a,method,path)=>{
 const store=db(), writes:{method:string,path:string,body:Record<string,unknown>}[]=[]
 vi.stubGlobal('fetch',async (u:URL,o:RequestInit)=>{
 if(o.method==='GET')return Response.json({commit:{id:sha},fields:{status:{id:'1'}},type:'page',space:{key:'QA'},version:{number:2},title:'测试',body:{storage:{value:'<p>旧内容</p>'}}})
 writes.push({method:String(o.method),path:u.pathname,body:JSON.parse(String(o.body))});return Response.json({iid:6,id:sha})
 })
 const action=Proposal.parse(a), d=propose(store,config,ticket,action)
 expect(propose(store,config,ticket,action).id).toBe(d.id);expect(writes).toHaveLength(0)
 const results=await Promise.allSettled([decide(store,config,d.id,'lead',true),decide(store,config,d.id,'lead',true)])
 expect(results.filter(x=>x.status==='fulfilled')).toHaveLength(1);expect(store.get(drafts(d.id))?.status).toBe('done')
 expect(writes).toHaveLength(1);expect(writes[0]?.method).toBe(method);expect(writes[0]?.path.endsWith(path)).toBe(true)
 if(a.kind==='wiki-append')expect(JSON.stringify(writes[0]?.body)).toContain('&lt;验收&gt;')
})
it('远端结果不明时禁止重发，越界目标和拒绝草案均不写平台',async()=>{
 const store=db(),action=Proposal.parse(cases[5][0]), fetch=vi.fn(async()=>{throw new Error('超时')});vi.stubGlobal('fetch',fetch)
 expect(()=>propose(store,config,ticket,Proposal.parse({...cases[5][0],issue:'ABC-2'}))).toThrow()
 const d=propose(store,config,ticket,action);await decide(store,config,d.id,'lead',true)
 expect(store.get(drafts(d.id))?.status).toBe('unknown');await expect(decide(store,config,d.id,'lead',true)).rejects.toThrow()
 const e=propose(store,config,ticket,Proposal.parse({...cases[5][0],username:'other'}));await decide(store,config,e.id,'lead',false)
 expect(fetch).toHaveBeenCalledTimes(1)
})
it.each(['team-started','team-partial'])('复用企业团队入口，记录成员任务，部分启动禁止重放 %s',async outcome=>{
 const store=db(), post=vi.fn(async(r:Request)=>{
 if(r.method==='GET')return Response.json({ok:true,value:[{id:'release-team',kind:'team',roles:['qa']}]})
 expect(await r.json()).toMatchObject({templateId:'release-team',team:true,task:'核对发布'})
 return Response.json({ok:true,value:{sessionId:'w',outcome,members:[{name:'qa'}],tasks:[{}]}})
 })
 const ctx={get:()=>({createPeer:()=>({dispose:vi.fn()}),createSharedFetchHandler:()=>({fetch:post})})}
 const run=()=>applyTeam(ctx as never,store,config,'release','w','核对发布')
 if(outcome==='team-started'){await run();await run()}else{await expect(run()).rejects.toThrow();await expect(run()).rejects.toThrow()}
 expect(store.get(teams('w'))).toMatchObject({members:['qa'],tasks:1});expect(post).toHaveBeenCalledTimes(2)
})

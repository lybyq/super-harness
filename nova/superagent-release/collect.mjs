import { createRequire } from 'node:module'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve,join } from 'node:path'
const require=createRequire(import.meta.url)
const yaml=require('js-yaml')
const root=resolve(import.meta.dirname,'../../apps/nova-superagent-intranet')
const out=resolve(process.argv[2])
mkdirSync(join(out,'packages'),{recursive:true})
const lock=yaml.load(readFileSync(join(root,'pnpm-lock.yaml'),'utf8'))
const specs=Object.entries(lock.packages).map(([id,p])=>{
  const at=id.lastIndexOf('@')
  return {name:id.slice(0,at),version:id.slice(at+1),integrity:p.resolution.integrity}
})
const tool=await fetch('https://registry.npmjs.org/pnpm/10.34.6').then(r=>r.json())
specs.push({name:'pnpm',version:'10.34.6',integrity:tool.dist.integrity})
const rows=[]
let cursor=0
async function copy() {
 while(cursor<specs.length){
  const s=specs[cursor++], base=s.name.split('/').at(-1),filename=s.name.replace('/','__')+'-'+s.version+'.tgz'
  const url='https://registry.npmjs.org/'+s.name+'/-/'+base+'-'+s.version+'.tgz'
  for(let attempt=1;;attempt++) {
   try {
    const r=await fetch(url,{signal:AbortSignal.timeout(90000)})
    if(!r.ok) throw Error(url+' '+r.status)
    const b=Buffer.from(await r.arrayBuffer()),alg=s.integrity.split('-')[0]
    if(alg+'-'+createHash(alg).update(b).digest('base64')!==s.integrity) throw Error('integrity '+s.name)
    writeFileSync(join(out,'packages',filename),b)
    rows.push({...s,file:'packages/'+filename,sha256:createHash('sha256').update(b).digest('hex')})
    break
   }catch(e){if(attempt===3)throw e}
  }
 }
}
await Promise.all(Array.from({length:8},copy))
writeFileSync(join(out,'packages.json'),JSON.stringify(rows.sort((a,b)=>a.file.localeCompare(b.file)),null,2)+'\n')
console.log(rows.length+' verified')

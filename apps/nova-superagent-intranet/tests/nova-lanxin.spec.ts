/** 使用本地测试密钥生成蓝信格式的密文，不接触任何真实群。 */
import { createCipheriv,createHash,randomBytes } from 'node:crypto'
import { it,expect,afterEach,vi } from 'vitest'
import { unpackLanxin } from '../src/nova/lanxin-native.ts'
afterEach(()=>vi.unstubAllEnvs())
it('验签、解密后验证组织和应用；密文或接收对象不匹配时拒收',()=>{
  const key=randomBytes(32), secret='fixture-secret'
  vi.stubEnv('LX_AES_TEST',key.toString('base64'))
  const native={appId:'app',orgId:'org',appSecretEnv:'LX_SECRET_TEST',aesKeyEnv:'LX_AES_TEST'}
  const events=[{id:'ev_3',eventType:'bot_group_message',data:{groupId:'g1',from:'user'}}]
  const raw=Buffer.from(JSON.stringify({appId:'app',orgId:'org',events}))
  const pad=32-raw.length%32,c=createCipheriv('aes-256-cbc',key,key.subarray(0,16));c.setAutoPadding(false)
  const dataEncrypt=Buffer.concat([c.update(Buffer.concat([raw,Buffer.alloc(pad,pad)])),c.final()]).toString('base64')
  const sig=createHash('sha1').update([secret,'123','abcd',dataEncrypt].sort().join('')).digest('hex')
  const url=new URL('https://test.invalid/hook?timestamp=123&nonce=abcd&signature='+sig)
  expect(unpackLanxin(native,secret,url,{dataEncrypt})).toEqual(events)
  expect(()=>unpackLanxin({...native,orgId:'other'},secret,url,{dataEncrypt})).toThrow()
  expect(()=>unpackLanxin(native,secret,url,{dataEncrypt:dataEncrypt+'A'})).toThrow()
})

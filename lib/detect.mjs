// File metadata only. Never launch clients, inspect credentials or walk workspaces.
import {homedir} from 'node:os'
import {join,delimiter,isAbsolute,dirname} from 'node:path'
import {statSync} from 'node:fs'
import {target,details,installClient,detachClient} from './clients.mjs'
import {configuration} from './connection-config.mjs'

const clients=[
  ['codex','Codex',['codex'],['config.toml','auth.json','hooks.json','sessions']],
  ['claude','Claude Code',['claude'],['settings.json','.claude.json','projects']],
  ['cursor','Cursor',['cursor','cursor-agent'],['argv.json','mcp.json','hooks.json','extensions']],
  ['hermes','Hermes Agent',['hermes'],['config.yaml','profiles','state.db']],
  ['dsh','DeepSeek Harness',['dsh'],['profiles','storages','cordis.patch.yml']],
]
const local=path=>path && isAbsolute(path) && !/^[\\/]{2}/.test(path)
const exists=(path,file=false)=>{
  if(!local(path))return false
  try{
    const info=statSync(path,{throwIfNoEntry:false})
    return file ? !!info?.isFile() : !!(info?.isDirectory() || info?.isFile())
  }catch{return false}
}
export function detectClients(home){
  const env=process.env, isolated=env.COCLON_ISOLATED==='1'
  const user=isolated?home:homedir()
  const dirs=isolated?[join(home,'test-bin')]:[
    ...new Set((env.PATH||'').split(delimiter).map(p=>p.trim().replace(/^"|"$/g,'')).filter(local)),
    join(user,'.local','bin'),join(user,'.bun','bin'),join(user,'.cargo','bin'),
    ...[env.APPDATA].filter(local).map(d=>join(d,'npm')),
    ...[env.LOCALAPPDATA].filter(local).map(d=>join(d,'Microsoft','WindowsApps'))
  ]
  const bases=isolated?[]:[env.ProgramFiles,env['ProgramFiles(x86)'],local(env.LOCALAPPDATA)&&join(env.LOCALAPPDATA,'Programs')].filter(local)
  return clients.map(([id,name,commands,markers])=>{
    let root,external
    try {({root,external}=target(home,id,undefined,true))}catch{}
    const search=dirs.slice()
    if(id==='cursor')for(const base of bases)search.push(join(base,'cursor'),join(base,'Cursor','resources','app','bin'))
    if(id==='hermes'&&root)search.push(join(root,'hermes-agent','venv','Scripts'),join(root,'venv','Scripts'))
    if(id==='dsh'&&!isolated)search.push(join(user,'.dsh','bin'))
    const found=search.some(base=>commands.some(command=>['.exe','.cmd','.bat','.ps1',''].some(
      ext=>exists(join(base,command+ext),true))))
    const profile=!!root&&(markers.some(marker=>exists(join(root,marker))) ||
      (external && exists(join(dirname(root),'.claude.json'),true)))
    return {id,name,status:found?'application':profile?'profile':'missing'}
  })
}

// A separate reminder grant leaves existing MCP credentials, project grants,
// and hand-written tool configurations untouched. No trust is granted here.
export function enableReminders(home,owner,{confirm,ids}) {
  return installDetected(home,owner,confirm,ids,false)
}

// The caller supplies only the selected detected clients, never permissions,
// config destinations or credentials. Both paths use independent connectors.
export function enableContext(home,owner,{confirm,ids}={}) {
  return installDetected(home,owner,confirm,ids,true)
}

function installDetected(home,owner,confirm,ids,readOnly) {
  if(confirm!==true || !Array.isArray(ids) || !ids.length ||
     !ids.every(id=>clients.some(([key])=>id===key)))throw new Error(readOnly?'未确认上下文范围':'未确认提醒范围')
  const results=[]
  for(const {id:client,name,status} of detectClients(home).filter(c=>ids.includes(c.id))){
    let grant,receipt
    try {
      if(status==='missing')throw new Error()
      // A hand-installed MCP reader can be valid without an install receipt.
      if(owner('state').links.some(l=>l.client===client && (readOnly?l.canRead && l.automatic:l.allWorkspaces && l.installed))){
        results.push({client,name,status:'existing'})
        continue
      }
      grant=owner('connect',{client,name:name+(readOnly?' · 上下文':' · 提醒'),automatic:true,
        canRead:readOnly,canPropose:!readOnly,allWorkspaces:!readOnly,scenes:[]})
      receipt=installClient(home,{...configuration(home,grant,client),...details(home,client,grant),
        hookToken:grant.hookToken,eventsOnly:!readOnly})
      owner('rememberSetup',receipt)
      results.push({client,name,status:'installed'})
    } catch(err) {
      if(receipt)try{detachClient(home,receipt)}catch{}
      if(grant)owner('revoke',{id:grant.id})
      results.push({client,name,status:'failed',error:err.statusCode?err.message:'请重新检测并检查客户端配置。'})
    }
  }
  return {results}
}

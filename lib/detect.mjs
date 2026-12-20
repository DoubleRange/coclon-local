// File metadata only. Never launch clients, inspect credentials or walk workspaces.
import {homedir} from 'node:os'
import {join,delimiter,isAbsolute,dirname} from 'node:path'
import {statSync} from 'node:fs'
import {target} from './clients.mjs'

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

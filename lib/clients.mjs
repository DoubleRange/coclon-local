import {homedir} from 'node:os'
import {join,resolve,isAbsolute,dirname,basename} from 'node:path'
import {lstatSync} from 'node:fs'
import {codexHome,installCodex,detachCodex,fail,current,regular} from './client-setup.mjs'
import {installJson,detachJson} from './json-setup.mjs'
import {installDsh,detachDsh} from './dsh.mjs'
import {installHermes,detachHermes} from './hermes.mjs'

const drivers = new Map([
  ['codex',[installCodex,detachCodex]], ['claude',[installJson,detachJson]],
  ['cursor',[installJson,detachJson]], ['hermes',[installHermes,detachHermes]], ['dsh',[installDsh,detachDsh]]
])
// Hermes follows the selected CLI profile even when HERMES_HOME points
// at the parent. Never silently grant access to a fallback profile.
function hermesProfile(root,installed) {
  const invalid=()=>fail('请检查 Hermes 当前配置档，确认它存在且在本机使用。')
  if(!installed && (process.env.HERMES_IGNORE_USER_CONFIG==='1' ||
     (process.env.HERMES_CONFIG_BACKEND||'file').trim()!=='file'))fail('此连接需要 Hermes 使用本机配置文件。')
  const explicit=basename(dirname(root))==='profiles'
  const base=explicit?dirname(dirname(root)):root
  regular(base,true)
  if(installed===base&&!explicit)return base
  const name=explicit?basename(root):installed?basename(installed):current(join(base,'active_profile'))?.trim()
  if(!name||name==='default')return root
  if(!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(name))invalid()
  const profiles=join(base,'profiles'),dir=join(profiles,name)
  if(!regular(profiles,true)||!regular(dir,true))invalid()
  const stat=file=>lstatSync(file,{throwIfNoEntry:false})
  if(regular(join(profiles,'.deleted'),true)&&stat(join(profiles,'.deleted',name)))invalid()
  const markers=['config.yaml','.env','SOUL.md','profile.yaml','auth.json','state.db']
  if(!markers.some(file=>stat(join(dir,file))?.isFile()))invalid()
  return dir
}
export function target(home,client,installed,detectOnly=false) {
  if(client==='other')return {root:'',external:false}
  if(!drivers.has(client))fail('请选择客户端。')
  const env=process.env
  if(env.COCLON_ISOLATED==='1'){
    const dir=client==='codex'?'test-client':client==='cursor'?'test-cursor/.cursor':'test-'+client
    return {root:join(home,dir),external:false}
  }
  const account=homedir()
  const suffix=env.HERMES_DATA_DIR_SUFFIX||''
  if(client==='hermes'&&!env.HERMES_HOME&&(/[\\/:]/.test(suffix)||suffix.includes('..')))fail('请检查 Hermes 数据目录。')
  const path={
    codex:codexHome(home), claude:env.CLAUDE_CONFIG_DIR||join(account,'.claude'),
    cursor:join(account,'.cursor'), dsh:env.DSH_HOME||join(account,'.dsh'),
    hermes:env.HERMES_HOME?.trim()||join(env.LOCALAPPDATA||join(account,'AppData','Local'),'hermes'+suffix)
  }[client]
  if(!isAbsolute(path)||/^[\\/]{2}/.test(path)||dirname(resolve(path))===resolve(path))fail('请检查客户端的本机配置目录。')
  const root=client==='hermes'&&!detectOnly?hermesProfile(resolve(path),installed):resolve(path)
  return {root,external:client==='claude'&&!env.CLAUDE_CONFIG_DIR}
}
export function details(home,client,grant) {
  const {root,external}=target(home,client)
  const name='coclon_'+grant.id.slice(0,8)
  const files={
    codex:['config.toml','hooks.json'],
    claude:[external?join(dirname(root),'.claude.json'):'.claude.json','settings.json'],
    cursor:['mcp.json','hooks.json'],
    hermes:['config.yaml','plugins/'+name+'/'],
    dsh:['cordis.patch.yml','coclon-'+grant.id.slice(0,8)+'.json'],
    other:[]
  }[client]
  if(!grant.hookToken&&client!=='dsh')files.splice(1)
  return {client,root,files,folder:grant.folder,allWorkspaces:grant.allWorkspaces===true,discovery:!!grant.hookToken}
}
export function installClient(home,config) {
  const {client}=config
  const {root,external}=target(home,client)
  if(!root||config.root!==root)fail('配置目录已变化，请重新连接。')
  if(config.eventsOnly && (!config.hookToken || !config.allWorkspaces))fail('提醒配置缺少授权。')
  return {...drivers.get(client)[0](root,config,external),client,...(config.eventsOnly?{eventsOnly:true}:{})}
}
export function detachClient(home,receipt) {
  const client=receipt.client??'codex'
  const {root,external}=target(home,client,receipt.root)
  if(!root || receipt.root!==root)fail('客户端目录有变化，请手动检查旧配置。')
  return drivers.get(client)[1](root,receipt,external)
}

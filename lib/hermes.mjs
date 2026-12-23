import { isAbsolute, join } from 'node:path'
import { mkdirSync, readFileSync, rmdirSync, realpathSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import YAML from '../vendor/yaml/index.cjs'
import { current, regular, rewrite, fail, hash, dictionary, strip } from './client-setup.mjs'

const bad = () => fail('Hermes 的 config.yaml 无法安全合并，请检查重复键、别名和配置格式。')
const conflict = () => fail('Hermes 连接配置已被改动，请核对对应的服务和插件。')
const digest = entry => hash(JSON.stringify(entry, (_, v) => dictionary(v)
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v))
function parse(text, keepSourceTokens=false) {
  try {
    const doc = YAML.parseDocument(strip(text), {prettyErrors:false, uniqueKeys:true, keepSourceTokens})
    if (doc.errors.length || doc.warnings.length || (doc.contents && !YAML.isMap(doc.contents))) bad()
    YAML.visit(doc, (_, node) => {
      if (YAML.isAlias(node) || node?.anchor || node?.tag ||
          (YAML.isPair(node) && (!YAML.isScalar(node.key) || typeof node.key.value !== 'string' ||
             ['<<','__proto__'].includes(node.key.value)))) bad()
    })
    return {doc, data:doc.toJS({maxAliasCount:0}) || {}}
  } catch { bad() }
}

// Insert into a block or flow collection without round-tripping existing
// strings, comments or styles. Keep only positions and hashes for undo.
function insert(original, name, entry, events) {
  const text = strip(original || '')
  const {doc, data} = parse(text)
  const addedServers=data.mcp_servers===undefined
  const addedPlugins=events && !data.plugins
  const addedEnabled=events && !data.plugins?.enabled
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const edits = new Map()
  function add(node, key, value) {
    const seq = YAML.isSeq(node)
    if (node && !seq && !YAML.isMap(node)) bad()
    const json = JSON.stringify(value)
    const at = node ? node.range[0] + (node.flow ? 1 : 0) : text.length
    const prior = edits.get(at) || ''
    const line = seq ? '- '+json : key+': '+json
    if (node?.flow) {
      const item = seq ? json : JSON.stringify(key)+':'+json
      edits.set(at, item + (prior || node.items.length ? ',' : '') + prior)
    } else {
      const indent = node ? text.slice(text.lastIndexOf('\n', at-1)+1, at) : ''
      if (/[^ ]/.test(indent)) bad()
      const prefix = !node && !prior && text && !text.endsWith('\n') ? eol : ''
      edits.set(at, prior + prefix + line + eol + indent)
    }
  }
  if (entry && data.mcp_servers === undefined) {
    data.mcp_servers = {[name]:entry}
    add(doc.contents, 'mcp_servers', data.mcp_servers)
  } else if(entry) {
    if (!dictionary(data.mcp_servers)) bad()
    if (Object.hasOwn(data.mcp_servers, name)) conflict()
    add(doc.get('mcp_servers', true), name, entry)
    data.mcp_servers[name] = entry
  }
  if (events) {
    const plugins = data.plugins
    if (plugins === undefined) {
      data.plugins = {enabled:[name]}
      add(doc.contents, 'plugins', data.plugins)
    } else {
      if (!dictionary(plugins) || (plugins.disabled !== undefined && !Array.isArray(plugins.disabled))) bad()
      if (plugins.disabled?.includes(name) || Object.hasOwn(plugins.entries || {}, name)) conflict()
      if (plugins.enabled === undefined) {
        plugins.enabled = [name]
        add(doc.get('plugins', true), 'enabled', [name])
      } else {
        if (!Array.isArray(plugins.enabled)) bad()
        if (plugins.enabled.includes(name)) conflict()
        plugins.enabled.unshift(name)
        add(doc.getIn(['plugins','enabled'], true), null, name)
      }
    }
  }
  const positions = []
  let next = text
  for (const [at, part] of [...edits].sort(([a],[b])=>b-a)) {
    next = next.slice(0,at)+part+next.slice(at)
    positions.unshift([at, part.length])
  }
  if (!isDeepStrictEqual(parse(next).data, data)) bad()
  if (original?.startsWith('\uFEFF')) next = '\uFEFF'+next
  if (Buffer.byteLength(next) > 4*1024*1024) bad()
  return {next, info:{positions, before:original===null ? null : hash(original), after:hash(next),
    addedServers, addedPlugins, addedEnabled}}
}

// YAML 1.2 and Hermes's Python loader can interpret the same scalar differently.
// Never stringify unrelated settings (including 64-bit IDs and octal numbers).
function cutItem(text, doc, path) {
  const parent=doc.getIn(path.slice(0,-1),true)
  const key=path.at(-1)
  const seq=YAML.isSeq(parent)
  const index=seq ? key : parent.items.findIndex(item=>item.key.value===key)
  const item=parent.items[index]
  const value=seq ? item : item?.value
  if (!value?.range) conflict()
  const token=(i,type)=>parent.srcToken?.items[i]?.start.find(t=>t.type===type)?.offset
  let start=(seq ? item : item.key).range[0]
  let end=value.range[1]
  if (parent.flow) {
    // Remove exactly one separator. Its leading trivia may contain comments.
    const comma=token(index+1,'comma') ?? token(index,'comma')
    if (comma===undefined && parent.items.length>1) conflict()
    if (comma!==undefined && text[comma]!==',') conflict()
    const without=text.slice(0,start)+text.slice(end)
    if (comma===undefined) return without
    const at=comma<start ? comma : comma-(end-start)
    return without.slice(0,at)+without.slice(at+1)
  }
  if (seq) start=token(index,'seq-item-ind')
  if (start===undefined) conflict()
  const line=text.lastIndexOf('\n',start-1)+1
  if (/[^ ]/.test(text.slice(line,start))) conflict()
  // A previously populated block may now have just our entry left. Preserve
  // its collection type if its owner did not add the surrounding key.
  if (parent.items.length===1 && path.length>1) {
    const newline=text[end-1]==='\n' ? (text[end-2]==='\r' ? '\r\n' : '\n') : ''
    return text.slice(0,start)+(seq ? '  []' : '{}')+newline+text.slice(end)
  }
  if (text[end-1]!=='\n') end+=text.slice(end).match(/^[ \t]*\r?\n/)?.[0].length ?? 0
  return text.slice(0,line)+text.slice(end)
}

function remove(text, receipt) {
  if (text===null) return null
  if (hash(text)===receipt.after) {
    if (receipt.before===null) return null
    let prior = strip(text)
    for (const [at, len] of receipt.positions) prior = prior.slice(0,at)+prior.slice(at+len)
    if (text.startsWith('\uFEFF')) prior='\uFEFF'+prior
    if (hash(prior)!==receipt.before) conflict()
    return prior
  }
  // Hermes or another connection has edited the document. Match only our
  // unmodified server by value, and never restore a stale copy of the file.
  let next=strip(text)
  let parsed=parse(next,true)
  const data=parsed.data
  function cut(...path) {
    next=cutItem(next,parsed.doc,path)
    // Recompute ranges in case both removals share a flow collection.
    parsed=parse(next,true)
  }
  const name = receipt.name
  if (data.mcp_servers !== undefined && !dictionary(data.mcp_servers)) conflict()
  if (!receipt.eventsOnly && Object.hasOwn(data.mcp_servers || {}, name)) {
    if (digest(data.mcp_servers[name])!==receipt.service) conflict()
    delete data.mcp_servers[name]
    if (receipt.addedServers && !Object.keys(data.mcp_servers).length) {
      cut('mcp_servers')
      delete data.mcp_servers
    } else cut('mcp_servers',name)
  }
  if (receipt.files && data.plugins?.enabled !== undefined) {
    const list = data.plugins.enabled
    if (!Array.isArray(list)) conflict()
    const index = list.indexOf(name)
    if (index>=0) {
      if (list.lastIndexOf(name)!==index) conflict()
      list.splice(index,1)
      if (!list.length && receipt.addedEnabled) {
        delete data.plugins.enabled
        if (receipt.addedPlugins && !Object.keys(data.plugins).length) {
          cut('plugins')
          delete data.plugins
        } else cut('plugins','enabled')
      } else cut('plugins','enabled',index)
    }
  }
  if (!isDeepStrictEqual(parsed.data,data)) conflict()
  return (text.startsWith('\uFEFF') ? '\uFEFF' : '')+next
}

function paths(root, name) {
  if (!root || !isAbsolute(root) || !/^coclon_[0-9a-f]{8}$/.test(name)) conflict()
  const plugins = join(root,'plugins')
  return {path:join(root,'config.yaml'), plugins, dir:join(plugins,name)}
}

const parts = ['__init__.py', 'connection.json', 'plugin.yaml']
function pluginFiles(config, entry) {
  const [flag, adapter, mode, home] = entry.args
  if (mode!=='mcp' || !isAbsolute(adapter) || !isAbsolute(home) || !isAbsolute(entry.command) ||
      (!config.allWorkspaces && !isAbsolute(config.folder || '')) || !/^[0-9a-f]{64}$/.test(config.hookToken)) conflict()
  const folder = config.allWorkspaces?'':realpathSync.native(config.folder)
  const argv = [entry.command, flag, adapter, 'hook', home, config.hookToken]
  return [
    readFileSync(new URL('../integrations/hermes/__init__.py', import.meta.url),'utf8'),
    JSON.stringify({folder, argv,...(config.allWorkspaces?{allWorkspaces:true}:{})})+'\n',
    'name: '+config.name+'\nversion: "1.0.0"\ndescription: COCLON Local CLI suggestions\n'+
    'provides_hooks: [pre_llm_call, post_llm_call]\n'
  ]
}

export function installHermes(root, config) {
  const {id, name} = config
  const {path, plugins, dir} = paths(root, name)
  if (!regular(root,true)) mkdirSync(root,{recursive:true, mode:0o700})
  const original = current(path)
  const entry = JSON.parse(config.entry)
  const events = !!config.hookToken
  const {next, info} = insert(original, name, config.eventsOnly?null:entry, events)
  const receipt = {root, id, name, ...(config.eventsOnly?{eventsOnly:true}:{service:digest(entry)}), ...info}
  const files = events ? pluginFiles(config, entry) : null
  const written = []
  if (events) {
    if (!regular(plugins,true)) mkdirSync(plugins,{mode:0o700})
    if (regular(dir,true)) conflict()
    mkdirSync(dir,{mode:0o700})
    receipt.files = files.map(hash)
  }
  try {
    if (files) {
      for (const [i,part] of parts.entries()) {
        const target = join(dir,part)
        rewrite(target, null, files[i])
        written.push([target, files[i]])
      }
    }
    rewrite(path, original, next)
    return receipt
  } catch (error) {
    for (const [target,data] of written.reverse()) {
      try { rewrite(target,data,null) } catch {}
    }
    if (files) { try { rmdirSync(dir) } catch {} }
    throw error
  }
}

export function planReminderHermes(root,receipt,configure) {
  const {plugins,dir}=paths(root,receipt.name)
  if(!regular(plugins,true) || !regular(dir,true))conflict()
  const files=parts.map((part,i)=>{
    const text=current(join(dir,part))
    if(!text || hash(text)!==receipt.files[i])conflict()
    return text
  })
  const before=files[1],entry=JSON.parse(before)
  if(!entry.allWorkspaces || entry.folder!=='')conflict()
  const config=configure(entry.argv.at(-1))
  const updated=pluginFiles(config,JSON.parse(config.entry))
  return {changes:parts.map((part,i)=>({path:join(dir,part),before:files[i],after:updated[i]})),
    next:{...receipt,files:updated.map(hash)}}
}

export function detachHermes(root, receipt) {
  if (receipt.root!==root) conflict()
  const {path, plugins, dir} = paths(root,receipt.name)
  if (!regular(root,true)) return {ok:true}
  const original = current(path)
  const next = remove(original,receipt)
  const targets = []
  if (receipt.files && regular(plugins,true) && regular(dir,true)) {
    for (const [i, part] of parts.entries()) {
      const target=join(dir,part)
      const text=current(target)
      if (text===null) continue
      if (hash(text)!==receipt.files[i]) conflict()
      targets.push([target,text])
    }
  }
  rewrite(path,original,next)
  for (const [target,data] of targets.reverse()) rewrite(target,data,null)
  if (receipt.files) { try { rmdirSync(dir) } catch {} }
  return {ok:true}
}

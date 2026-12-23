// The official DSH home overlay is a YAML sequence. Do not reserialize its
// contents: user-defined !!js tags and comments have to remain byte-identical.
import { mkdirSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import YAML from '../vendor/yaml/index.cjs'
import { current, regular, rewrite, fail, hash, dictionary } from './client-setup.mjs'

const observer = fileURLToPath(new URL('../integrations/dsh/observer.mjs', import.meta.url))
const keyName = id => 'coclon-' + id.slice(0, 8) + '.json'
function paths(root, id) {
  if (!isAbsolute(root) || /^[\\/]{2}/.test(root) || !/^[a-f0-9-]{8,36}$/.test(id)) {
    fail('请检查 DeepSeek Harness 的个人配置目录。')
  }
  return {patch: join(root, 'cordis.patch.yml'), key: join(root, keyName(id))}
}

function readList(text) {
  try {
    const doc = YAML.parseDocument(text)
    if (doc.errors.length || !YAML.isSeq(doc.contents)) throw new Error()
    const rows = doc.toJS({ maxAliasCount: 30 })
    if (!rows.every(dictionary)) throw new Error()
    return { rows, start: doc.contents.range[0], flow: !!doc.contents.flow, nodes: doc.contents.items }
  } catch {
    fail('DeepSeek Harness 配置应为 YAML 列表，请先检查 cordis.patch.yml。')
  }
}

function insert(source, patch, server) {
  const {rows, start, flow} = readList(source)
  if (source.includes(server) || rows.some(row => Array.isArray(row.insert) && row.insert.some(item =>
    item?.config?.serverName === server || item?.id === server || item?.id === server + '_events'))) {
    fail('同名的 DeepSeek Harness 服务已存在。')
  }
  // Insert a single owned entry, preserving even the BOM and final newline.
  const offset = flow ? start + 1 : start
  const encoded = JSON.stringify(patch)
  const indent = source.slice(source.lastIndexOf('\n', start - 1) + 1, start).replace(/^\uFEFF/, '')
  if (!flow && !/^ *$/.test(indent)) fail('暂不能自动合并此 DeepSeek Harness 配置。')
  const segment = flow ? encoded + (rows.length ? ',' : '') :
    '- ' + encoded + (source.includes('\r\n') ? '\r\n' : '\n') + indent
  const after = source.slice(0, offset) + segment + source.slice(offset)
  if (!isDeepStrictEqual(readList(after).rows, [patch, ...rows])) {
    fail('无法保留原有的 DeepSeek Harness 配置。')
  }
  return { after, digest: hash(segment), length: segment.length }
}

export function installDsh(root, config) {
  const { id, name, hookToken } = config
  const { patch, key } = paths(root, id)
  if (!regular(root, true)) mkdirSync(root, { recursive: true, mode: 0o700 })
  const before = current(patch)
  if (current(key) !== null) fail('DeepSeek Harness 连接文件已存在。')
  const {command, args, env} = JSON.parse(config.entry)
  const grant = {home: args.at(-1)}
  if (!config.eventsOnly) grant.token = env.COCLON_CONNECTION
  const entries = config.eventsOnly?[]:[{
    id: name, name: '@deepseek-ai/dsh-mcp-client',
    config: {serverName: name, transport: 'stdio', command,
      args: [args[0], observer, 'mcp', key]},
  }]
  if (hookToken) {
    grant.hookToken = hookToken
    grant.folder = config.folder
    if (config.allWorkspaces) grant.allWorkspaces = true
    entries.push({id: name + '_events', name: observer, config: {command, key}})
  }
  const secret = JSON.stringify(grant)
  // No credentials in --dump-config or the desktop installation receipt.
  const {after, digest, length} = insert(before ?? '[]\n', { insert: entries }, name)
  rewrite(key, null, secret)
  try { rewrite(patch, before, after) }
  catch (error) { rewrite(key, secret, null); throw error }
  return { id, root, digest, length, keyDigest: hash(secret), created: before === null, ...(config.eventsOnly?{eventsOnly:true}:{}) }
}

export function planReminderDsh(root,receipt) {
  const {patch,key}=paths(root,receipt.id)
  const before=current(patch),secret=current(key)
  const conflict=()=>fail('DeepSeek Harness 提醒配置有变化，请核对后重新接入。')
  if(!before || !secret || hash(secret)!==receipt.keyDigest)conflict()
  const server='coclon_'+receipt.id.slice(0,8)+'_events'
  const {rows,nodes,flow}=readList(before)
  const matches=rows.flatMap((row,i)=>row.insert?.[0]?.id===server?[i]:[])
  if(matches.length!==1)conflict()
  const [i]=matches
  const start=nodes[i].range[0]-(flow?0:2),end=start+receipt.length
  const original=before.slice(start,end)
  if(hash(original)!==receipt.digest)conflict()
  const old=JSON.stringify(rows[i])
  const item=rows[i].insert[0]
  if(!original.includes(old) || item.config.key!==key)conflict()
  item.name=observer
  item.config.command=process.execPath
  const segment=original.replace(old,()=>JSON.stringify(rows[i]))
  const after=before.slice(0,start)+segment+before.slice(end)
  if(!isDeepStrictEqual(readList(after).rows,rows))conflict()
  return {path:patch,before,after,next:{...receipt,digest:hash(segment),length:segment.length}}
}

export function detachDsh(root, receipt) {
  if (receipt.root !== root) fail('DeepSeek Harness 配置目录更改，请手动清理旧连接。')
  const { patch, key } = paths(root, receipt.id)
  if (!regular(root, true)) return
  const before = current(patch)
  const secret = current(key)
  if (secret !== null && hash(secret) !== receipt.keyDigest) fail('连接密钥文件已修改，请手动检查。')
  if (before !== null) {
    const server = 'coclon_' + receipt.id.slice(0, 8) + (receipt.eventsOnly?'_events':'')
    const { rows, nodes, flow } = readList(before)
    const index = rows.findIndex(row => Array.isArray(row.insert) && row.insert.some(item => item?.id === server))
    if (index !== -1) {
      const start = nodes[index].range[0] - (flow ? 0 : 2)
      const end = start + receipt.length
      if (hash(before.slice(start, end)) !== receipt.digest) fail('接入配置已被修改，请手动移除相应的 DeepSeek Harness 条目。')
      const after = before.slice(0, start) + before.slice(end)
      if (!isDeepStrictEqual(readList(after).rows, rows.toSpliced(index, 1))) fail('无法安全移除此连接。')
      rewrite(patch, before, receipt.created && after === '[]\n' ? null : after)
    }
  }
  if (secret !== null) rewrite(key, secret, null)
  return {ok: true}
}

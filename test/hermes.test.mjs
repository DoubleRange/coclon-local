import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync, linkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import YAML from '../vendor/yaml/index.cjs'
import { configuration } from '../lib/connection-config.mjs'
import { installHermes, detachHermes } from '../lib/hermes.mjs'

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'Hermes 本机 & 测试-'))
  const root = join(home, 'test-hermes'), path = join(root, 'config.yaml')
  t.after(()=>rmSync(home,{recursive:true,force:true,maxRetries:5}))
  mkdirSync(root)
  const connect = (events=true)=>{
    const grant={id:randomUUID(), token:randomBytes(32).toString('hex'),
      hookToken:events ? randomBytes(32).toString('hex') : ''}
    return {...configuration(home,grant,'hermes'), folder:home, hookToken:grant.hookToken}
  }
  const text=()=>readFileSync(path,'utf8')
  return {home, root, path, text, connect}
}

test('Hermes installs a local plugin only for automatic suggestions and restores untouched YAML byte for byte', t=>{
  const {root,path,text,connect}=fixture(t)
  for (const before of [
    null,'', '# Leave header alone\n','{}\n',
    '\uFEFF# comment\r\nmodel: "gpt" # unchanged\r\nmcp_servers: {}\r\nplugins:\r\n  enabled: []\r\n',
    "mcp_servers:\n  demo: {command: other}\nplugins:\n  enabled:\n  - tool\n  disabled: [unused]\n",
    'plugins: {enabled: [example]}\nmodel: test',
    '{model: gpt, plugins: {disabled: [x]}, mcp_servers: {empty: {}}}',
    'plugins:\n  enabled:\n    - old\nmcp_servers:\n  old:\n    command: "foo"',
  ]) {
    if (before!==null) writeFileSync(path,before)
    const config=connect()
    const receipt=installHermes(root,config)
    const after=YAML.parse(text())
    const entry=JSON.parse(config.entry)
    assert.deepEqual(after.mcp_servers[config.name],entry)
    assert(after.plugins.enabled.includes(config.name))
    const plugin=join(root,'plugins',config.name)
    assert(existsSync(join(plugin,'plugin.yaml')))
    assert(!readFileSync(join(plugin,'__init__.py'),'utf8').includes(config.hookToken))
    const bridge=JSON.parse(readFileSync(join(plugin,'connection.json'),'utf8'))
    assert.equal(bridge.argv.at(-1),config.hookToken)
    assert(!JSON.stringify(receipt).includes(config.hookToken))
    assert.match(entry.env.COCLON_CONNECTION_TOKEN,/^[a-f0-9]{64}$/)
    assert(!JSON.stringify(receipt).includes(entry.env.COCLON_CONNECTION_TOKEN))
    assert(!text().includes(config.hookToken))
    assert.throws(()=>installHermes(root,config))
    detachHermes(root,receipt)
    assert.equal(existsSync(path)?text():null,before)
    assert(!existsSync(plugin))
  }
})

test('Hermes MCP-only connection does not install a plugin or change an existing plugin list',t=>{
  const {root,path,text,connect}=fixture(t)
  const initial='plugins: {enabled: [old]}\n'
  writeFileSync(path,initial)
  const config=connect(false), receipt=installHermes(root,config)
  assert.deepEqual(YAML.parse(text()).plugins.enabled,['old'])
  assert(!existsSync(join(root,'plugins')))
  detachHermes(root,receipt)
  assert.equal(text(),initial)
})

test('Hermes independent grants survive detach and unrelated user edits',t=>{
  const {root,path,text,connect}=fixture(t)
  writeFileSync(path,'# future setting\nmodel: test\n')
  const a=connect(),b=connect()
  const first=installHermes(root,a), second=installHermes(root,b)
  writeFileSync(path,text()+'other: 1\n')
  detachHermes(root,first)
  const value=YAML.parse(text())
  assert.equal(value.other,1)
  assert.equal(value.model,'test')
  assert.deepEqual(value.plugins.enabled,[b.name])
  assert.deepEqual(Object.keys(value.mcp_servers),[b.name])
  detachHermes(root,second)
  assert(!text().includes(b.name))
  assert(text().includes('# future setting'))
  assert.equal(YAML.parse(text()).other,1)
})

test('Hermes detach preserves unrelated bytes after edits, including 64-bit IDs and octal values',t=>{
  const {root,path,text,connect}=fixture(t)
  const settings='n: 9223372036854775807, ids: [0555, 007], key: "on", flag: yes'
  for (const before of [
    '\uFEFF# config\r\nn: 9223372036854775807\r\nids: [0555, 007] # modes\r\nmodel: old\r\n',
    '{model: old, '+settings+'}',
    'model: old\nmcp_servers: {local: {'+settings+'}}\nplugins: {enabled: [demo]}\n',
    'model: old\nmcp_servers:\n  local: {'+settings+'}\nplugins:\n  enabled:\n  - demo # keep this\n',
    'model: old\nmcp_servers: {}\nplugins:\n  disabled: [demo]\n',
  ]) {
    writeFileSync(path,before)
    const receipt=installHermes(root,connect())
    writeFileSync(path,text().replace('model: old','model: new'))
    detachHermes(root,receipt)
    assert.equal(text(),before.replace('model: old','model: new'))
  }
})

test('Hermes removes overlapping grants in either order without reformatting other YAML',t=>{
  const {root,path,text,connect}=fixture(t)
  const initial='plugins: {enabled: [mine]}\nmcp_servers: {mine: {number: 9223372036854775807}}\n'
  const edit='ids: [0555, 007] # preserve Python YAML meaning\n'
  for (const reverse of [true,false]) {
    writeFileSync(path,initial)
    const grants=[installHermes(root,connect()),installHermes(root,connect())]
    if (reverse) grants.reverse()
    writeFileSync(path,text()+edit)
    detachHermes(root,grants[0])
    assert(text().includes('mine: {number: 9223372036854775807}'))
    assert(text().endsWith(edit))
    assert.deepEqual(YAML.parse(text()).plugins.enabled,[grants[1].name,'mine'])
    detachHermes(root,grants[1])
    assert.equal(text(),initial+edit)
  }
})

test('Hermes handles external YAML reformatting, comments, and removal of the last unrelated block item',t=>{
  const {root,path,text,connect}=fixture(t)
  writeFileSync(path,'mcp_servers:\n  old: {}\nplugins:\n  enabled:\n  - old\n')
  const config=connect()
  const receipt=installHermes(root,config)
  const external='n: 9223372036854775807\nids: [0555, 007]\n'
  const entry=YAML.stringify({[config.name]:JSON.parse(config.entry)}).trimEnd().replace(/^/gm,'  ')
  writeFileSync(path,'mcp_servers:\n'+entry+'\nplugins:\n  enabled:\n  - '+config.name+'\n'+external)
  detachHermes(root,receipt)
  const data=YAML.parse(text())
  assert.deepEqual(data.mcp_servers,{})
  assert.deepEqual(data.plugins.enabled,[])
  assert(text().endsWith(external))
  const next=installHermes(root,config)
  const entryJSON=JSON.stringify(JSON.parse(config.entry))
  writeFileSync(path,'mcp_servers: {old: {}, # keep, comma\n  '+config.name+': '+entryJSON+'}\n'+
    'plugins: {enabled: [old, '+config.name+', ]}\n'+external)
  detachHermes(root,next)
  assert(text().includes('# keep, comma'))
  assert(text().endsWith(external))
  assert.deepEqual(YAML.parse(text()).plugins.enabled,['old'])
  assert.deepEqual(YAML.parse(text()).mcp_servers,{old:{}})
})

test('Hermes keeps the plugin and edited configuration intact if the server no longer matches',t=>{
  const {root,path,text,connect}=fixture(t)
  const config=connect()
  const receipt=installHermes(root,config)
  const modified=text().replace('"command":','"user_setting":true,"command":')+'ids: [0555, 007]\n'
  writeFileSync(path,modified)
  assert.throws(()=>detachHermes(root,receipt))
  assert.equal(text(),modified)
  assert(existsSync(join(root,'plugins',config.name,'connection.json')))
})

test('Hermes refuses ambiguous config and existing paths, and never deletes changed plugin files',t=>{
  const {root,path,text,connect}=fixture(t)
  const config=connect()
  for (const bad of [
    'mcp_servers: []','plugins: {enabled: true}','key: 1\nkey: 2\n',
    'old: &a {x: 4}\nother: *a', 'plugins: {disabled: ['+config.name+']}',
    '---\nx: true\n---\nx: false\n','{','plain text','plugins: null','mcp_servers: null',
  ]) {
    writeFileSync(path,bad)
    assert.throws(()=>installHermes(root,config))
    assert.equal(text(),bad)
  }
  writeFileSync(path,'model: ok\n')
  const file=join(root,'plugins',config.name,'__init__.py')
  mkdirSync(dirname(file),{recursive:true})
  writeFileSync(file,'# prior owner')
  assert.throws(()=>installHermes(root,config))
  assert.equal(readFileSync(file,'utf8'),'# prior owner')
  const b=connect()
  const receipt=installHermes(root,b)
  const target=join(root,'plugins',b.name,'__init__.py')
  writeFileSync(target,'# edited')
  assert.throws(()=>detachHermes(root,receipt))
  assert.equal(readFileSync(target,'utf8'),'# edited')
  linkSync(path,join(root,'link'))
  assert.throws(()=>installHermes(root,connect()))
})

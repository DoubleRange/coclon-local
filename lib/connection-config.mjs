import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

const adapter = fileURLToPath(new URL('../bin/adapter.mjs',import.meta.url))
// The Windows bundle uses a content-addressed runtime directory. An old
// event command keeps running the classifier installed with that bundle.
export const reminderRuntime=createHash('sha256').update(JSON.stringify([process.execPath,adapter])).digest('hex')
const encoded = JSON.stringify

export function configuration(home, grant, client='codex') {
  const name = 'coclon_' + grant.id.slice(0,8)
  const command = process.execPath
  const args = ['--disable-warning=ExperimentalWarning',adapter,'mcp',home]
  // Use a recognized secret suffix in Hermes' settings viewer.
  const env = client==='hermes'?{ COCLON_CONNECTION_TOKEN:grant.token }:{ COCLON_CONNECTION:grant.token }
  const codex = [
    '[mcp_servers.'+name+']',
    'command = '+encoded(command), 'args = '+encoded(args),
    '[mcp_servers.'+name+'.env]', 'COCLON_CONNECTION = '+encoded(grant.token),
  ].join('\n')
  const entry = { command,args,env }
  const config = {
    id:grant.id, name, codex,
    json:encoded({mcpServers:{[name]:entry}},null,2), entry:encoded(entry,null,2),
    hooks:'',
  }
  if (grant.hookToken && !['hermes','dsh'].includes(client)) {
    // No user input, model text, or project folder is interpolated into a
    // shell. Only paths owned by the local runtime and a random hex token.
    const paths = [command,adapter,home].map(p=>p.replaceAll('\\','/'))
    if (paths.some(p=>/[\x00-\x1f"$%!\x60]/u.test(p))) {
      throw Object.assign(new Error('运行目录含有特殊字符，请关闭自动建议后重新创建连接'),{statusCode:400})
    }
    // An entirely quoted executable is a string expression in PowerShell.
    // Leave just the validated drive root unquoted, never a path component.
    // The same command must also accept UTF-8 stdin in cmd.exe and Git Bash.
    const exe = /^[a-z]:\//i.test(paths[0])
      ? paths[0].slice(0,3)+'"'+paths[0].slice(3)+'"'
      : '"'+paths[0]+'"'
    const invoke = exe+' --disable-warning=ExperimentalWarning "'+paths[1]+'" hook "'+paths[2]+'" '+grant.hookToken
    // Codex and Claude Code run the observer in the background. Empty JSON
    // contains no instructions, context, system message or control decision.
    const handler = [{hooks:[{type:'command',command:invoke,timeout:client==='cursor'?10:5,
      ...(client==='codex'||client==='claude'?{async:true}:{})}]}]
    const events=client==='cursor'
      ? {version:1,hooks:{beforeSubmitPrompt:handler[0].hooks,stop:handler[0].hooks}}
      : {hooks:{ UserPromptSubmit:handler, Stop:handler }}
    config.hooks = encoded(events,null,2)
  }
  return config
}

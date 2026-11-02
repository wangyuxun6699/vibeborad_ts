import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, chmodSync } from 'node:fs'
import { dirname, resolve, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../..')
const require = createRequire(join(repo, 'package.json'))
const { build } = require('esbuild')
const cache = join(here, '.repro-cache')
mkdirSync(cache, { recursive: true })
const results = []
async function load(path) {
  const output = join(cache, path.replaceAll('/', '_') + '.mjs')
  await build({entryPoints:[join(repo,path)],outfile:output,bundle:true,platform:'node',format:'esm',logLevel:'silent'})
  return import(pathToFileURL(output))
}
const logs = await load('src/utils/logStream.js')
const raw = logs.parseLine('Booting device: ready')
results.push({id:'R01',finding:'非 ESP-IDF 标准前缀文本没有 raw 字段，LogPanel 导出 raw 时丢失原文',confirmed:raw.raw === undefined,actual:raw})

const originalFetch = globalThis.fetch
globalThis.fetch = async () => new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('data: {"log":"started"}\n\n'));c.close()}}),{status:200})
for (const [id,path,method,args] of [
 ['R02','src/utils/compiler.js','compileFirmware',['void app_main(void){}',{},()=>{}]],
 ['R03','src/utils/huangshanCompiler.js','buildHuangshanWorkspace',[{files:{}}]],
]) {
  const mod = await load(path)
  const state = await Promise.race([mod[method](...args).then(()=>'resolved',()=>'rejected'),new Promise(r=>setTimeout(()=>r('pending-after-stream-end'),80))])
  results.push({id,finding:'SSE 流结束但缺少 done 时 Promise 不结束',confirmed:state==='pending-after-stream-end',actual:state})
}
globalThis.fetch = originalFetch

const originalWS = globalThis.WebSocket
const originalTimer = globalThis.setTimeout
const sockets=[], retries=[]
globalThis.WebSocket = class {constructor(){sockets.push(this)} close(){this.onclose?.()}}
globalThis.setTimeout = callback => {retries.push(callback);return retries.length}
try {
 const stream=logs.createWsLogStream('test.invalid',()=>{},()=>{})
 sockets[0].onclose();stream.stop();retries[0]()
 results.push({id:'R04',finding:'断线重连计时器在 stop 后仍创建新 WebSocket',confirmed:sockets.length===2,actual:{socketCount:sockets.length}})
} finally {globalThis.WebSocket=originalWS;globalThis.setTimeout=originalTimer}

const renderer=await import(pathToFileURL(join(repo,'backend/huangshan-service/lvglRender.mjs')))
const base={displayName:'Audit',description:'Same labels'}
const a=renderer.createHuangshanLvglPreviewPackage({...base,files:{'main.c':'lv_label_set_text(label, "Hello"); lv_obj_set_size(label, 10, 10);'}})
const b=renderer.createHuangshanLvglPreviewPackage({...base,files:{'main.c':'lv_label_set_text(label, "Hello"); lv_obj_set_size(label, 300, 300);'}})
results.push({id:'R05',finding:'黄山派预览重新生成语义界面，用户布局尺寸修改不进入原生渲染源码',confirmed:a.files['app_ui.c']===b.files['app_ui.c'],actual:{generatedSourceIdentical:a.files['app_ui.c']===b.files['app_ui.c']}})

const handshake=spawnSync(process.execPath,[join(repo,'backend/mcp-server/server.mjs')],{input:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'audit',version:'1'}}})+'\n',encoding:'utf8'})
results.push({id:'R09',finding:'中文目录下 MCP 入口比较未编码路径，进程正常退出但没有响应',confirmed:handshake.status===0&&!handshake.stdout.trim(),actual:{exitCode:handshake.status,stdout:handshake.stdout}})
const mcp=await import(pathToFileURL(join(repo,'backend/mcp-server/server.mjs')))
const response=await mcp.dispatchTool('initialize',{})
results.push({id:'R06',finding:'标准 MCP initialize 请求返回 tool-not-found',confirmed:response.code==='tool-not-found',actual:response})

const nordic=await import(pathToFileURL(join(repo,'backend/nordic-compiler-service/server.mjs')))
const args=nordic.createWestBuildArgs({boardTarget:'xiao_ble',projectDir:'/tmp/audit-example',writtenFiles:['sysbuild.conf','src/main.c']})
results.push({id:'R07',finding:'构建命令不显式启用 sysbuild，依赖外部 west 全局配置',confirmed:!args.includes('--sysbuild'),actual:args})

const work=mkdtempSync(join(tmpdir(),'vibeboard-audit-hs-'))
let hsServer
try {
 const workspace=join(work,'workspace'),sdk=join(work,'sdk'),buildDir=join(workspace,'project/build_sf32lb52-lchspi-ulp_hcpu')
 mkdirSync(join(workspace,'scripts'),{recursive:true});mkdirSync(sdk);mkdirSync(buildDir,{recursive:true})
 writeFileSync(join(sdk,'export.sh'),'')
 writeFileSync(join(buildDir,'main.bin'),'old-image')
 const script=join(workspace,'scripts/build.sh')
 writeFileSync(script,'#!/bin/sh\nsleep 0.2\nprintf new-image > project/build_sf32lb52-lchspi-ulp_hcpu/main.bin\n')
 chmodSync(script,0o755)
 process.env.HUANGSHAN_WORKSPACE=workspace;process.env.SIFLI_SDK_PATH=sdk
 const hs=await import(pathToFileURL(join(repo,'backend/huangshan-service/server.mjs')))
 hsServer=hs.createServer();await new Promise(r=>hsServer.listen(0,'127.0.0.1',r))
 const http=await fetch(`http://127.0.0.1:${hsServer.address().port}/huangshan/build`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{"files":{}}'})
 const body=await http.text();const done=body.split('\n').filter(x=>x.startsWith('data: ')).map(x=>JSON.parse(x.slice(6))).find(x=>x.done)
 const reported=done.artifactSummary.artifacts.find(x=>x.name==='main.bin').sha256
 const actual=createHash('sha256').update(readFileSync(join(buildDir,'main.bin'))).digest('hex')
 results.push({id:'R08',finding:'黄山派构建响应产物摘要在构建结束前计算，返回旧产物哈希',confirmed:reported!==actual,actual:{reported,actual,status:done.status}})
} finally {if(hsServer) await new Promise(r=>hsServer.close(r));rmSync(work,{recursive:true,force:true})}

writeFileSync(join(here,'reproduction-results.json'),JSON.stringify(results,null,2)+'\n')
for(const result of results) console.log(result.id,result.confirmed?'CONFIRMED':'NOT CONFIRMED',result.finding)
if(results.some(x=>!x.confirmed))process.exitCode=1

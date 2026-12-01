import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { collectHuangshanContractValues, HUANGSHAN_CAPABILITY_IDS } from '../../modules/huangshan-examples/capabilityContracts.js'

const approvedConfig = new Set(collectHuangshanContractValues(HUANGSHAN_CAPABILITY_IDS, 'projConf'))
const approvedIncludes = collectHuangshanContractValues(HUANGSHAN_CAPABILITY_IDS, 'includePaths')

export function copyPublicBuildProject(source, destination) {
  cpSync(source, destination, {
    recursive: true,
    filter: file => !/^(?:build_|\.sconsign)/.test(basename(file)),
  })
}

export function writePublicApp(workspace, files) {
  if (!files || typeof files !== 'object' || Array.isArray(files)) throw new Error('请选择或创建一个黄山派应用。')
  const sources = Object.keys(files).filter(file => /^src\/gui_apps\/[A-Za-z0-9_]{1,80}\/main\.c$/.test(file))
  if (sources.length !== 1 || typeof files[sources[0]] !== 'string' || !files[sources[0]].trim()) {
    throw new Error('请提交一个应用的 main.c。')
  }
  const source = sources[0]
  const folder = dirname(source)
  const script = `${folder}/SConscript`
  const config = 'project/proj.conf'
  if (Object.keys(files).some(file => ![source, script, config].includes(file)) ||
      (Object.hasOwn(files, config) && typeof files[config] !== 'string')) {
    throw new Error('公开编译支持应用代码和工作台的板卡配置。')
  }
  if (existsSync(join(workspace, folder))) throw new Error('应用名称与内置例程重复，请更换应用名称。')
  const options = [...new Set((files[config] || '').trim().split(/\r?\n/).filter(Boolean))]
    .filter(line => line !== '# VibeBoard Huangshan generated capability config')
  if (options.some(line => !approvedConfig.has(line))) throw new Error('请选择工作台支持的板卡配置。')

  mkdirSync(join(workspace, folder), { recursive: true })
  writeFileSync(join(workspace, source), files[source])
  // Public callers submit source. The launcher owns the Python build script.
  writeFileSync(join(workspace, script), `from building import *
import os
import rtconfig

cwd = GetCurrentDir()
inc = [cwd, os.path.join(rtconfig.SIFLI_SDK, 'rtos/rtthread/components/drivers/include')]
inc += [${approvedIncludes.join(', ')}]
group = DefineGroup('App_watch_demo', Glob('*.c'), depend=[''], CPPPATH=inc)
Return('group')
`)
  if (options.length) {
    const target = join(workspace, config)
    writeFileSync(target, `${readFileSync(target, 'utf8').trimEnd()}\n${options.join('\n')}\n`)
  }
}

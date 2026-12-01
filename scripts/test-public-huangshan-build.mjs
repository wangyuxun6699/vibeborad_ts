import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { copyPublicBuildProject, writePublicApp } from '../backend/huangshan-service/publicBuild.mjs'

test('public builds only apply application source and approved configuration in a fresh workspace', t => {
  const root = mkdtempSync(join(tmpdir(), 'vb-public-build-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const baseline = join(root, 'baseline')
  const workspace = join(root, 'job')
  mkdirSync(join(baseline, 'project/build_previous'), { recursive: true })
  writeFileSync(join(baseline, 'project/proj.conf'), 'CONFIG_BLUETOOTH=y\n')
  copyPublicBuildProject(baseline, workspace)
  assert.throws(() => readFileSync(join(workspace, 'project/build_previous/main.bin')), { code: 'ENOENT' })

  const code = 'int app_main(void) { return 0; }'
  const file = 'src/gui_apps/Visitor/main.c'
  assert.throws(() => writePublicApp(workspace, { [file]: code, 'project/proj.conf': 'CONFIG_UNKNOWN=y' }), /板卡配置/)
  writePublicApp(workspace, {
    [file]: code,
    'src/gui_apps/Visitor/SConscript': 'visitor supplied build script',
    'project/proj.conf': 'CONFIG_BSP_USING_ADC1=y',
  })
  assert.equal(readFileSync(join(workspace, file), 'utf8'), code)
  assert.doesNotMatch(readFileSync(join(workspace, 'src/gui_apps/Visitor/SConscript'), 'utf8'), /visitor supplied/)
  assert.match(readFileSync(join(workspace, 'project/proj.conf'), 'utf8'), /CONFIG_BSP_USING_ADC1=y/)
  assert.throws(() => writePublicApp(workspace, { [file]: code }), /名称与内置例程重复/)
  assert.equal(readFileSync(join(baseline, 'project/proj.conf'), 'utf8'), 'CONFIG_BLUETOOTH=y\n')
})

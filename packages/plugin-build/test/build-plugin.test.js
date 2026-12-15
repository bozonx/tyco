import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const builder = fileURLToPath(
  new URL('../bin/build-plugin.mjs', import.meta.url)
)
const locales = JSON.parse(
  await readFile(
    new URL('../../plugin-sdk/src/locales.json', import.meta.url),
    'utf8'
  )
)

/** @param {import('node:test').TestContext} context */
async function fixture(context) {
  const cwd = await mkdtemp(join(tmpdir(), 'tyco-plugin-build-'))
  context.after(() => rm(cwd, { recursive: true, force: true }))
  await mkdir(join(cwd, 'src'))
  await mkdir(join(cwd, 'dist'))
  return cwd
}

test('packages the manifest, locale dictionaries and referenced offline icons', async (context) => {
  const cwd = await fixture(context)
  const manifest = {
    id: 'BuildProbe',
    version: '1.0.0',
    apiVersion: 2,
    capabilities: [],
    defaultLocale: 'en-US',
    locales: Object.fromEntries(
      locales.map((/** @type {string} */ locale) => [locale, { title: locale }])
    ),
  }
  await writeFile(
    join(cwd, 'src/index.ts'),
    `
    export default () => ({
      ...${JSON.stringify(manifest)},
      init(ctx) { ctx.registerToolbarItems([{ id: 'probe', icon: 'mdi:check', action: () => 'done' }]) }
    })
  `
  )
  await run(process.execPath, [builder], { cwd })
  const plugin = JSON.parse(
    await readFile(join(cwd, 'dist/plugin.tyco-plugin'), 'utf8')
  )
  assert.equal(plugin.manifest.id, manifest.id)
  assert.deepEqual(plugin.manifest.locales, manifest.locales)
  assert.deepEqual(Object.keys(plugin.manifest.icons.icons), ['check'])
})

test('fails when plugin code references an unknown offline icon', async (context) => {
  const cwd = await fixture(context)
  await writeFile(
    join(cwd, 'src/index.ts'),
    "export default () => ({ icon: 'mdi:tyco-nonexistent-test-icon' })"
  )
  await assert.rejects(
    run(process.execPath, [builder], { cwd }),
    /Plugin contains unknown icons/
  )
})

test('rejects an invalid manifest without writing an installable package', async (context) => {
  const cwd = await fixture(context)
  await writeFile(
    join(cwd, 'src/index.ts'),
    "export default () => ({ id: 'BuildProbe', version: 'invalid' })"
  )
  await assert.rejects(
    run(process.execPath, [builder], { cwd }),
    /Invalid plugin version/
  )
  await assert.rejects(readFile(join(cwd, 'dist/plugin.tyco-plugin')), {
    code: 'ENOENT',
  })
})

import { readFile, readdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../../../..')
export async function startRuntimeFixture() {
  const locales = JSON.parse(
    await readFile(
      resolve(root, 'packages/plugin-sdk/src/locales.json'),
      'utf8'
    )
  )
  /** @type {{ manifest: object; module: string }[]} */
  const packages = []
  for (const name of await readdir(resolve(root, 'packages'))) {
    if (
      !name.startsWith('plugin-') ||
      ['plugin-sdk', 'plugin-build'].includes(name)
    )
      continue
    packages.push(
      JSON.parse(
        await readFile(
          resolve(root, 'packages', name, 'dist/plugin.tyco-plugin'),
          'utf8'
        )
      )
    )
  }
  const manifest = {
    id: 'RuntimeProbe',
    version: '1.0.0',
    apiVersion: 2,
    capabilities: [],
    defaultLocale: 'en-US',
    locales: Object.fromEntries(locales.map((locale) => [locale, {}])),
  }
  packages.push({
    manifest,
    module: `export default () => ({ ...${JSON.stringify(manifest)}, async init(ctx) {
  if (typeof window !== 'undefined' || typeof document !== 'undefined' || typeof globalThis.__TAURI_INTERNALS__ !== 'undefined') throw new Error('Host globals exposed');
  let blocked = false; try { await fetch('/forbidden'); } catch { blocked = true; } if (!blocked) throw new Error('Worker network exposed');
  blocked = false; try { globalThis.eval('1'); } catch { blocked = true; } if (!blocked) throw new Error('Worker eval exposed');
  ctx.registerToolbarItems([{ id: 'hang', action: () => { while (true) {} } }]);
} })`,
  })
  const serve = async (request, response) => {
    try {
      const path = new URL(request.url ?? '/', 'http://localhost').pathname
      let body
      let type = 'application/javascript'
      if (path === '/') {
        type = 'text/html'
        body =
          '<!doctype html><html><body><script src="/harness.js"></script></body></html>'
        response.setHeader(
          'Content-Security-Policy',
          `default-src 'none'; script-src 'self'; connect-src 'self'; frame-src ${runtimeOrigin}; style-src 'none'`
        )
      } else if (path === '/harness.js')
        body = await readFile(
          resolve(import.meta.dirname, 'plugin-runtime-browser.js')
        )
      else if (path === '/packages.json') {
        type = 'application/json'
        body = JSON.stringify({
          runtimeOrigin,
          packages: packages.map((item, index) => ({
            manifest: item.manifest,
            url: `/packages/${index}.js`,
          })),
        })
      } else if (/^\/packages\/\d+\.js$/.test(path))
        body = packages[Number(path.match(/\d+/)?.[0] ?? '')].module
      else if (
        [
          '/runtime/index.html',
          '/runtime/frame.js',
          '/runtime/worker.js',
          '/runtime/protocol.js',
        ].includes(path)
      ) {
        if (path.endsWith('.html')) type = 'text/html'
        body = await readFile(
          path === '/runtime/protocol.js'
            ? resolve(root, 'packages/plugin-sdk/src/runtime-protocol.js')
            : resolve(
                root,
                'src-tauri/plugin-runtime',
                path.split('/').at(-1) ?? ''
              )
        )
        response.setHeader(
          'Content-Security-Policy',
          `default-src 'none'; script-src 'self'; connect-src 'none'; worker-src ${path.endsWith('.html') ? "'self'" : "'none'"}; object-src 'none'; base-uri 'none'; frame-src 'none'`
        )
      } else {
        response.writeHead(404).end()
        return
      }
      response.setHeader('Content-Type', `${type}; charset=utf-8`)
      response.setHeader('Access-Control-Allow-Origin', '*')
      response.setHeader('Cache-Control', 'no-store')
      response.end(body)
    } catch (error) {
      response.writeHead(500).end(String(error))
    }
  }
  async function listen(server) {
    await new Promise((ready, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', ready)
    })
    return `http://127.0.0.1:${server.address().port}`
  }
  const runtime = createServer(serve)
  const host = createServer(serve)
  const runtimeOrigin = await listen(runtime)
  try {
    const origin = await listen(host)
    return {
      origin,
      close() {
        return Promise.all(
          [host, runtime].map(
            (server) => new Promise((done) => server.close(done))
          )
        )
      },
    }
  } catch (error) {
    runtime.close()
    throw error
  }
}

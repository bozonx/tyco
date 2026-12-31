#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { createServer } from 'node:http'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const runFile = promisify(execFile)
const isWindows = process.platform === 'win32'
const root = resolve(import.meta.dirname, '..')
const home = await mkdtemp(resolve(tmpdir(), 'tyco-desktop-smoke-'))
const binary = resolve(
  root,
  process.env.TYCO_TEST_APP ??
    `src-tauri/target/debug/tyco${isWindows ? '.exe' : ''}`
)
const runtimeDir = resolve(home, 'runtime')
await mkdir(runtimeDir, { mode: 0o700 })
const defaultUserDataDir = isWindows
  ? resolve(home, 'AppData/Roaming/com.tyco.app')
  : resolve(home, '.local/share/com.tyco.app')
await mkdir(defaultUserDataDir, { recursive: true })
await writeFile(
  resolve(defaultUserDataDir, 'tyco-user.json'),
  JSON.stringify({
    formatVersion: 1,
    dataId: '00000000-0000-4000-8000-000000000001',
  })
)
// Xvfb reads no input devices: a stand-in ydotool replays the keys through
// XTest, so the quick insertion runs Tyco's whole path
const toolsDir = resolve(home, 'bin')
const ydotoolSocket = resolve(runtimeDir, 'ydotool.sock')
const ydotoolStandIn = resolve(root, 'scripts/linux-platform/ydotool-xtest.py')
if (!isWindows) {
  await mkdir(toolsDir)
  await symlink(ydotoolStandIn, resolve(toolsDir, 'ydotool'))
}
const endpoint = 'http://127.0.0.1:4444'
const appEnv = {
  ...process.env,
  TYCO_DEV_HOME: home,
  // Startup warmup briefly focuses the quick window independently of a run.
  TYCO_QUICK_WARMUP: '0',
  ...(!isWindows
    ? {
        XDG_RUNTIME_DIR: runtimeDir,
        PATH: `${toolsDir}:${process.env.PATH}`,
        YDOTOOL_SOCKET: ydotoolSocket,
        XDG_SESSION_TYPE: 'x11',
        XDG_CURRENT_DESKTOP: 'Openbox',
        XDG_SESSION_DESKTOP: 'openbox',
        WAYLAND_DISPLAY: '',
        GDK_BACKEND: 'x11',
        WEBKIT_DISABLE_DMABUF_RENDERER: '1',
      }
    : {}),
}
let proxyRequestCount = 0
/** @typedef {{ role: string; content?: string; tool_call_id?: string }} SmokeMessage */
/**
 * @typedef {{
 *   stream?: boolean
 *   messages: SmokeMessage[]
 *   tools?: { function: { name: string } }[]
 * }} SmokeChatRequest
 */
/** @type {SmokeChatRequest[]} */
const chatRequests = []
const server = createServer(async (request, response) => {
  if (request.url === '/smoke/chat/completions') {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    /** @type {SmokeChatRequest} */
    const body = JSON.parse(Buffer.concat(chunks).toString())
    chatRequests.push(body)
    const completion = { id: 'native-smoke', created: 1, model: 'native-smoke' }
    if (!body.stream) {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(
        JSON.stringify({
          ...completion,
          object: 'chat.completion',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: 'Native smoke' },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        })
      )
      return
    }
    const prompt = body.messages
      .filter(({ role }) => role === 'user')
      .at(-1)?.content
    const isPlugin = prompt === 'Run the plugin command.'
    const commandId = isPlugin ? 'plugin-smoke' : 'quiet-smoke'
    const callId = isPlugin ? 'native-plugin-call' : 'native-script-call'
    const tool = body.tools?.find(({ function: tool }) =>
      tool.name.startsWith(`${commandId}_`)
    )
    const isCall =
      tool &&
      !body.messages.some(
        (message) => message.role === 'tool' && message.tool_call_id === callId
      )
    const delta = isCall
      ? {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: callId,
              type: 'function',
              function: {
                name: tool.function.name,
                arguments: JSON.stringify(
                  isPlugin ? { text: 'worker input' } : {}
                ),
              },
            },
          ],
        }
      : {
          role: 'assistant',
          content: isPlugin
            ? 'Native plugin turn complete.'
            : 'Native tool turn complete.',
        }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    for (const choice of [
      { index: 0, delta, finish_reason: null },
      { index: 0, delta: {}, finish_reason: isCall ? 'tool_calls' : 'stop' },
    ]) {
      response.write(
        `data: ${JSON.stringify({ ...completion, object: 'chat.completion.chunk', choices: [choice] })}\n\n`
      )
    }
    response.end('data: [DONE]\n\n')
    return
  }
  proxyRequestCount += 1
  response.writeHead(204)
  response.end()
})
const ydotoold = isWindows
  ? undefined
  : spawn('python3', [ydotoolStandIn, '--daemon', ydotoolSocket], {
      stdio: 'ignore',
    })
const driver = spawn(process.env.TYCO_TEST_DRIVER ?? 'tauri-driver', [], {
  env: appEnv,
  stdio: ['ignore', 'pipe', 'pipe'],
})
let driverOutput = ''
/** @type {Error | undefined} */
let driverError
for (const stream of [driver.stdout, driver.stderr])
  stream.on('data', (chunk) => {
    driverOutput = (driverOutput + chunk).slice(-20000)
  })
driver.on('error', (error) => {
  driverError = error
})
/** @type {string | undefined} */
let session
/**
 * @param {string} method
 * @param {string} path
 * @param {unknown} [body]
 * @returns {Promise<any>} WebDriver JSON values depend on the requested
 *   endpoint.
 */
const request = async (method, path, body) => {
  const response = await fetch(`${endpoint}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30000),
  })
  /** @type {{ value: any }} */
  const result = /** @type {{ value: any }} */ (await response.json())
  if (!response.ok || result.value?.error)
    throw new Error(JSON.stringify(result.value))
  return result.value
}
/**
 * @param {() => Promise<boolean>} check
 * @param {string} label
 */
const waitFor = async (check, label, timeout = 20000) => {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (driverError) throw driverError
    if (driver.exitCode !== null)
      throw new Error(`Driver exited: ${driverOutput}`)
    if (await check()) return
    await delay(100)
  }
  throw new Error(`Timed out waiting for ${label}`)
}
/**
 * @param {string} script
 * @param {unknown[]} [args]
 */
const execute = (script, args = []) =>
  request('POST', `/session/${session}/execute/sync`, { script, args })
/**
 * @param {string} command
 * @param {Record<string, unknown>} [args]
 */
const invoke = async (command, args = {}) => {
  const result = await request('POST', `/session/${session}/execute/async`, {
    script: `const done = arguments[arguments.length - 1];
      window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1])
        .then(value => done({ ok: true, value }), error => done({ ok: false, error: typeof error === 'object' ? JSON.stringify(error) : String(error) }));`,
    args: [command, args],
  })
  assert.equal(result.ok, true, `${command}: ${result.error}`)
  console.log(`Desktop IPC verified: ${command}`)
  return result.value
}
const startSession = async () => {
  const created = await request('POST', '/session', {
    capabilities: {
      alwaysMatch: {
        'tauri:options': { application: binary, args: ['editor'] },
      },
    },
  })
  session = created.sessionId
  await request('POST', `/session/${session}/timeouts`, {
    script: 20000,
    implicit: 0,
  })
  await waitFor(async () => {
    const handles = await request('GET', `/session/${session}/window/handles`)
    for (const handle of handles) {
      await request('POST', `/session/${session}/window`, { handle })
      if (
        await execute(
          "return document.documentElement.dataset.window === 'main' && Boolean(document.querySelector('.cm-editor'))"
        )
      )
        return true
    }
    return false
  }, 'main editor')
}
try {
  await readFile(binary)
  await waitFor(async () => {
    try {
      return Boolean(await request('GET', '/status'))
    } catch {
      return false
    }
  }, 'WebDriver')
  await startSession()

  const origin = await execute('return location.origin')
  assert.match(
    origin,
    /^(tauri:\/\/localhost|https?:\/\/tauri\.localhost)$/,
    'Smoke tests require embedded assets, not a dev-server binary'
  )

  // Permission checks exercise the actual Tauri authority in a system webview.
  const denied = await request('POST', `/session/${session}/execute/async`, {
    script: `const done = arguments[arguments.length - 1];
      window.__TAURI_INTERNALS__.invoke('claim_external_job', { id: 'smoke-denied' })
        .then(() => done(false), () => done(true));`,
    args: [],
  })
  assert.equal(denied, true, 'Main window must not claim quick-window jobs')

  const listed = await invoke('run_ai_file_tool', {
    context: { kind: 'askAi' },
    attachments: [],
    request: { operation: 'listDir' },
  })
  assert.equal(listed.operation, 'listDir')
  assert.deepEqual(listed.entries, [])

  const refusedFileRead = await request(
    'POST',
    `/session/${session}/execute/async`,
    {
      script: `const done = arguments[arguments.length - 1];
        window.__TAURI_INTERNALS__.invoke('run_ai_file_tool', arguments[0])
          .then(() => done(null), error => done(JSON.stringify(error)));`,
      args: [
        {
          context: { kind: 'askAi' },
          attachments: [],
          request: { operation: 'readFile', path: 'unavailable/note.txt' },
        },
      ],
    }
  )
  assert.match(refusedFileRead, /Unknown path unavailable\/note\.txt/)

  const quietCommand = {
    id: 'quiet-smoke',
    name: 'Quiet smoke',
    description: 'Returns the native smoke status.',
    phrases: [],
    isLlmArgumentParsingEnabled: false,
    isLlmPreTransformEnabled: false,
    llmPreTransformPrompt: '',
    outputAction: 'none',
    isEnabled: true,
    isOutputLogged: false,
    isVoiceEnabled: false,
    operationId: 'script',
    operationConfig: {
      command: isWindows
        ? 'Start-Sleep -Seconds 3; Write-Output quiet-smoke-output'
        : 'sleep 4; echo quiet-smoke-output',
    },
    isAvailableExternally: true,
  }
  const config = (await invoke('get_desktop_state')).settings.userConfig
  await invoke('save_user_config', {
    baseConfig: config,
    userConfig: {
      ...config,
      language: { ui: 'en-US' },
      isInDevelopment: true,
      commands: [...config.commands, quietCommand],
    },
  })

  const scriptResult = await invoke('execute_script_action', {
    request: {
      commandId: quietCommand.id,
      text: '',
      captureOutput: true,
      logOutput: false,
    },
  })
  assert.equal(scriptResult.success, true)
  assert.equal(scriptResult.stdout.trim(), 'quiet-smoke-output')

  const historyId = await invoke('add_editor_history_item', {
    entry: {
      text: 'Desktop smoke source',
      kind: 'source',
      operation: 'aiTask',
    },
  })
  assert.equal(typeof historyId, 'string')
  // The offline fixture must be unreachable from the webview, but reachable via Rust.
  await new Promise((done) =>
    server.listen(0, '127.0.0.1', () => done(undefined))
  )
  const address = /** @type {import('node:net').AddressInfo} */ (
    server.address()
  )
  const proxyUrl = `http://127.0.0.1:${address.port}/smoke`
  const cspBlocked = await request(
    'POST',
    `/session/${session}/execute/async`,
    {
      script: `const done = arguments[arguments.length - 1];
      fetch(arguments[0]).then(() => done(false), () => done(true));`,
      args: [proxyUrl],
    }
  )
  assert.equal(cspBlocked, true, 'Production CSP must block direct HTTP')
  assert.equal(proxyRequestCount, 0)
  const networkConfig = (await invoke('get_desktop_state')).settings.userConfig
  await invoke('save_user_config', {
    baseConfig: networkConfig,
    userConfig: {
      ...networkConfig,
      llm: {
        ...networkConfig.llm,
        models: [
          ...networkConfig.llm.models,
          {
            id: 'native-smoke',
            providerId: 'ollama',
            providerModelId: 'native-smoke',
            name: 'Native smoke',
            canUseTools: true,
            canUseImages: false,
          },
        ],
        providers: networkConfig.llm.providers.map(
          (/** @type {{ id: string }} */ provider) =>
            provider.id === 'ollama'
              ? { ...provider, baseUrl: proxyUrl }
              : provider
        ),
      },
    },
  })
  const proxyResult = await request(
    'POST',
    `/session/${session}/execute/async`,
    {
      script: `const done = arguments[arguments.length - 1];
      const ipc = window.__TAURI_INTERNALS__;
      let status;
      const callback = ipc.transformCallback(({ message }) => {
        if (message?.type === 'head') status = message.status;
        if (message?.type === 'end') done({ status });
        if (message?.type === 'error') done({ error: message.message });
      });
      ipc.invoke('start_fetch', { request: { method: 'GET', url: arguments[0] }, onEvent: '__CHANNEL__:' + callback })
        .catch(error => done({ error: String(error) }));`,
      args: [proxyUrl],
    }
  )
  assert.deepEqual(proxyResult, { status: 204 })
  assert.equal(proxyRequestCount, 1)

  const ctl = resolve(binary, '..', `tyco-ctl${isWindows ? '.exe' : ''}`)
  const status = await runFile(ctl, ['status'], { env: appEnv, timeout: 20000 })
  assert.equal(JSON.parse(status.stdout).running, true)
  const cliOptions = { env: appEnv, timeout: 20000 }
  const runQuietSmoke = async () => {
    await waitFor(async () => {
      const result = await runFile(
        ctl,
        ['run', quietCommand.id, '--quiet', '--wait', '--json'],
        cliOptions
      ).catch((error) => {
        if (error.code === 9) return undefined
        throw error
      })
      if (!result) return false
      const job = JSON.parse(result.stdout)
      assert.equal(job.state, 'succeeded')
      assert.equal(job.output.trim(), 'quiet-smoke-output')
      return true
    }, 'quiet command execution')
  }
  await runFile(
    ctl,
    ['open', 'editor', '--text', 'CLI smoke input with a sentense'],
    cliOptions
  )
  await waitFor(
    () =>
      execute(
        "return document.querySelector('.cm-content')?.textContent.includes('CLI smoke input')"
      ),
    'CLI editor input'
  )
  await waitFor(
    () =>
      execute(
        "return [...document.querySelectorAll('.tyco-misspelled')].some(word => word.textContent === 'sentense')"
      ),
    'bundled spelling dictionary under the desktop CSP'
  )
  if (!isWindows) {
    await runFile(
      'gdbus',
      [
        'call',
        '--session',
        '--dest',
        'org.tyco.Service',
        '--object-path',
        '/org/tyco/Object',
        '--method',
        'org.tyco.Interface.OpenWithText',
        'editor',
        'D-Bus smoke input',
      ],
      { env: appEnv, timeout: 20000 }
    )
    await waitFor(
      () =>
        execute(
          "return document.querySelector('.cm-content')?.textContent.includes('D-Bus smoke input')"
        ),
      'D-Bus editor input'
    )
  }

  const manifest = {
    id: 'DesktopSmoke',
    version: '1.0.0',
    apiVersion: 2,
    capabilities: [],
    label: 'Desktop smoke',
    defaultLocale: 'en-US',
    locales: Object.fromEntries(
      JSON.parse(
        await readFile(
          resolve(root, 'packages/plugin-sdk/src/locales.json'),
          'utf8'
        )
      ).map((/** @type {string} */ locale) => [locale, {}])
    ),
  }
  const module = `export default () => ({ ...${JSON.stringify(manifest)}, async init(ctx) {
    let blocked = false; try { globalThis.eval('1'); } catch { blocked = true; }
    if (!blocked) throw new Error('Worker eval exposed');
    ctx.registerOperations([{
      id: 'report',
      description: 'Returns the worker status',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
      run: async ({ input }) => ({ ok: true, content: 'Worker received: ' + input.text }),
    }]);
    await ctx.toastText('Desktop sandbox verified', 'success');
  } })`
  // Installation goes through the file dialog; the store of installed
  // packages is filled the way an installation leaves it instead.
  const dataDir = (await invoke('get_desktop_state')).settings.userData.path
  assert.ok(dataDir, 'The app has no data directory')
  const pluginsDir = resolve(dataDir, 'plugins')
  await mkdir(pluginsDir, { recursive: true })
  await writeFile(
    resolve(pluginsDir, `${Buffer.from(manifest.id).toString('hex')}.json`),
    JSON.stringify({
      package: { formatVersion: 1, manifest, module },
      revision: '1',
    })
  )
  const current = (await invoke('get_desktop_state')).settings.userConfig
  await invoke('save_user_config', {
    baseConfig: current,
    userConfig: {
      ...current,
      commands: [
        ...current.commands,
        {
          ...quietCommand,
          id: 'plugin-smoke',
          name: 'Plugin smoke',
          description: 'Returns the worker status.',
          isAvailableExternally: false,
          operationId: 'DesktopSmoke.report',
          operationConfig: {},
        },
      ],
      plugins: {
        ...current.plugins,
        DesktopSmoke: { isEnabled: true, settings: {} },
      },
    },
  })
  await execute(
    'document.querySelector(\'.app-topbar button[title="Settings"]\').click()'
  )
  await waitFor(
    () => execute("return Boolean(document.querySelector('.settings-panel'))"),
    'lazy settings route'
  )
  await execute(
    `[...document.querySelectorAll('.settings-panel button')]
      .find(button => button.textContent.trim() === 'General').click()`
  )
  // Change a setting through the actual UI, then restart the native process.
  await waitFor(
    () =>
      execute(
        `return Boolean(document.querySelector('.settings-panel input[type="radio"][value="eInk"]'))`
      ),
    'theme control'
  )
  await execute(
    `document.querySelector('.settings-panel input[type="radio"][value="eInk"]').click()`
  )
  await waitFor(
    async () =>
      (await invoke('get_desktop_state')).settings.userConfig.appearance
        .theme === 'eInk',
    'UI setting persisted by Rust'
  )
  const profileId = 'smoke-writer'
  const projectId = 'smoke-notes'
  const timestamps = { createdAt: Date.now(), updatedAt: Date.now() }
  await invoke('create_ai_profile', {
    profile: {
      ...timestamps,
      id: profileId,
      name: 'Smoke writer',
      modelId: 'native-smoke',
      tools: {
        sources: {},
        tools: {},
        pickedCommandIds: [quietCommand.id, 'plugin-smoke'],
      },
      memoryMode: 'auto',
      projectPermissions: {},
    },
    soul: 'Write concise notes.',
  })
  await invoke('create_ai_project', {
    project: {
      ...timestamps,
      id: projectId,
      name: 'Smoke notes',
      isExternal: false,
    },
    profileId,
  })
  await invoke('touch_ai_project', { id: projectId })
  const activeProject = (await invoke('list_ai_projects')).find(
    (/** @type {{ id: string }} */ project) => project.id === projectId
  )
  assert.ok(activeProject?.lastUsedAt >= timestamps.createdAt)
  // WebDriver may terminate the process before its shutdown callbacks run.
  await waitFor(async () => {
    const file = (await readdir(home, { recursive: true })).find((path) =>
      /(?:^|[/\\])project-activity\.json$/.test(path)
    )
    if (!file) return false
    /** @type {Record<string, Record<string, number>>} */
    const workspaces = JSON.parse(await readFile(resolve(home, file), 'utf8'))
    return Object.values(workspaces).some(
      (projects) => projects?.[projectId] === activeProject.lastUsedAt
    )
  }, 'project activity saved to disk')
  await request('DELETE', `/session/${session}`)
  session = undefined
  await startSession()
  assert.equal(
    (await invoke('get_desktop_state')).settings.userConfig.appearance.theme,
    'eInk'
  )
  await waitFor(
    () => execute("return document.documentElement.dataset.theme === 'eInk'"),
    'restored theme'
  )
  assert.equal(
    (await invoke('get_editor_history')).find(
      (/** @type {{ id: string }} */ item) => item.id === historyId
    )?.text,
    'Desktop smoke source'
  )
  await waitFor(
    () =>
      execute(
        "return document.body.textContent.includes('Desktop sandbox verified')"
      ),
    'plugin activation after restart'
  )
  const restoredProfile = await invoke('get_ai_profile', { id: profileId })
  assert.equal(restoredProfile.name, 'Smoke writer')
  assert.deepEqual(restoredProfile.projectPermissions[projectId], {
    read: 'allow',
    write: 'allow',
    delete: 'ask',
  })
  const restoredProject = (await invoke('list_ai_projects')).find(
    (/** @type {{ id: string }} */ project) => project.id === projectId
  )
  assert.equal(restoredProject?.name, 'Smoke notes')
  assert.equal(restoredProject?.lastUsedAt, activeProject.lastUsedAt)
  assert.equal(
    (await invoke('read_ai_profile_soul', { id: profileId })).content,
    'Write concise notes.'
  )
  await execute(`[...document.querySelectorAll('header button')]
    .find(button => button.textContent.trim() === 'Smoke writer').click()`)
  await waitFor(
    () =>
      execute(
        "return Boolean(document.querySelector('textarea.main-input, .main-input textarea'))"
      ),
    'profile chat input'
  )
  for (const scenario of [
    {
      prompt: 'Run the status command.',
      callId: 'native-script-call',
      result: 'quiet-smoke-output',
      answer: 'Native tool turn complete.',
    },
    {
      prompt: 'Run the plugin command.',
      callId: 'native-plugin-call',
      result: 'Worker received: worker input',
      answer: 'Native plugin turn complete.',
    },
  ]) {
    await execute(
      `
      const input = document.querySelector('textarea.main-input, .main-input textarea')
      input.value = arguments[0]
      input.dispatchEvent(new Event('input', { bubbles: true }))
    `,
      [scenario.prompt]
    )
    await execute(`[...document.querySelectorAll('button')]
      .find(button => button.getAttribute('aria-label') === 'Send message' || button.title === 'Send message').click()`)
    await waitFor(
      () =>
        execute(
          "return [...document.querySelectorAll('button')].some(button => button.textContent.trim() === 'Allow')"
        ),
      `${scenario.callId} approval`
    )
    const hasResult = () =>
      chatRequests.some(({ messages }) =>
        messages.some(
          (message) =>
            message.role === 'tool' &&
            message.tool_call_id === scenario.callId &&
            message.content?.includes(scenario.result)
        )
      )
    assert.equal(hasResult(), false)
    await execute(`[...document.querySelectorAll('button')]
      .find(button => button.textContent.trim() === 'Allow').click()`)
    await waitFor(
      async () => hasResult(),
      `${scenario.callId} result returned to the model`
    )
    await waitFor(
      () =>
        execute('return document.body.textContent.includes(arguments[0])', [
          scenario.answer,
        ]),
      `${scenario.callId} final response`
    )
  }
  await invoke('uninstall_plugin_package', { id: manifest.id })
  {
    const mainHandle = await request('GET', `/session/${session}/window`)
    const foreign = spawn(
      isWindows ? 'powershell.exe' : 'python3',
      [
        ...(isWindows
          ? [
              '-NoProfile',
              '-STA',
              '-ExecutionPolicy',
              'Bypass',
              '-File',
              resolve(root, 'scripts/windows-smoke-editor.ps1'),
            ]
          : [resolve(root, 'scripts/linux-platform/editor.py')]),
        home,
        'TycoSmokeTarget',
      ],
      { env: appEnv, stdio: ['ignore', 'ignore', 'pipe'] }
    )
    let foreignOutput = ''
    /** @type {Error | undefined} */
    let foreignError
    foreign.on('error', (error) => {
      foreignError = error
    })
    foreign.stderr.on('data', (chunk) => {
      foreignOutput = (foreignOutput + chunk).slice(-20000)
    })
    try {
      await waitFor(async () => {
        if (foreignError) throw foreignError
        if (foreign.exitCode !== null)
          throw new Error(`Foreign editor exited: ${foreignOutput}`)
        try {
          await readFile(resolve(home, 'TycoSmokeTarget.text'))
          return true
        } catch {
          return false
        }
      }, 'foreign editor')
      let target
      if (!isWindows) {
        const search = await runFile(
          'xdotool',
          ['search', '--onlyvisible', '--sync', '--name', '^TycoSmokeTarget$'],
          { env: appEnv, timeout: 10000 }
        )
        target = search.stdout.trim()
        await runFile('xdotool', ['windowactivate', '--sync', target], {
          env: appEnv,
          timeout: 10000,
        })
      }
      await waitFor(
        async () =>
          (await readFile(resolve(home, 'TycoSmokeTarget.focused'), 'utf8')) ===
          'True',
        'focused foreign editor'
      )
      const blurPath = resolve(home, 'TycoSmokeTarget.blurs')
      const blurs = isWindows ? await readFile(blurPath, 'utf8') : ''
      await runQuietSmoke()
      if (isWindows) {
        assert.equal(
          await readFile(blurPath, 'utf8'),
          blurs,
          'Quiet run must preserve focus'
        )
      } else {
        const { stdout: focusedWindow } = await runFile(
          'xdotool',
          ['getactivewindow'],
          { env: appEnv, timeout: 10000 }
        )
        assert.equal(
          focusedWindow.trim(),
          target,
          'Quiet run must preserve focus'
        )
      }
      await runFile(ctl, ['open', 'quick-input'], {
        env: appEnv,
        timeout: 20000,
      })
      await waitFor(async () => {
        for (const handle of await request(
          'GET',
          `/session/${session}/window/handles`
        )) {
          // Switching to main would blur and dismiss the quick input.
          if (handle === mainHandle) continue
          await request('POST', `/session/${session}/window`, { handle })
          if (
            await execute(
              "return document.documentElement.dataset.window === 'quick' && Boolean(document.querySelector('textarea'))"
            )
          )
            return true
        }
        return false
      }, 'quick input window')
      const input = await request('POST', `/session/${session}/element`, {
        using: 'css selector',
        value: 'textarea',
      })
      const inputId = input['element-6066-11e4-a52e-4f735466cecf']
      await request('POST', `/session/${session}/element/${inputId}/value`, {
        text: 'Native quick insertion',
      })
      // Open the actions for the original text without invoking a provider.
      await execute(
        "document.querySelector('.write-hint-actions button').click()"
      )
      const insertButton = '.shortcuts-primary button.is-primary:not(:disabled)'
      await waitFor(
        () =>
          execute(
            `return Boolean(document.querySelector(${JSON.stringify(insertButton)}))`
          ),
        'enabled insert action'
      )
      await execute(
        `document.querySelector(${JSON.stringify(insertButton)}).click()`
      )
      await waitFor(
        async () =>
          (await readFile(resolve(home, 'TycoSmokeTarget.text'), 'utf8')) ===
          'Native quick insertion',
        'text received by foreign editor'
      )
      if (!isWindows) {
        const beforeReload = await execute('return performance.timeOrigin')
        const { stdout: accepted } = await runFile(
          ctl,
          ['run', quietCommand.id, '--quiet', '--json'],
          cliOptions
        )
        const { id } = JSON.parse(accepted)
        await waitFor(async () => {
          const { stdout } = await runFile(
            ctl,
            ['jobs', 'status', id, '--json'],
            cliOptions
          )
          return JSON.parse(stdout).state === 'running'
        }, 'quiet job claimed before quick reload')
        await execute('setTimeout(() => location.reload(), 0)')
        await waitFor(async () => {
          const timeOrigin = await execute(
            'return performance.timeOrigin'
          ).catch(() => null)
          return typeof timeOrigin === 'number' && timeOrigin !== beforeReload
        }, 'quick webview reload')
        const { stdout: completed } = await runFile(
          ctl,
          ['jobs', 'wait', id, '--json'],
          cliOptions
        )
        assert.equal(JSON.parse(completed).state, 'succeeded')
      }
    } finally {
      foreign.kill('SIGTERM')
      await Promise.race([
        new Promise((done) => foreign.once('exit', done)),
        delay(3000),
      ])
      if (foreign.exitCode === null && !foreignError) foreign.kill('SIGKILL')
      await writeFile(resolve(home, 'foreign-editor.log'), foreignOutput)
    }
  }
  console.log(
    'Desktop smoke passed: embedded startup, IPC permissions, config updates, history persistence, production CSP, Rust HTTP proxy, model calls to scripts and plugin workers, CLI, quiet runs, D-Bus (Linux), plugin sandbox, lazy routes, native restart persistence and native focus and quick insertion, and quick reload isolation (Linux)'
  )
} catch (error) {
  let failureLog = `${String(error)}\n${driverOutput}\n`
  for (const file of await readdir(home, { recursive: true })) {
    if (file.endsWith('.log')) {
      const log = (await readFile(resolve(home, file), 'utf8')).slice(-20000)
      failureLog += `\n${file}\n${log}`
      console.error(log)
    }
  }
  if (session) {
    try {
      console.error(await execute('return document.body.textContent'))
      const screenshot = await request('GET', `/session/${session}/screenshot`)
      await writeFile(
        resolve(root, 'desktop-smoke-failure.png'),
        Buffer.from(screenshot, 'base64')
      )
    } catch {
      /* Preserve the original failure if the webview has exited. */
    }
  }
  await writeFile(resolve(root, 'desktop-smoke-failure.log'), failureLog)
  console.error(driverOutput)
  throw error
} finally {
  if (session) {
    try {
      await request('DELETE', `/session/${session}`)
    } catch {
      /* The driver may have already exited. */
    }
  }
  await new Promise((done) => server.close(() => done(undefined)))
  const stopped = new Promise((done) => driver.once('exit', done))
  driver.kill('SIGTERM')
  if (driver.exitCode === null && !driverError) {
    await Promise.race([stopped, delay(3000)])
    if (driver.exitCode === null) driver.kill('SIGKILL')
  }
  ydotoold?.kill('SIGKILL')
  await rm(home, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  })
}

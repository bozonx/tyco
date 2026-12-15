import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const isPrebuilt = process.argv[2] === '--prebuilt'
const requested = process.argv.slice(isPrebuilt ? 3 : 2)
const sessions = requested.length ? [...new Set(requested)] : ['x11']
if (
  sessions.some(
    (session) => !['x11', 'kwin', 'sway', 'pipewire'].includes(session)
  )
) {
  throw new Error(
    'Expected sessions selected from x11, kwin, sway, or pipewire'
  )
}
const image = 'tyco-platform-tests'

/** @param {string[]} args */
function run(args) {
  const result = spawnSync('docker', args, { stdio: 'inherit' })
  if (result.error) throw result.error
  return result.status ?? 1
}

const build = isPrebuilt
  ? 0
  : run(['build', '-f', 'scripts/linux-platform/Dockerfile', '-t', image, '.'])
if (build !== 0) process.exit(build)

const failed = []
for (const session of sessions) {
  const logDirectory = fileURLToPath(
    new URL(`../platform-logs/${session}/`, import.meta.url)
  )
  mkdirSync(logDirectory, { recursive: true })
  const status = run([
    'run',
    '--rm',
    '--init',
    '--network=none',
    '--mount',
    `type=bind,source=${logDirectory},target=/tmp/tyco-platform-logs`,
    ...(session === 'sway'
      ? ['--privileged', '--device=/dev/uinput', '-v', '/dev/input:/dev/input']
      : []),
    image,
    session,
  ])
  if (status !== 0) failed.push(session)
}

if (failed.length) {
  console.error(`Failed Linux platform sessions: ${failed.join(', ')}`)
  process.exitCode = 1
}

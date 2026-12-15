import { expect, test } from '@playwright/test'

import { startRuntimeFixture } from './support/plugin-runtime-server.mjs'

test('bundled plugins run in isolated workers and a hung worker can be replaced', async ({
  page,
}) => {
  const fixture = await startRuntimeFixture()
  try {
    await page.goto(fixture.origin)
    await page.waitForFunction(() => 'runtimeReport' in globalThis)
    const report = await page.evaluate(
      () =>
        (
          globalThis as unknown as {
            runtimeReport: Promise<{
              ok: boolean
              error?: string
              verified: string[]
            }>
          }
        ).runtimeReport
    )
    expect(report.ok, report.error).toBe(true)
    expect(report.verified).toContain('RuntimeProbe')
    expect(report.verified).toContain('termination and restart')
  } finally {
    await page.close()
    await fixture.close()
  }
})

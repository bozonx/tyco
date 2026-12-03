import { readFileSync, readdirSync } from 'node:fs'

import type { Plugin } from 'vite'

/** Keep the dictionary and engine license notices with the offline assets. */
export function spellingLicensesPlugin(): Plugin {
  return {
    name: 'spelling-licenses',
    apply: 'build',
    generateBundle() {
      for (const language of ['en', 'es', 'ru']) {
        const name = `dictionary-${language}`
        const license = new URL('./license', import.meta.resolve(name))
        this.emitFile({
          type: 'asset',
          fileName: `licenses/${name}.txt`,
          source: readFileSync(license),
        })
      }

      const engine = new URL(
        '../node_modules/@universal-office/spellcheck/',
        import.meta.url
      )
      for (const name of readdirSync(new URL('licenses/', engine))) {
        this.emitFile({
          type: 'asset',
          fileName: `licenses/hunspell/${name}`,
          source: readFileSync(new URL(`licenses/${name}`, engine)),
        })
      }
      this.emitFile({
        type: 'asset',
        fileName: 'licenses/hunspell/index.js.LEGAL.txt',
        source: readFileSync(new URL('index.js.LEGAL.txt', engine)),
      })
    },
  }
}

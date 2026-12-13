import type { PluginDefinition } from '@tyco/plugin-sdk'
import { locales } from './locales.js'
import {
  capitalizeFirst,
  sentenceCase,
  titleCase,
  invertCase,
  perLine,
  identifierToText,
  toCamelCase,
  toPascalCase,
  toSnakeCase,
  toConstantCase,
  toKebabCase,
} from './text-case.js'
import type { InputConfigItem } from '@tyco/plugin-sdk'
import type { PluginContext } from '@tyco/plugin-sdk'

const transforms: Record<string, (text: string) => string> = {
  capitalizeFirst,
  sentenceCase,
  titleCase,
  invertCase,
  identifierToText: perLine(identifierToText),
  camelCase: perLine(toCamelCase),
  pascalCase: perLine(toPascalCase),
  snakeCase: perLine(toSnakeCase),
  constantCase: perLine(toConstantCase),
  kebabCase: perLine(toKebabCase),
}

export default function pluginIndex(): PluginDefinition {
  return {
    id: 'TextCase',
    version: '0.1.0',
    apiVersion: 2,
    capabilities: ['editor'],
    defaultLocale: 'en-US',
    locales,
    labelKey: 'local.label',
    descriptionKey: 'local.description',
    defaultConfig: {
      fields: Object.keys(transforms).map((name): InputConfigItem => ({
        type: 'checkbox',
        name,
        labelKey: `local.${name}`,
        defaultValue: true,
      })),
    },
    init(ctx: PluginContext) {
      const config = ctx.getMyConfig<Record<string, boolean>>() ?? {}
      ctx.registerCaseItems(
        Object.entries(transforms)
          .filter(([id]) => config[id] !== false)
          .map(([id, action]) => ({
            id: `case-${id}`,
            labelKey: `local.${id}`,
            action,
          }))
      )
    },
  }
}

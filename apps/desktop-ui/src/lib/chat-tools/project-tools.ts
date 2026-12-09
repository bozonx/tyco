import type { AiProject, ToolCallContext } from '@tyco/shared'
import type { ChatToolProvider } from './chat-tool-registry'
import { splitRef } from '../ai-profiles/profile-ref'
import { PROJECT_ROOT_PREFIX } from './file-location'
import { PROJECTS_SOURCE, WRITE_TOOL } from './tool-catalog'

export const CREATE_PROJECT_TOOL = {
  source: PROJECTS_SOURCE,
  name: 'create_project',
  labelKey: 'settings.createProject',
  annotations: WRITE_TOOL,
}

export function createProjectToolProvider(
  create: (context: ToolCallContext, name: string) => Promise<AiProject>
): ChatToolProvider {
  return {
    id: 'projects',
    tools({ scope, callContext }) {
      if (scope.kind !== 'profile' || callContext.kind !== 'profile') return []
      return [
        {
          ...CREATE_PROJECT_TOOL,
          icon: 'mdi:folder-plus-outline',
          description:
            'Create a new internal project connected to the current profile with permission to read and write files. Use only when the user explicitly asks to create a project. To continue the requested work, use the returned path as the prefix for the file tools. External folders can only be connected by the user in settings.',
          inputSchema: {
            type: 'object',
            properties: { name: { type: 'string', minLength: 1 } },
            required: ['name'],
            additionalProperties: false,
          },
          approvalScope: (input) => projectName(input),
          async execute(input, { signal }) {
            signal.throwIfAborted()
            const name = projectName(input)
            if (!name) throw new Error('Project name cannot be empty')
            const project = await create(callContext, name)
            return JSON.stringify({
              id: project.id,
              name: project.name,
              path: `${PROJECT_ROOT_PREFIX}${splitRef(project.id).id}/`,
            })
          },
        },
      ]
    },
  }
}

function projectName(input: unknown): string {
  if (!input || typeof input !== 'object' || !('name' in input)) return ''
  return typeof input.name === 'string' ? input.name.trim() : ''
}

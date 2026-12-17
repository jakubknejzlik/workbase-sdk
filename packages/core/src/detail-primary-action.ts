/** Explicit primary eligibility uses declared metadata and exactly one scalar row reference. */
export function primaryRowCommand(command: { permission: { entity: string; operation: string }; additionalPermissions?: readonly { operation: string }[]; ui?: { placement?: { entity: string }; replacesCrud?: string }; inputSchema: Record<string, any> }, entity: string) {
  if (command.permission.entity !== entity && command.ui?.placement?.entity !== entity
    || command.permission.operation === 'delete' || command.additionalPermissions?.some(grant => grant.operation === 'delete')
    || command.ui?.replacesCrud === 'delete') return undefined
  const fields = Object.entries(command.inputSchema.properties ?? {}).filter(([, field]: [string, any]) => field.type === 'string' && field.referenceEntity === entity)
  return fields.length === 1 ? fields[0][0] : undefined
}

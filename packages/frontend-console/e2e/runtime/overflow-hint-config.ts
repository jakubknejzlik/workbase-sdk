import { neutralConfig } from './config'

// Real SDK configuration, not CSS overrides: one vs eight ordinary data columns.
// Settings pages retain their product-defined columns in both configurations.
export function overflowHintConfig(variant: 'narrow' | 'wide') {
  const config = neutralConfig()
  const extra = Array.from({ length: 7 }, (_, index) => `sample${index + 1}`)
  for (const field of extra) config.entities.specimens.fields[field] = { type: 'string', required: false }
  const columns = variant === 'wide' ? ['name', ...extra] : ['name']
  config.policies!.specimens.owner = 'all'
  config.ui!.entities!.specimens.list = { columns: columns.map(field => ({ field })) }
  // neutralConfig's dashboard plugin is a module singleton; do not share its pages.
  const index = config.plugins!.findIndex(plugin => plugin.name === 'neutral-dashboard')
  const original = config.plugins![index]
  const dashboard = { ...original, contributes: { ...original.contributes, console: { ...original.contributes!.console } } }
  dashboard.contributes!.console!.pages = [{ id: 'neutral.summary', path: '/summary', label: 'Summary', widgets: [
    { id: 'recent', label: 'dashboard_recent_specimens', kind: 'table', query: { entity: 'specimens', select: ['id', ...columns], limit: 5 }, columns },
  ] }]
  return { ...config, plugins: config.plugins!.map((plugin, current) => current === index ? dashboard : plugin) }
}

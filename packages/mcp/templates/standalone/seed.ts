import type { InstanceSeed } from '@workbasehq/core/local'

// Synthetic sample data for local and preview environments. Keep real data out
// of this file. IDs are stable: seeding again adds nothing and changes nothing.
export default {
  organization: { id: 'sample_organization', name: 'Sample organization' },
  records: [
    { entity: 'worker', id: 'sample_worker_1', values: { name: 'Sample worker one' } },
    { entity: 'worker', id: 'sample_worker_2', values: { name: 'Sample worker two' } },
    { entity: 'worker', id: 'sample_worker_3', values: { name: 'Sample worker three' } },
  ],
} satisfies InstanceSeed

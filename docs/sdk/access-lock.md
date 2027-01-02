# Access audit locks

`access.lock.json` serializes `kernel.config.effectiveAccess` after SDK, plugin and
application command/workflow composition. `access.lock.md` presents the same grants,
expanded predicates, field masks, system/account privileges, command guards and
workflow operation occurrences. Executable hooks, command plans and workflow
bodies are marked opaque; serialization never executes them. Unresolved command
names retain their null permission and opaque marker.

## Scope

The lock records the compiled grant policy (`effectiveAccess`) and the inputs listed
under `enforcementInputs`. It is a review aid, not a complete model of authorization.
A passing `check:access` means these artifacts are unchanged; it does **not** mean
effective access is unchanged.

**Not covered** (changes here can alter access outcomes without lock drift):

- Workflows absent from the audited composition: the environment-free CLI cannot
  include separately supplied runtime workflows or environment-dependent factories.
- Executable bodies: hooks, command plans, workflow run/recover/compensation bodies,
  input validators, named predicates and whatever config they read.
- Runtime data: credentials, memberships, actor attributes, rows.
- Unexercised enforcement branches: the recorder checks the scenarios described
  below, rather than proving coverage of every possible SDK execution path.

The exercised read-set and the display/workflow coverage follow-up are described
in [workbase-sdk#20](https://github.com/jakubknejzlik/workbase-sdk/issues/20). A
single normalized enforcement value remains a possible future design, rather
than a completeness guarantee of this lock.

For this repository's synthetic config-era fixture:

```sh
bun run access:lock
bun run check:access
```

`check:ci-invariants` runs the same nonwriting check in SDK CI. Both artifacts are
required, including their exact formatting and repo-relative source locations.
A policy change fails with role / entity / operation diagnostics. Source-line
changes also require regeneration. Commit both generated artifacts together.
There are no timestamps or absolute source paths; JSON uses sorted keys and a
compact line, while Markdown groups the four operations by role and entity.

Consumers can wire `runAccessCli` from `@workbasehq/core/access/lock/cli` with
`--config config.ts --root . --directory .`. Add `--write` for the writing script.
Config modules are trusted executable application code. The CLI composes their
registered plugin and SDK commands and static plugin workflows through
`KernelRegistry` before serialization.
Legacy `defineInstance` configs skip with a message and exit 0, even with `--write`.
The CLI also warns, without changing the exit code, about write rules that can never
match because a [related entity does not allow the same operation](../../packages/core/src/schema/README.md#relations-are-checked-with-the-same-operation).

For a runtime with separately supplied command/workflow registries or environment
workflow factories, call `syncAccessLock`
from `@workbasehq/core/access/lock` with that composed kernel, `root` and `sources`.
The kernel must use the same runtime options and environment as the audited runtime;
the CLI does not infer these inputs or invoke absent environment factories.
Use `loadConfig(...).sources` for literal configs or `configSources(configPath)`
from `@workbasehq/core/schema/load` for executable configs. The latter only indexes
source metadata. A source map may additionally identify `guards.<command>`,
`hooks.<plugin>.<hook>`, `workflows.<name>` or
`workflows.<name>.steps.<id>.forward` / `.compensation`. Workflow locations fall
back to their enclosing static plugin workflow or factory registration; supplied
runtime registries and plugin overrides fall back to the config registration.
Provide explicit workflow mappings to attribute external runtime registrations
more precisely. All locations must be within `root`. Imported executable bodies
remain opaque.

The audit is a review artifact. Drift detection provides no signature or tamper
protection. Authorization continues to consume the existing normalized policy.

Both locks also include `enforcementInputs`, taken from the actual composed kernel
(including runtime plugin overrides and trust). This explicit section is needed
because account projection, SQL issuer guards and plugin ports consume config and
runtime state outside the grant compiler. Moving those consumers into that
compiler would change their execution contracts; this audit does not change them
or derive grants again. Relation bindings retain the exact `entity`, `field` and
`many` values used to resolve predicate `field`/`parentField`. Drift diagnostics name
the changed input path and values, with source attribution for display selectors,
labels and related-column bindings. Opaque hook bodies remain opaque, including
their arbitrary application-specific config reads.

`enforcementInputs.workflows` comes from the actual composed workflow registry,
including static plugins, environment factories and supplied runtime workflows
present in that kernel. It records workflow name/version/registration, ordered
step IDs and each forward/compensation occurrence's operation name, primary and
additional permissions and opaque-body marker. The marker covers the operation's
prepare/plan/validation and the step's run/recover bodies; their code is not hashed.
Additional permissions are sorted; step execution order is preserved. Diagnostics
name the workflow, step, role and changed permission with registration source;
removal retains the previous source. Workflow occurrences are separate from
`effectiveAccess.guards`: sharing an operation name never registers or overrides a
command guard. Scheduling/control metadata beyond these listed fields is outside
this projection. The test-only recorder checks the exercised operation-authorization
paths against the serialized occurrences, separately from command guards.

Normalized entity `displayField` selectors and supported structured labels (via
`label.serialize()`) are included, along with `ui.entities.*.list.relatedColumns`,
which the runtime uses to resolve label paths. Existing computed expression wires,
ref targets and relation bindings retain the inputs for transitive dependencies.
Runtime expression/label resolvers continue to decide readability and SQL masking;
the audit does not derive dependencies or grants independently. This covers the
supported normalized/runtime label form; `defineEntity` still rejects inline labels.
Only related-column bindings are projected from UI config, not presentation settings.

## Independent enforcement read-set check

`packages/core/test/infra/access-read-set.test.ts` instruments fresh composed
configs, plugins and command/workflow/provider registries. It exercises actor and
account projection, row/write policies, deny/intersection and field masks, command
and workflow forward/compensation guards, capabilities, computed dependencies,
structured/transitive labels, related columns, query validation and SQL compilation.
The same scenarios run with plugin workflows, supplied runtime registries and an
environment workflow factory. Workflow scheduling/control paths and arbitrary
executable bodies are outside these scenarios.

The recorder captures property reads (including absent properties), enumeration
and membership. Map adapters retain native receivers and instrument iterator
values, including empty-registry enumeration. Replacement config identities are
bound to the original kernel; each scenario starts with fresh configs/expressions
so caches cannot conceal the initial reads. Structured label library objects are
recorded as their complete serialized wire at the config boundary, preserving their
method receivers and caches. The fixture uses custom plugin descriptors; builtin
plugin provenance, which uses WeakSet identity, is not reclassified by instrumentation.

A separate test adapter maps observed paths to **parsed lock values**, including
workflow occurrence IDs/roles and command guard names. It does not import
`enforcementInputs` or record serialization reads. Leaf values and dictionary
membership must match; a covered parent cannot excuse an unrepresented leaf.
Negative tests add a temporary input read by an actual plugin guard, query an
unrepresented absent property and remove serialized leaves. They must fail with
the scenario, read kind and config/registry path. Production enforcement needs no
instrumentation hook.

The explicit exception manifest lives beside the tests and is limited to:

- `config.revision`: capability response metadata, without authorization effects.
- `config.commands` and its array indices/length: the capability advertisement
  filter. Actual execution permissions are checked against the separately
  serialized guard registry; supplied runtime commands can be guarded without
  being advertised. The lock does not distinguish that publication subset.
- `commands.<name>.plan` and each workflow operation occurrence's `.plan`: the
  operation-name resolver inspects executable plan presence; bodies remain opaque.
- Absent `toJSON` protocol lookups beneath effective/compatibility row predicates:
  these come from `JSON.stringify`, without a custom serializer.

There is no exception for arbitrary unlisted enforcement inputs. New exercised
reads require a matching serialized projection/mapping or a precise, justified
exception. This establishes coverage for the exercised read-set, not completeness
by construction or coverage of absent runtime compositions.

Covered inputs (not exhaustive; see Scope above). Read sites as of this change, under `packages/core/src`:

| Reads (file:line) | Representation in the lock |
| --- | --- |
| `access-evaluator.ts:11,20,46`: roles, entity decisions/operations/masks, system decisions/targets | `effectiveAccess.roles/entities/system` |
| `kernel/registry.ts:213,215,221`: command permissions/additional permissions, guard lookup | `effectiveAccess.guards` (registered command bodies stay opaque) |
| `capabilities.ts:20`; `workflow-runtime.ts`: composed workflow membership, ordered steps, forward/compensation operation permissions checked by `atomicPermission` | `enforcementInputs.workflows.*.stepOrder/steps` and per-occurrence registration sources (workflow bodies stay opaque) |
| `kernel/registry.ts:105,180,207,236`: trust, permissions provider presence/activation | `enforcementInputs.authorization.trust/permissionsActive/providers` with resolved provider names/versions |
| `kernel/registry.ts:183,196,224`: plugin hooks, builtin provenance, authorization, policyInConfig | `enforcementInputs.plugins` plus `effectiveAccess.opaqueHooks` |
| `kernel/registry.ts:112,125`: identity/organization/member port selection | `enforcementInputs.authorization.providers` |
| `policies.ts:18,21,81,123,235,239`: account entity, assignments, managedBy | `enforcementInputs.account` |
| `policies.ts:39,154`; `query/schema.ts:51`: relation entity/field/many (including nested dependencies) | `enforcementInputs.entities.*.relations` |
| `policies.ts:18,42,84,254`; `query/schema.ts:19,21,56`: entity/field existence, type, computed, readOnly, userLink; compiler masks also read sensitive | `enforcementInputs.entities.*.fields` (also records ref targets and enum values) |
| `query/expressions.ts:96,311,342`; `query/labels.ts:51,75,90`: display selectors, structured label operands and transitive computed/ref dependencies | `enforcementInputs.entities.*.displayField/label/fields/relations`; label ASTs serialize to their wire values |
| `query/labels.ts:9`: configured related-column paths | `enforcementInputs.ui.entities.*.list.relatedColumns` |
| `policies.ts:48,124`; `execution/policy-receipts.ts:13`: effective rules and compatibility policies/account; plugin tableFilter/policyInConfig/builtin | `effectiveAccess.entities`; `enforcementInputs.policies/account/plugins` |
| `organization-permissions.ts:8,16,35,54`; `organization-rules.ts:9,27`: roles, organizationOwnerRole, organizationPermissions | `enforcementInputs.roles/organizationOwnerRole/organizationPermissions`; grants remain in `effectiveAccess` |
| `execution/policies.ts:75,114,115`; `execution/policy-receipts.ts:22,45`: schema membership, userLink protection, account entity, compiled-policy presence | `enforcementInputs.entities/account`; `effectiveAccess` |
| `user-link-fields.ts:5`; `user-links.ts:30,63,102`: entity/field userLink registry and generated command names | `enforcementInputs.entities.*.fields`; `effectiveAccess.guards` |

Compatibility `permissions` is recorded too. Scope credentials, live memberships,
actor attributes, database rows and request command inputs are runtime data, not
declarative lock inputs. Source locations remain in `sources`; no host paths or
timestamps are added.

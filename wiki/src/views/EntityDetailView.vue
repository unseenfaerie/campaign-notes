<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRouter } from 'vue-router'
import AddRelatedEntityForm from '../components/AddRelatedEntityForm.vue'
import CollapseSection from '../components/CollapseSection.vue'
import ConfirmModal from '../components/ConfirmModal.vue'
import DirectionSelect from '../components/DirectionSelect.vue'
import EditButton from '../components/EditButton.vue'
import FieldList from '../components/FieldList.vue'
import LastEditedStamp from '../components/LastEditedStamp.vue'
import ProposalBanner from '../components/ProposalBanner.vue'
import ProposalViewToggle from '../components/ProposalViewToggle.vue'
import RelationTimeline from '../components/RelationTimeline.vue'
import { ApiError } from '../services/apiClient'
import {
  getEntityFull,
  listEntities,
  updateEntity,
  updateEntityArticles,
  updateRelation,
  deleteEntity,
  deleteRelation,
  proposeEntityEdit,
  amendEntityProposal,
  proposeRelationEdit,
  acceptProposal,
  rejectProposal,
  revokeProposal,
  getAliases,
  createAlias,
  deleteAlias,
  type Alias,
  type DomainEntity,
  type EntityArticle,
  type PendingProposal,
} from '../services/domainService'
import { refreshMentionTargets } from '../services/mentionService'
import {
  getEntitySchema,
  getDateSystem,
  getRelationSchemas,
  type EntityFieldSchema,
  type EntitySchema,
  type RelationFormSchema,
} from '../services/metaService'
import LoreDateInput from '../components/LoreDateInput.vue'
import RealDateInput from '../components/RealDateInput.vue'
import SearchableSelect from '../components/SearchableSelect.vue'
import LinkifiedText from '../components/LinkifiedText.vue'
import { useAuthStore } from '../stores/auth'
import { useProposalStore } from '../stores/proposals'
import { directionOptions, splitRelatedSections } from '../utils/relationDirection'
import { formatLoreDate, isCanonicalLoreDate, type DateSystem } from '../utils/loreDate'

type FullState = {
  entity: DomainEntity
  related: Record<string, DomainEntity[]>
}

const props = defineProps<{
  entityRoute: string
  id: string
}>()

const auth = useAuthStore()
const proposals = useProposalStore()
const router = useRouter()

const loading = ref(true)
const errorMessage = ref('')
const fullData = ref<FullState | null>(null)
const relatedSections = ref<ReturnType<typeof splitRelatedSections>>({ outgoing: [], incoming: [] })
const dateSystem = ref<DateSystem | null>(null)

const editingEntitySection = ref<'core' | 'exposition' | 'field' | 'article' | null>(null)
const isEditing = computed(() => editingEntitySection.value !== null)
const editingFieldName = ref<string | null>(null)
const editingArticleId = ref<string | null>(null)
const articleMarkedForRemoval = ref(false)
const editFields = ref<EntityFieldSchema[]>([])
const editValues = ref<Record<string, any>>({})
const originalEditValues = ref<Record<string, any>>({})
const saving = ref(false)
const saveError = ref('')
const draftArticles = ref<EntityArticle[]>([])
const originalArticles = ref<EntityArticle[]>([])

const aliases = ref<Alias[]>([])
const draftAliases = ref<Array<{ id: number | null; alias: string }>>([])
const newAliasValue = ref('')
const aliasInputError = ref('')

const relationSchemas = ref<RelationFormSchema[]>([])
const entitySchema = ref<EntitySchema | null>(null)
const refOptionsByRoute = ref<Record<string, DomainEntity[]>>({})
const openAddFormRoute = ref<string | null>(null)
const showingNewRelatedPicker = ref(false)

const editingRelationKey = ref<string | null>(null)
const relationEditValues = ref<Record<string, any>>({})
const relationEditSaving = ref(false)
const relationEditError = ref('')

const editingHistoryKey = ref<string | null>(null)
const historyEditValues = ref<Record<string, any>>({})
const historyEditOriginalSelector = ref<{ key: string; value: string; anchorMemberIndex?: number } | null>(null)
const historyEditSaving = ref(false)
const historyEditError = ref('')
const directionSavingKey = ref<string | null>(null)
const directionError = ref('')
const directionDisabled = computed(() =>
  directionSavingKey.value !== null || isEditing.value || editingRelationKey.value !== null ||
  editingHistoryKey.value !== null || openAddFormRoute.value !== null ||
  showingNewRelatedPicker.value || deleteModalOpen.value ||
  proposalActionBusy.value
)

// Proposal (player edit-request) state. Keyed per record so the same view can track
// proposal UI independently for the core entity and each relation/history record.
const viewModeByKey = ref<Record<string, 'proposed' | 'accepted'>>({})
const proposalActionBusy = ref(false)
const proposalActionError = ref('')

const deleteModalOpen = ref(false)
const deleteModalMessage = ref('')
const deleteModalBusy = ref(false)
const deleteModalError = ref('')
const pendingDeleteAction = ref<(() => Promise<void>) | null>(null)

const entityTitle = computed(() => entitySchema.value?.label ?? props.entityRoute)
const entityPageTitle = computed(() => {
  const entity = fullData.value ? effectiveEntity.value : null
  if (!entity) {
    return loading.value ? 'Loading...' : entityTitle.value
  }

  if (typeof entity.name === 'string' && entity.name.trim()) {
    return entity.name
  }

  if (typeof entity.alias === 'string' && entity.alias.trim()) {
    return entity.alias
  }

  return entityTitle.value
})

const entityPendingProposal = computed(() => (fullData.value ? pendingProposalOf(fullData.value.entity) : null))
const isEntityLocked = computed(() => Boolean(fullData.value?.entity.locked))
const effectiveEntity = computed(() =>
  fullData.value ? withProposalView(fullData.value.entity, entityPendingProposal.value, 'entity') : {}
)
function articlesWithAcceptedStamps(value: unknown): EntityArticle[] {
  if (!Array.isArray(value)) return []
  const accepted = fullData.value?.entity.articles
  const acceptedById = new Map<string, EntityArticle>(
    Array.isArray(accepted) ? accepted.map((article: EntityArticle) => [article.id, article]) : []
  )
  return value.map((article: EntityArticle) => {
    const original = acceptedById.get(article.id)
    return { ...article, last_edited_by: original?.last_edited_by, last_edited_at: original?.last_edited_at }
  })
}
const entityArticles = computed<EntityArticle[]>(() => {
  const proposed = entityPendingProposal.value?.proposedChanges.articles
  const accepted = fullData.value?.entity.articles
  if (auth.isAdmin.value && getViewMode('entity') === 'proposed' &&
      Array.isArray(proposed) && Array.isArray(accepted)) {
    let index = 0
    const merged: EntityArticle[] = []
    for (const article of accepted as EntityArticle[]) {
      if (article.is_private) merged.push(article)
      else if (index < proposed.length) merged.push(proposed[index++])
    }
    return articlesWithAcceptedStamps(merged.concat(proposed.slice(index)))
  }
  return articlesWithAcceptedStamps(effectiveEntity.value.articles)
})
const displayedArticles = computed(() =>
  editingEntitySection.value === 'article' ? draftArticles.value : entityArticles.value
)

const entityDisplayData = computed(() => withoutIdField(effectiveEntity.value))

const entityExpositoryFields = computed(() =>
  expositoryFieldEntries(effectiveEntity.value, entitySchema.value?.fields)
)

const entityShortDescription = computed(() => {
  const value = effectiveEntity.value.short_description
  return typeof value === 'string' && value.trim() ? value : ''
})

const entityExpositionFields = entityExpositoryFields

const visibleEntityExpositionFields = computed(() =>
  entityExpositionFields.value.filter((field) =>
    editingEntitySection.value !== 'exposition' || !editFields.value.some((entry) => entry.name === field.name)
  )
)

const entityFactsData = computed(() =>
  Object.fromEntries(
    Object.entries(entityDisplayData.value).filter(
      ([key]) =>
        !entitySchema.value?.fields.some((field) => field.name === key && field.hidden) &&
        key !== 'articles' &&
        key !== 'name' &&
        key !== 'short_description' &&
        !entitySchema.value?.fields.some((field) => field.name === key && field.expository)
    )
  )
)

const hasEntityFacts = computed(() => Object.keys(entityFactsData.value).length > 0)
const characterClasses = computed(() => {
  if (props.entityRoute !== 'characters') return []
  return (fullData.value?.related.classes ?? [])
    .filter((record) => !record.locked && Object.keys(relationPayload(record)).length > 0)
    .sort((a, b) => relatedRecordLabel(a).localeCompare(relatedRecordLabel(b)))
})
const orderedRelationGroups = computed(() => {
  const roles = props.entityRoute === 'places'
    ? [{ label: 'Parent', anchor: 0 }, { label: 'Children', anchor: 1 }]
    : props.entityRoute === 'events'
      ? [{ label: 'Previous Events', anchor: 1 }, { label: 'Next Events', anchor: 0 }]
      : []
  const records = fullData.value?.related[props.entityRoute] ?? []
  return roles.map(({ label, anchor }) => ({
    label,
    records: records.filter((record) => relationPayload(record).relationAnchorIndex === anchor),
  }))
})

const entityFactsFields = computed(() =>
  (entitySchema.value?.fields || []).filter(
    (field) =>
      !field.hidden &&
      field.name !== 'name' &&
      field.name !== 'short_description' &&
      !field.expository
  )
)

const relatedSectionGroups = computed(() => [
  { key: 'outgoing', sections: relatedSections.value.outgoing },
  ...(auth.isAdmin.value
    ? [{ key: 'incoming', sections: relatedSections.value.incoming }]
    : []),
])

const hasArticles = computed(() =>
  entityArticles.value.length > 0 ||
  visibleEntityExpositionFields.value.length > 0 ||
  relatedSectionGroups.value.some((group) => group.sections.length > 0)
)

const missingRelationSections = computed(() => {
  const outgoingRoutes = new Set(relatedSections.value.outgoing.map(([route]) => route))
  return relationSchemas.value.filter((schema) => !outgoingRoutes.has(schema.relatedRoute))
})

function titleCaseLabel(label: string): string {
  if (!label) {
    return ''
  }

  return label.charAt(0).toUpperCase() + label.slice(1)
}

function relationPayload(record: DomainEntity): DomainEntity {
  const candidate = record.relationship
  if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
    return candidate as DomainEntity
  }

  return {}
}

function historyPayload(record: DomainEntity): DomainEntity[] {
  const candidate = record.history
  if (!Array.isArray(candidate)) {
    return []
  }

  return candidate.filter((entry): entry is DomainEntity => Boolean(entry && typeof entry === 'object'))
}

// Fields returned by the API that aren't manifest-declared display fields (audit stamp columns
// live on every table, pendingProposal is attached per-request) and so need explicit stripping
// here rather than relying on the schema-driven hidden/expository filters used elsewhere.
const NON_DISPLAY_FIELDS = ['id', 'pendingProposal', 'last_edited_by', 'last_edited_at', 'relationAnchorIndex', 'visibility_direction', 'timeline']

function withoutIdField(record: DomainEntity): DomainEntity {
  return Object.fromEntries(Object.entries(record).filter(([key]) => !NON_DISPLAY_FIELDS.includes(key)))
}

function domainEntitySignature(record: DomainEntity): string {
  return JSON.stringify(
    Object.entries(record).sort(([left], [right]) => left.localeCompare(right))
  )
}

function relationDisplayPayload(record: DomainEntity): DomainEntity {
  return withoutIdField(relationPayload(record))
}

// Like relationDisplayPayload, but reflects the proposed/accepted toggle for a given relation row
// and keeps last_edited_by/at + pendingProposal intact (factsData strips those from the rendered fields).
function relationDisplayPayloadForView(viewKey: string, record: DomainEntity): DomainEntity {
  const payload = relationPayload(record)
  return withProposalView(payload, pendingProposalOf(payload), viewKey)
}

function historyDisplayPayload(record: DomainEntity): DomainEntity[] {
  return historyPayload(record)
}

function historyEntryForView(viewKey: string, historyEntry: DomainEntity): DomainEntity {
  return withProposalView(historyEntry, pendingProposalOf(historyEntry), viewKey)
}

function showRelationMetadata(record: DomainEntity): boolean {
  const relation = relationDisplayPayload(record)
  if (Object.keys(relation).length === 0) {
    return false
  }

  const relationSignature = domainEntitySignature(relation)
  return !historyDisplayPayload(record).some((entry) => domainEntitySignature(withoutIdField(entry)) === relationSignature)
}

function relatedRecordLabel(record: DomainEntity): string {
  if (typeof record.name === 'string' && record.name.trim()) {
    return record.name
  }

  if (typeof record.alias === 'string' && record.alias.trim()) {
    return record.alias
  }

  return 'Related entry'
}

function relatedRecordId(record: DomainEntity): string {
  if (record.id === undefined || record.id === null || record.id === '') {
    return ''
  }

  return String(record.id)
}

async function loadDetail(options: { silent?: boolean } = {}) {
  // Silent refreshes keep the article mounted so open/closed relation sections aren't reset.
  if (!options.silent) {
    loading.value = true
  }
  errorMessage.value = ''
  directionError.value = ''
  cancelEdit()
  openAddFormRoute.value = null
  showingNewRelatedPicker.value = false
  editingRelationKey.value = null
  editingHistoryKey.value = null
  draftAliases.value = []
  newAliasValue.value = ''
  aliasInputError.value = ''

  try {
    const [full, schema, relations, fetchedAliases, fetchedDateSystem] = await Promise.all([
      getEntityFull(props.entityRoute, props.id),
      getEntitySchema(props.entityRoute),
      getRelationSchemas(props.entityRoute),
      getAliases(props.entityRoute, props.id),
      getDateSystem(),
    ])
    const sections = splitRelatedSections(full.related || {}, auth.isAdmin.value)
    fullData.value = full
    relatedSections.value = sections
    entitySchema.value = schema || null
    relationSchemas.value = relations
    aliases.value = fetchedAliases
    dateSystem.value = fetchedDateSystem

    const refRoutes = [...new Set((schema?.fields ?? []).map((field) => field.ref).filter((route): route is string => !!route))]
    const loadedOptions = await Promise.all(refRoutes.map((route) => listEntities(route)))
    refOptionsByRoute.value = Object.fromEntries(
      refRoutes.map((route, index) => [
        route,
        loadedOptions[index]
          .filter((option) => !(route === props.entityRoute && String(option.id) === props.id))
          .sort((left, right) => String(left.name || left.id).localeCompare(String(right.name || right.id))),
      ])
    )
  } catch (error) {
    if (error instanceof Error) {
      errorMessage.value = error.message
    } else {
      errorMessage.value = 'Could not load detail view.'
    }
  } finally {
    loading.value = false
  }
}

function relationSchemaForRoute(relatedRoute: string): RelationFormSchema[] {
  const schema = relationSchemas.value.find((entry) => entry.relatedRoute === relatedRoute)
  return schema ? [schema] : []
}

function findRelationSchema(relatedRoute: string): RelationFormSchema | undefined {
  return relationSchemas.value.find((entry) => entry.relatedRoute === relatedRoute)
}

function relationAnchor(relatedRoute: string, payload: DomainEntity): number {
  const index = payload.relationAnchorIndex
  return index === 0 || index === 1 ? index : (findRelationSchema(relatedRoute)?.anchorMemberIndex ?? 0)
}

function relationHeading(relatedRoute: string, record: DomainEntity, viewKey: string): string {
  const schema = findRelationSchema(relatedRoute)
  const heading = schema?.heading
  if (!heading) return ''

  const payload = relationDisplayPayloadForView(viewKey, record)
  const anchor = relationAnchor(relatedRoute, relationPayload(record))
  if ('labels' in heading) return heading.labels[anchor] ?? ''
  if (record.locked) return ''
  const field = schema.fields.find((item) => item.name === heading.field && !item.hidden && (!item.dmOnly || auth.isAdmin.value))
  const value = payload[heading.field]
  if (field && field.type === 'number' && typeof value === 'number' && Number.isFinite(value)) {
    return `${field.label || prettyFieldName(field.name)} ${value}`
  }
  if (!field || typeof value !== 'string' || !value.trim()) return ''
  return field.enum ? prettyEnumValue(value.trim()) : titleCaseLabel(value.trim())
}

function relationSelector(relatedRoute: string, payload: DomainEntity): { anchorMemberIndex?: number } {
  return relatedRoute === props.entityRoute
    ? { anchorMemberIndex: relationAnchor(relatedRoute, payload) }
    : {}
}

function historyEntryLabel(relatedRoute: string, entry: DomainEntity): string {
  const key = findRelationSchema(relatedRoute)?.historyKey
  const rawDate = key ? entry[key] : undefined
  const date = typeof rawDate === 'string'
    ? (dateSystem.value && isCanonicalLoreDate(rawDate) ? formatLoreDate(dateSystem.value, rawDate) : rawDate)
    : 'Undated'
  const description = typeof entry.short_description === 'string' ? entry.short_description.trim() : ''
  return description ? `${date}: ${description}` : date
}

async function changeRelationDirection(
  relatedRoute: string,
  record: DomainEntity,
  payload: DomainEntity,
  key: string,
  history: boolean,
  direction: string,
) {
  directionError.value = ''
  directionSavingKey.value = key
  const sourceRoute = props.entityRoute
  const sourceId = props.id
  let saved = false
  try {
    const selector: { key?: string; value?: string; anchorMemberIndex?: number } = relationSelector(relatedRoute, payload)
    if (history) {
      const historyField = findRelationSchema(relatedRoute)?.historyKey
      const historyValue = historyField ? payload[historyField] : undefined
      if (!historyField || typeof historyValue !== 'string' || !historyValue) {
        throw new Error('Missing history record selector')
      }
      selector.key = historyField
      selector.value = historyValue
    }

    if (!directionOptions(relationAnchor(relatedRoute, payload)).some(option => option.value === direction)) {
      throw new Error('Invalid relation visibility direction')
    }
    const result = await updateRelation(sourceRoute, sourceId, relatedRoute, relatedRecordId(record), {
      visibility_direction: direction,
    }, selector)
    saved = true
    if (props.entityRoute !== sourceRoute || props.id !== sourceId) return
    if (result.record.visibility_direction !== direction) {
      throw new Error('The saved relation direction did not match the requested direction')
    }

    const full = await getEntityFull(sourceRoute, sourceId)
    if (props.entityRoute !== sourceRoute || props.id !== sourceId) return
    const sections = splitRelatedSections(full.related || {}, auth.isAdmin.value)
    fullData.value = full
    relatedSections.value = sections
  } catch (error) {
    if (props.entityRoute !== sourceRoute || props.id !== sourceId) return
    const message = error instanceof Error ? error.message : 'Unexpected error'
    if (saved) {
      errorMessage.value = `Direction update may have been saved, but the detail view could not be updated: ${message}`
    } else {
      directionError.value = `Could not change relation direction: ${message}`
    }
  } finally {
    directionSavingKey.value = null
  }
}

function relatedEntityLabel(relatedRoute: string): string {
  return findRelationSchema(relatedRoute)?.relatedEntityLabel ?? relatedRoute
}

function isSimpleRelation(relatedRoute: string): boolean {
  return findRelationSchema(relatedRoute)?.kind === 'simple'
}

function simpleRelationDescription(_relatedRoute: string, record: DomainEntity): string {
  const value = record.short_description
  return typeof value === 'string' ? value : ''
}

function isRelationshipKind(relatedRoute: string): boolean {
  return findRelationSchema(relatedRoute)?.kind === 'relationship'
}

function isHistoryKind(relatedRoute: string): boolean {
  return findRelationSchema(relatedRoute)?.kind === 'history'
}

const collapsedRecordKeys = ref<Set<string>>(new Set())
const entityDetailContent = ref<HTMLElement | null>(null)

function recordKey(group: string, relatedRoute: string, record: DomainEntity, index: number): string {
  const identity = record.locked || !relatedRecordId(record) ? `index-${index}` : isHistoryKind(relatedRoute)
    ? 'history'
    : String(relationPayload(record).relationAnchorIndex)
  return JSON.stringify([group, relatedRoute, relatedRecordId(record), identity])
}

function historyKey(key: string, relatedRoute: string, historyEntry: DomainEntity): string {
  const field = findRelationSchema(relatedRoute)?.historyKey
  return JSON.stringify([key, historyEntry.relationAnchorIndex, field ? historyEntry[field] : null])
}

function isRecordCollapsed(key: string): boolean {
  return collapsedRecordKeys.value.has(key)
}

function expandRecord(key: string) {
  collapsedRecordKeys.value.delete(key)
}

function toggleRecordCollapse(key: string) {
  if (collapsedRecordKeys.value.has(key)) {
    collapsedRecordKeys.value.delete(key)
  } else {
    collapsedRecordKeys.value.add(key)
  }
}

function toggleRecordFromHeading(event: MouseEvent, record: DomainEntity, key: string) {
  if (
    isEditing.value || record.locked ||
    !(event.target instanceof Element) || event.target.closest('a, button, input, select, textarea, label')
  ) {
    return
  }
  toggleRecordCollapse(key)
}

function setArticlesExpanded(expanded: boolean) {
  entityDetailContent.value?.querySelectorAll<HTMLDetailsElement>('details.detail-article-section').forEach((section) => {
    section.open = expanded
  })

  collapsedRecordKeys.value = expanded ? new Set() : new Set(
    relatedSectionGroups.value.flatMap((group) =>
      group.sections.flatMap(([route, records]) =>
        records.flatMap((record, index) => record.locked ? [] : [recordKey(group.key, route, record, index)])
      )
    )
  )
}

function openDeleteConfirm(message: string, action: () => Promise<void>) {
  deleteModalMessage.value = message
  pendingDeleteAction.value = action
  deleteModalError.value = ''
  deleteModalOpen.value = true
}

function cancelDeleteConfirm() {
  if (deleteModalBusy.value) {
    return
  }

  deleteModalOpen.value = false
  pendingDeleteAction.value = null
}

async function confirmDeleteConfirm() {
  if (!pendingDeleteAction.value) {
    return
  }

  deleteModalBusy.value = true
  deleteModalError.value = ''

  try {
    await pendingDeleteAction.value()
    deleteModalOpen.value = false
    pendingDeleteAction.value = null
  } catch (error) {
    if (error instanceof ApiError || error instanceof Error) {
      deleteModalError.value = error.message
    } else {
      deleteModalError.value = 'Could not delete this record.'
    }
  } finally {
    deleteModalBusy.value = false
  }
}

function confirmDeleteEntity() {
  openDeleteConfirm(`Delete this ${entityPageTitle.value}? This cannot be undone.`, async () => {
    await deleteEntity(props.entityRoute, props.id)
    router.push({ name: 'entity-list', params: { entityRoute: props.entityRoute } })
  })
}

function confirmDeleteRelation(relatedRoute: string, record: DomainEntity) {
  openDeleteConfirm(
    `Remove this ${relatedEntityLabel(relatedRoute)} relationship with ${relatedRecordLabel(record)}?`,
    async () => {
      await deleteRelation(props.entityRoute, props.id, relatedRoute, relatedRecordId(record), relationSelector(relatedRoute, relationPayload(record)))
      await loadDetail({ silent: true })
    }
  )
}

function confirmDeleteHistoryEntry(relatedRoute: string, record: DomainEntity, historyEntry: DomainEntity) {
  const schema = findRelationSchema(relatedRoute)
  if (!schema || !schema.historyKey) {
    return
  }

  const selector = { key: schema.historyKey, value: String(historyEntry[schema.historyKey] ?? ''), ...relationSelector(relatedRoute, historyEntry) }

  openDeleteConfirm(`Delete this history record for ${relatedRecordLabel(record)}?`, async () => {
    await deleteRelation(props.entityRoute, props.id, relatedRoute, relatedRecordId(record), selector)
    await loadDetail({ silent: true })
  })
}

function editableFields(fields: EntityFieldSchema[]): EntityFieldSchema[] {
  return fields.filter((field) => !field.primary && !field.hidden)
}

function proposableFields(fields: EntityFieldSchema[]): EntityFieldSchema[] {
  return fields.filter((field) => field.proposable)
}

// The single edit/propose form uses this to decide which fields it renders: admins get the full
// editable set, everyone else is limited to manifest-flagged proposable fields.
function fieldsForRole(fields: EntityFieldSchema[]): EntityFieldSchema[] {
  return auth.isAdmin.value ? editableFields(fields) : proposableFields(fields)
}

// Merges any pending proposal's changes on top of the live record when the viewer has the
// "Proposed" toggle selected; otherwise shows the plain (currently accepted) record.
function withProposalView(record: DomainEntity, proposal: PendingProposal | null | undefined, viewKey: string): DomainEntity {
  if (!proposal || getViewMode(viewKey) !== 'proposed') {
    return record
  }
  return { ...record, ...proposal.proposedChanges }
}

function getViewMode(viewKey: string): 'proposed' | 'accepted' {
  return viewModeByKey.value[viewKey] ?? 'proposed'
}

function setViewMode(viewKey: string, mode: 'proposed' | 'accepted') {
  viewModeByKey.value = { ...viewModeByKey.value, [viewKey]: mode }
}

function pendingProposalOf(record: DomainEntity): PendingProposal | null {
  const candidate = (record as any).pendingProposal
  return candidate && typeof candidate === 'object' ? (candidate as PendingProposal) : null
}

function isProposalAuthor(proposal: PendingProposal): boolean {
  return proposal.proposedById === auth.user.value?.id
}

async function acceptPendingProposal(proposal: PendingProposal) {
  proposalActionError.value = ''
  proposalActionBusy.value = true
  try {
    await acceptProposal(proposal.id)
    if (auth.isAuthenticated.value && auth.isAdmin.value) void proposals.refresh()
    await loadDetail({ silent: true })
  } catch (error) {
    proposalActionError.value = error instanceof Error ? error.message : 'Could not accept this proposal.'
  } finally {
    proposalActionBusy.value = false
  }
}

async function rejectPendingProposal(proposal: PendingProposal) {
  proposalActionError.value = ''
  proposalActionBusy.value = true
  try {
    await rejectProposal(proposal.id)
    if (auth.isAuthenticated.value && auth.isAdmin.value) void proposals.refresh()
    await loadDetail({ silent: true })
  } catch (error) {
    proposalActionError.value = error instanceof Error ? error.message : 'Could not reject this proposal.'
  } finally {
    proposalActionBusy.value = false
  }
}

async function revokePendingProposal(proposal: PendingProposal) {
  proposalActionError.value = ''
  proposalActionBusy.value = true
  try {
    await revokeProposal(proposal.id)
    if (auth.isAuthenticated.value && auth.isAdmin.value) void proposals.refresh()
    await loadDetail({ silent: true })
  } catch (error) {
    proposalActionError.value = error instanceof Error ? error.message : 'Could not revoke this proposal.'
  } finally {
    proposalActionBusy.value = false
  }
}

function primaryFields(fields: EntityFieldSchema[]): EntityFieldSchema[] {
  return fields.filter((field) => field.primary)
}

function primaryFieldValues(relatedRoute: string, sourceRecord: DomainEntity): DomainEntity {
  const schema = findRelationSchema(relatedRoute)
  if (!schema) {
    return {}
  }

  const values: DomainEntity = {}
  for (const field of primaryFields(schema.fields)) {
    values[field.name] = sourceRecord[field.name]
  }
  return values
}

function fieldValuesFromRecord(fields: EntityFieldSchema[], record: DomainEntity): Record<string, any> {
  const values: Record<string, any> = {}
  for (const field of fields) {
    const currentValue = record[field.name]
    if (field.type === 'boolean') {
      values[field.name] = currentValue === true
    } else {
      values[field.name] = currentValue === undefined || currentValue === null ? '' : String(currentValue)
    }
  }
  return values
}

function buildFieldsPayload(
  fields: EntityFieldSchema[],
  values: Record<string, any>,
  { clearOptionalLoreDates = false, clearOptionalReferences = false, clearOptionalValues = false } = {}
): Record<string, unknown> {
  const payload: Record<string, unknown> = {}

  for (const field of fields) {
    const rawValue = values[field.name]

    if (field.type === 'boolean') {
      payload[field.name] = rawValue === true
      continue
    }

    if (field.type === 'number') {
      if (rawValue === '' || rawValue === null || rawValue === undefined) {
        if (field.required) {
          throw new Error(`${prettyFieldName(field.name)} is required.`)
        }
        if (clearOptionalValues) payload[field.name] = null
        continue
      }
      payload[field.name] = Number(rawValue)
      continue
    }

    const text = typeof rawValue === 'string' ? rawValue.trim() : ''
    if (text === '') {
      if (field.required) {
        throw new Error(`${prettyFieldName(field.name)} is required.`)
      }
      if (clearOptionalValues || (clearOptionalLoreDates && (field.type === 'loreDate' || field.type === 'realDate'))) {
        payload[field.name] = null
      }
      if (clearOptionalReferences && field.ref) {
        payload[field.name] = null
      }
      continue
    }

    payload[field.name] = text
  }

  return payload
}

function startEditRelation(relatedRoute: string, record: DomainEntity, key: string) {
  const schema = findRelationSchema(relatedRoute)
  if (!schema) {
    return
  }

  relationEditError.value = ''
  relationEditValues.value = fieldValuesFromRecord(fieldsForRole(schema.fields), relationPayload(record))
  editingRelationKey.value = key
  expandRecord(key)
}

function cancelEditRelation() {
  editingRelationKey.value = null
  relationEditError.value = ''
}

async function saveEditRelation(relatedRoute: string, record: DomainEntity) {
  const schema = findRelationSchema(relatedRoute)
  if (!schema) {
    return
  }

  relationEditError.value = ''
  relationEditSaving.value = true

  try {
    const payload = buildFieldsPayload(fieldsForRole(schema.fields), relationEditValues.value, {
      clearOptionalLoreDates: true,
    })
    if (auth.isAdmin.value) {
      await updateRelation(props.entityRoute, props.id, relatedRoute, relatedRecordId(record), payload, relationSelector(relatedRoute, relationPayload(record)))
    } else {
      await proposeRelationEdit(props.entityRoute, props.id, relatedRoute, relatedRecordId(record), payload, relationSelector(relatedRoute, relationPayload(record)))
    }
    editingRelationKey.value = null
    await loadDetail({ silent: true })
  } catch (error) {
    if (error instanceof ApiError || error instanceof Error) {
      relationEditError.value = error.message
    } else {
      relationEditError.value = 'Could not save changes.'
    }
  } finally {
    relationEditSaving.value = false
  }
}

function canOpenRelationEdit(relatedRoute: string): boolean {
  const schema = findRelationSchema(relatedRoute)
  if (!schema) {
    return false
  }
  return auth.isAdmin.value || proposableFields(schema.fields).length > 0
}

function startEditHistory(relatedRoute: string, recordKey: string, historyEntry: DomainEntity, entryKey: string) {
  const schema = findRelationSchema(relatedRoute)
  if (!schema || !schema.historyKey) {
    return
  }

  const originalValue = historyEntry[schema.historyKey]

  historyEditError.value = ''
  historyEditValues.value = fieldValuesFromRecord(fieldsForRole(schema.fields), historyEntry)
  historyEditOriginalSelector.value = { key: schema.historyKey, value: String(originalValue ?? ''), ...relationSelector(relatedRoute, historyEntry) }
  editingHistoryKey.value = entryKey
  expandRecord(recordKey)
}

function cancelEditHistory() {
  editingHistoryKey.value = null
  historyEditError.value = ''
}

async function saveEditHistory(relatedRoute: string, record: DomainEntity) {
  const schema = findRelationSchema(relatedRoute)
  if (!schema || !historyEditOriginalSelector.value) {
    return
  }

  historyEditError.value = ''
  historyEditSaving.value = true

  try {
    const payload = buildFieldsPayload(fieldsForRole(schema.fields), historyEditValues.value, {
      clearOptionalLoreDates: true,
    })
    if (auth.isAdmin.value) {
      await updateRelation(
        props.entityRoute,
        props.id,
        relatedRoute,
        relatedRecordId(record),
        payload,
        historyEditOriginalSelector.value
      )
    } else {
      await proposeRelationEdit(
        props.entityRoute,
        props.id,
        relatedRoute,
        relatedRecordId(record),
        payload,
        historyEditOriginalSelector.value
      )
    }
    editingHistoryKey.value = null
    await loadDetail({ silent: true })
  } catch (error) {
    if (error instanceof ApiError || error instanceof Error) {
      historyEditError.value = error.message
    } else {
      historyEditError.value = 'Could not save changes.'
    }
  } finally {
    historyEditSaving.value = false
  }
}

type CollapseSectionInstance = { expand: () => void }
const collapseSectionRefs = new Map<string, CollapseSectionInstance>()


function setCollapseSectionRef(relatedRoute: string, instance: unknown) {
  if (instance) {
    collapseSectionRefs.set(relatedRoute, instance as CollapseSectionInstance)
  } else {
    collapseSectionRefs.delete(relatedRoute)
  }
}

function toggleAddForm(relatedRoute: string) {
  const opening = openAddFormRoute.value !== relatedRoute
  openAddFormRoute.value = opening ? relatedRoute : null

  if (opening) {
    collapseSectionRefs.get(relatedRoute)?.expand()
  }
}

async function onRelationCreated() {
  await loadDetail({ silent: true })
}

function prettyFieldName(name: string): string {
  return name
    .split('_')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

function prettyEnumValue(value: string): string {
  return value
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

function isLongTextField(field: EntityFieldSchema): boolean {
  return field.type === 'string' && !!field.expository
}

function refOptionsFor(field: EntityFieldSchema): DomainEntity[] {
  return field.ref ? refOptionsByRoute.value[field.ref] ?? [] : []
}

// Splits a relation/history payload into non-expository "facts" and expository (long-text) fields,
// mirroring the core entity data box + description layout.
function factsData(data: DomainEntity, fields?: EntityFieldSchema[], headingField?: string): DomainEntity {
  return Object.fromEntries(
    Object.entries(data).filter(
      ([key]) => key !== headingField && !NON_DISPLAY_FIELDS.includes(key) && !fields?.some((field) => field.name === key && field.expository)
    )
  )
}

function relationHeadingField(relatedRoute: string): string | undefined {
  const heading = findRelationSchema(relatedRoute)?.heading
  return heading && 'field' in heading ? heading.field : undefined
}

function factsFields(fields?: EntityFieldSchema[]): EntityFieldSchema[] {
  return (fields || []).filter((field) => !field.expository)
}

function expositoryFieldEntries(data: DomainEntity, fields?: EntityFieldSchema[]): Array<{ name: string; label?: string; value: string }> {
  return (fields || []).flatMap((field) => {
    const value = data[field.name]
    return field.expository && (!field.dmOnly || auth.isAdmin.value) &&
      typeof value === 'string' && value.trim() ? [{ name: field.name, label: field.label, value }] : []
  })
}

function canEditEntityField(field: EntityFieldSchema): boolean {
  const proposal = entityPendingProposal.value
  return !field.primary &&
    (props.entityRoute !== 'classes' || auth.isAdmin.value) &&
    (auth.isAdmin.value || Boolean(field.proposable)) &&
    (!proposal || (!auth.isAdmin.value && isProposalAuthor(proposal)))
}

function isEntityExpositionField(field: EntityFieldSchema): boolean {
  return isPageExpositionField(field) || Boolean(field.expository)
}

function isPageExpositionField(field: EntityFieldSchema): boolean {
  return ['name', 'short_description'].includes(field.name)
}

const entityEditorBusy = computed(() =>
  directionSavingKey.value !== null || editingRelationKey.value !== null ||
  editingHistoryKey.value !== null || openAddFormRoute.value !== null ||
  showingNewRelatedPicker.value || deleteModalOpen.value ||
  proposalActionBusy.value
)

function startEdit(section: 'core' | 'exposition') {
  saveError.value = ''

  const schema = entitySchema.value
  const entity = fullData.value?.entity
  if (!schema || !entity || isEditing.value || entityEditorBusy.value) {
    return
  }

  editFields.value = schema.fields.filter((field) =>
    canEditEntityField(field) && (section === 'exposition' ? isPageExpositionField(field) : !isEntityExpositionField(field))
  )
  if (editFields.value.length === 0) return
  const proposed = entityPendingProposal.value
  const editRecord = proposed ? { ...entity, ...proposed.proposedChanges } : entity
  editValues.value = fieldValuesFromRecord(editFields.value, editRecord)
  originalEditValues.value = { ...editValues.value }
  draftAliases.value = aliases.value.map(({ id, alias }) => ({ id, alias }))
  newAliasValue.value = ''
  aliasInputError.value = ''

  editingEntitySection.value = section
}

function cancelEdit() {
  editingEntitySection.value = null
  editingFieldName.value = null
  editingArticleId.value = null
  articleMarkedForRemoval.value = false
  saveError.value = ''
  newAliasValue.value = ''
  aliasInputError.value = ''
}

function addDraftAlias(): boolean {
  const alias = newAliasValue.value.trim()
  if (!alias) {
    aliasInputError.value = 'Enter an alias.'
    return false
  }
  if (draftAliases.value.some((entry) => entry.alias === alias)) {
    aliasInputError.value = 'This alias is already listed.'
    return false
  }
  draftAliases.value.push({ id: null, alias })
  newAliasValue.value = ''
  aliasInputError.value = ''
  return true
}

function editableEntityRecord(): DomainEntity {
  const entity = fullData.value?.entity ?? {}
  const proposal = entityPendingProposal.value
  return proposal ? { ...entity, ...proposal.proposedChanges } : entity
}

function canEditExpositoryField(name: string): boolean {
  const field = entitySchema.value?.fields.find((entry) => entry.name === name)
  return Boolean(field && field.expository && !isPageExpositionField(field) && canEditEntityField(field))
}

function openSectionForEditing(event?: Event) {
  const details = (event?.currentTarget as HTMLElement | null)?.closest('details')
  if (details) details.open = true
}

function startEditExpositoryField(name: string, event?: Event) {
  if (isEditing.value || entityEditorBusy.value || !canEditExpositoryField(name)) return
  const field = entitySchema.value?.fields.find((entry) => entry.name === name)
  if (!field) return
  editFields.value = [field]
  editValues.value = fieldValuesFromRecord(editFields.value, editableEntityRecord())
  originalEditValues.value = { ...editValues.value }
  editingFieldName.value = name
  editingEntitySection.value = 'field'
  saveError.value = ''
  if (entityPendingProposal.value) setViewMode('entity', 'proposed')
  openSectionForEditing(event)
}

const canEditArticles = computed(() =>
  props.entityRoute !== 'aliases' && !isEntityLocked.value && canEditEntityExposition.value
)

function canEditArticle(id: string): boolean {
  const articles = editableEntityRecord().articles
  return canEditArticles.value && Array.isArray(articles) && articles.some((article) => article.id === id)
}

function startEditArticle(id?: string, event?: Event) {
  if (isEditing.value || entityEditorBusy.value || !canEditArticles.value || (id && !canEditArticle(id))) return
  const articles = editableEntityRecord().articles
  draftArticles.value = articlesWithAcceptedStamps(articles)
  originalArticles.value = draftArticles.value.map((article) => ({ ...article }))
  editFields.value = []
  editValues.value = {}
  originalEditValues.value = {}
  articleMarkedForRemoval.value = false
  saveError.value = ''
  if (entityPendingProposal.value) setViewMode('entity', 'proposed')
  if (id) {
    editingArticleId.value = id
  } else {
    editingArticleId.value = newArticleId()
    draftArticles.value.unshift({ id: editingArticleId.value, title: '', body: '', is_private: false })
  }
  editingEntitySection.value = 'article'
  openSectionForEditing(event)
}

function newArticleId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function moveArticle(index: number, offset: number) {
  const target = index + offset
  if (target < 0 || target >= draftArticles.value.length) return
  const [article] = draftArticles.value.splice(index, 1)
  if (article) draftArticles.value.splice(target, 0, article)
}

function buildEditPayload(): Record<string, unknown> {
  const changedFields = editFields.value.filter((field) => editValues.value[field.name] !== originalEditValues.value[field.name])
  const payload = buildFieldsPayload(changedFields, editValues.value, { clearOptionalValues: true })
  const entity = fullData.value?.entity
  const proposal = entityPendingProposal.value
  const current = proposal ? { ...entity, ...proposal.proposedChanges } : entity
  for (const [name, value] of Object.entries(payload)) {
    if (proposal && value === null && entity?.[name] === '') payload[name] = ''
    const currentValue = current?.[name]
    if (currentValue === payload[name] || (payload[name] === null && (currentValue === null || currentValue === undefined))) {
      delete payload[name]
    }
  }
  return payload
}

async function saveEdit() {
  saveError.value = ''
  if (editingEntitySection.value === 'exposition' && auth.isAdmin.value && newAliasValue.value.trim() && !addDraftAlias()) return
  saving.value = true
  let savedChanges = false

  try {
    const payload = buildEditPayload()
    const articles = articleMarkedForRemoval.value
      ? draftArticles.value.filter((article) => article.id !== editingArticleId.value)
      : draftArticles.value
    if (editingEntitySection.value === 'article' && !articleMarkedForRemoval.value) {
      const article = articles.find((entry) => entry.id === editingArticleId.value)
      if (!article || !article.title.trim() || !article.body.trim()) {
        throw new Error('Article title and text are required.')
      }
    }
    const articlesChanged = editingEntitySection.value === 'article' &&
      JSON.stringify(articles) !== JSON.stringify(originalArticles.value)
    if (articlesChanged && !auth.isAdmin.value) payload.articles = articles.map(({ id, title, body }) => ({ id, title, body }))
    if (Object.keys(payload).length > 0) {
      if (auth.isAdmin.value) {
        const updated = await updateEntity(props.entityRoute, props.id, payload)
        if (fullData.value) {
          fullData.value.entity = { ...fullData.value.entity, ...updated }
        }
        if ('name' in payload) refreshMentionTargets()
      } else {
        const pending = entityPendingProposal.value
        const proposal = pending
          ? await amendEntityProposal(props.entityRoute, props.id, pending.id, payload)
          : await proposeEntityEdit(props.entityRoute, props.id, payload)
        if (fullData.value) {
          fullData.value.entity = { ...fullData.value.entity, pendingProposal: proposal }
        }
        setViewMode('entity', 'proposed')
      }
      originalEditValues.value = { ...editValues.value }
      savedChanges = true
    }

    if (articlesChanged && auth.isAdmin.value) {
      const updatedArticles = await updateEntityArticles(props.entityRoute, props.id, articles)
      if (fullData.value) fullData.value.entity.articles = updatedArticles
      originalArticles.value = updatedArticles.map((article) => ({ ...article }))
      savedChanges = true
    }

    if (editingEntitySection.value === 'exposition' && auth.isAdmin.value) {
      const entity = fullData.value?.entity
      const schema = entitySchema.value
      if (!entity || !schema) throw new Error('Entity data is not loaded.')
      for (const alias of [...aliases.value]) {
        if (!draftAliases.value.some((entry) => entry.id === alias.id)) {
          await deleteAlias(String(alias.id))
          aliases.value = aliases.value.filter((entry) => entry.id !== alias.id)
          refreshMentionTargets()
          savedChanges = true
        }
      }
      for (const alias of draftAliases.value) {
        if (alias.id === null) {
          const created = await createAlias(schema.name.toLowerCase(), props.id, alias.alias, Boolean(entity.is_public))
          alias.id = created.id
          aliases.value.push(created)
          refreshMentionTargets()
          savedChanges = true
        }
      }
    }
    cancelEdit()
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not save changes.'
    saveError.value = savedChanges ? `Some changes were saved. Remaining changes were not saved: ${message}` : message
  } finally {
    saving.value = false
  }
}

const canEditEntityCore = computed(() =>
  (entitySchema.value?.fields || []).some((field) => !isEntityExpositionField(field) && canEditEntityField(field))
)
const canEditEntityExposition = computed(() =>
  (entitySchema.value?.fields || []).some((field) => isPageExpositionField(field) && canEditEntityField(field))
)
const entityEditDirty = computed(() =>
  isEditing.value && (
    JSON.stringify(editValues.value) !== JSON.stringify(originalEditValues.value) ||
    (editingEntitySection.value === 'article' &&
      (articleMarkedForRemoval.value || JSON.stringify(draftArticles.value) !== JSON.stringify(originalArticles.value))) ||
    (editingEntitySection.value === 'exposition' && auth.isAdmin.value && (
      Boolean(newAliasValue.value.trim()) ||
      JSON.stringify(draftAliases.value) !== JSON.stringify(aliases.value.map(({ id, alias }) => ({ id, alias })))
    ))
  )
)

function confirmLeaveEntityEdit(): boolean {
  return !saving.value && (!entityEditDirty.value || window.confirm('Discard your unsaved entity edits?'))
}

function warnBeforeUnload(event: BeforeUnloadEvent) {
  if (entityEditDirty.value || saving.value) {
    event.preventDefault()
    event.returnValue = ''
  }
}

onBeforeRouteLeave(confirmLeaveEntityEdit)
onBeforeRouteUpdate((to, from) =>
  (to.params.entityRoute === from.params.entityRoute && to.params.id === from.params.id) || confirmLeaveEntityEdit()
)

const baseDocumentTitle = document.title
watch(
  () => (fullData.value ? entityPageTitle.value : null),
  (title) => {
    document.title = title ?? baseDocumentTitle
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  document.title = baseDocumentTitle
  window.removeEventListener('beforeunload', warnBeforeUnload)
})

onMounted(() => {
  window.addEventListener('beforeunload', warnBeforeUnload)
  loadDetail()
})
watch(() => [props.entityRoute, props.id], () => loadDetail())
</script>

<template>
  <section>
    <header class="view-header entity-detail-header">
      <div class="entity-title-block">
        <div class="entity-name-heading">
          <div class="inline-edit-heading entity-name-row">
            <h1>{{ entityPageTitle }}</h1>
            <EditButton
              v-if="!loading && !errorMessage && fullData && !isEntityLocked && canEditEntityExposition && !isEditing"
              label="Edit name and exposition"
              :disabled="entityEditorBusy"
              @click="startEdit('exposition')"
            />
          </div>
        </div>
        <p v-if="!loading && !errorMessage && fullData && !isEntityLocked && aliases.length > 0" class="aliases-list">
          <em>A.K.A {{ aliases.map(a => a.alias).join(', ') }}</em>
        </p>
      </div>
      <div
        v-if="fullData && !isEntityLocked && ((!loading && !errorMessage && hasArticles) || (canEditArticles && !hasArticles && !isEditing) || (auth.isAdmin.value && !isEditing && !entityPendingProposal))"
        class="entity-detail-actions"
      >
        <div v-if="!loading && !errorMessage && hasArticles" class="article-controls" role="group" aria-label="Article display">
          <button type="button" class="secondary-button" :disabled="isEditing" @click="setArticlesExpanded(true)">Expand all</button>
          <button type="button" class="secondary-button" :disabled="isEditing" @click="setArticlesExpanded(false)">Collapse all</button>
        </div>
        <button
          v-if="canEditArticles && !hasArticles && !isEditing"
          type="button"
          class="secondary-button"
          aria-label="Add article"
          :disabled="entityEditorBusy"
          @click="startEditArticle()"
        >
          Add article
        </button>
        <button
          v-if="auth.isAdmin.value && !isEditing && !entityPendingProposal"
          type="button"
          class="danger-button"
          :disabled="directionSavingKey !== null"
          @click="confirmDeleteEntity"
        >
          Delete
        </button>
      </div>
    </header>

    <p v-if="loading" class="status-card">Loading entity detail...</p>
    <p v-else-if="errorMessage" class="status-card error">{{ errorMessage }}</p>

    <article v-else-if="fullData" class="entity-detail-article">
      <section v-if="isEntityLocked" class="core-data-section">
        <div class="entity-overview">
          <div class="entity-facts">
            <h3>Core data</h3>
            <p class="status-card">Locked</p>
          </div>
        </div>
      </section>
      <template v-else>
      <section class="core-data-section">
        <ProposalBanner
          v-if="entityPendingProposal"
          :proposal="entityPendingProposal"
          :is-admin="auth.isAdmin.value"
          :is-author="isProposalAuthor(entityPendingProposal)"
          :busy="proposalActionBusy || directionSavingKey !== null || isEditing"
          :error-message="proposalActionError"
          @accept="acceptPendingProposal(entityPendingProposal)"
          @reject="rejectPendingProposal(entityPendingProposal)"
          @revoke="revokePendingProposal(entityPendingProposal)"
        >
          <template #view-toggle>
            <ProposalViewToggle
              :model-value="getViewMode('entity')"
              :disabled="isEditing"
              @update:model-value="(mode) => setViewMode('entity', mode)"
            />
          </template>
        </ProposalBanner>
        <p v-if="entityPendingProposal && isProposalAuthor(entityPendingProposal)" class="field-hint">
          You can continue editing this proposal until the DM reviews it. Restoring all fields to their accepted values withdraws it.
        </p>

        <div class="entity-overview entity-detail-overview">
        <div class="entity-facts">
        <div class="inline-edit-heading entity-section-heading">
          <h3>Core data</h3>
          <EditButton
            v-if="canEditEntityCore && !isEditing"
            label="Edit core data"
            :disabled="entityEditorBusy"
            @click="startEdit('core')"
          />
        </div>
        <form v-if="editingEntitySection === 'core'" class="entity-form" @submit.prevent="saveEdit">
          <fieldset class="inline-editor-fields" :disabled="saving">
          <div v-for="field in editFields" :key="field.name" class="form-row">
            <label v-if="field.type !== 'loreDate'" :for="`edit-field-${field.name}`">
              {{ field.label || prettyFieldName(field.name) }}
              <span v-if="field.required" class="required-marker" aria-hidden="true">*</span>
            </label>

            <input
              v-if="field.type === 'boolean'"
              :id="`edit-field-${field.name}`"
              v-model="editValues[field.name]"
              type="checkbox"
              :disabled="field.primary"
            />
            <SearchableSelect
              v-else-if="field.enum"
              :id="`edit-field-${field.name}`"
              v-model="editValues[field.name]"
              :options="[
                ...(field.required ? [] : [{ value: '', label: `No ${prettyFieldName(field.name).toLowerCase()}` }]),
                ...field.enum.map((value) => ({ value, label: prettyEnumValue(value) })),
              ]"
              :required="field.required"
            />
            <SearchableSelect
              v-else-if="field.ref"
              :id="`edit-field-${field.name}`"
              v-model="editValues[field.name]"
              :options="[
                ...(field.required ? [] : [{ value: '', label: `No ${prettyFieldName(field.name).toLowerCase()}` }]),
                ...refOptionsFor(field).map((option) => ({ value: String(option.id), label: String(option.name || option.id) })),
              ]"
              :required="field.required"
            />
            <input
              v-else-if="field.type === 'number'"
              :id="`edit-field-${field.name}`"
              v-model="editValues[field.name]"
              type="number"
              step="any"
              :required="field.required"
              :readonly="field.primary"
            />
            <LoreDateInput
              v-else-if="field.type === 'loreDate'"
              v-model="editValues[field.name]"
              :label="field.label || prettyFieldName(field.name)"
              :required="field.required"
            />
            <RealDateInput
              v-else-if="field.type === 'realDate'"
              v-model="editValues[field.name]"
              :required="field.required"
            />
            <input
              v-else
              :id="`edit-field-${field.name}`"
              v-model="editValues[field.name]"
              type="text"
              :required="field.required"
              :readonly="field.primary"
            />
          </div>
          </fieldset>

          <div class="form-actions">
            <button class="primary-button" type="submit" :disabled="saving">
              {{ saving ? 'Saving...' : (auth.isAdmin.value ? 'Save' : (entityPendingProposal ? 'Update Proposal' : 'Submit Proposal')) }}
            </button>
            <button class="secondary-button" type="button" :disabled="saving" @click="cancelEdit">Cancel</button>
          </div>

          <p v-if="saveError" class="status-card error" role="alert">{{ saveError }}</p>
        </form>
          <FieldList
            v-else-if="hasEntityFacts || characterClasses.length || orderedRelationGroups.some((group) => group.records.length)"
            :data="entityFactsData"
            :fields="entityFactsFields"
            empty-message="No entity fields are available."
          >
            <template #after-fields>
              <template v-if="characterClasses.length">
                <dt>Class</dt>
                <dd><template v-for="(record, index) in characterClasses" :key="String(record.id)"><span v-if="index">/</span><RouterLink :to="{ name: 'entity-detail', params: { entityRoute: 'classes', id: relatedRecordId(record) } }">{{ relatedRecordLabel(record) }}</RouterLink></template></dd>
                <dt>Level</dt>
                <dd>{{ characterClasses.map((record) => relationPayload(record).level).join('/') }}</dd>
              </template>
              <template v-for="group in orderedRelationGroups" :key="group.label">
                <template v-if="group.records.length">
                <dt>{{ group.label }}</dt>
                <dd>
                  <template v-for="(record, index) in group.records" :key="String(record.id)">
                    <span v-if="index > 0">, </span>
                    <RouterLink
                      v-if="relatedRecordId(record)"
                      :to="{ name: 'entity-detail', params: { entityRoute, id: relatedRecordId(record) } }"
                    >
                      {{ relatedRecordLabel(record) }}
                    </RouterLink>
                    <template v-else>{{ relatedRecordLabel(record) }}</template>
                  </template>
                </dd>
                </template>
              </template>
            </template>
          </FieldList>
          <LastEditedStamp :by="(fullData.entity as any).last_edited_by" :at="(fullData.entity as any).last_edited_at" />
        </div>
        <div ref="entityDetailContent" class="entity-detail-content">
          <div v-if="entityShortDescription || entityExpositoryFields.length > 0 || canEditEntityExposition || editingEntitySection === 'exposition'" class="entity-long-description">
            <p v-if="entityShortDescription && (editingEntitySection !== 'exposition' || !editFields.some((entry) => entry.name === 'short_description'))" class="entity-short-description"><LinkifiedText :text="entityShortDescription" /></p>
            <form v-if="editingEntitySection === 'exposition'" class="entity-form entity-exposition-form" @submit.prevent="saveEdit">
              <fieldset class="inline-editor-fields" :disabled="saving">
                <template v-for="field in editFields" :key="field.name">
                <div class="form-row">
                  <label :for="`edit-field-${field.name}`">
                    {{ field.label || prettyFieldName(field.name) }}
                    <span v-if="field.required" class="required-marker" aria-hidden="true">*</span>
                  </label>
                  <input
                    v-if="field.name === 'name'"
                    :id="`edit-field-${field.name}`"
                    v-model="editValues[field.name]"
                    type="text"
                    :required="field.required"
                  />
                  <textarea
                    v-else
                    :id="`edit-field-${field.name}`"
                    v-model="editValues[field.name]"
                    rows="4"
                    :required="field.required"
                  ></textarea>
                </div>
                <div v-if="field.name === 'name' && auth.isAdmin.value" class="form-row alias-editor">
                  <label for="new-alias-input">Aliases</label>
                  <div v-if="draftAliases.length" class="alias-chips">
                    <span v-for="(alias, index) in draftAliases" :key="alias.id ?? `new-${index}`" class="alias-chip">
                      {{ alias.alias }}
                      <button type="button" :aria-label="`Remove alias ${alias.alias}`" @click="draftAliases.splice(index, 1)">×</button>
                    </span>
                  </div>
                  <div class="alias-input-row">
                    <input
                      id="new-alias-input"
                      v-model="newAliasValue"
                      type="text"
                      placeholder="Enter alias name"
                      :aria-describedby="aliasInputError ? 'alias-input-error' : undefined"
                      @input="aliasInputError = ''"
                      @keydown.enter.prevent="addDraftAlias"
                    />
                    <button type="button" class="secondary-button" @click="addDraftAlias">Add</button>
                  </div>
                  <p v-if="aliasInputError" id="alias-input-error" class="status-card error" role="alert">{{ aliasInputError }}</p>
                </div>
                </template>
              </fieldset>
              <div class="form-actions">
                <button class="primary-button" type="submit" :disabled="saving">
                  {{ saving ? 'Saving...' : (auth.isAdmin.value ? 'Save' : (entityPendingProposal ? 'Update Proposal' : 'Submit Proposal')) }}
                </button>
                <button class="secondary-button" type="button" :disabled="saving" @click="cancelEdit">Cancel</button>
              </div>
              <p v-if="saveError" class="status-card error" role="alert">{{ saveError }}</p>
            </form>
          </div>

      <template v-for="field in visibleEntityExpositionFields" :key="field.name">
        <details
          class="collapsible article-section detail-article-section"
          open
        >
          <summary class="inline-edit-heading">
            <span class="collapsible-heading">{{ field.label || prettyFieldName(field.name) }}</span>
            <EditButton
              v-if="canEditExpositoryField(field.name)"
              :label="`Edit ${field.label || prettyFieldName(field.name)}`"
              :disabled="isEditing || entityEditorBusy"
              @click.stop.prevent="startEditExpositoryField(field.name, $event)"
            />
          </summary>
          <div class="collapsible-body entity-long-description">
            <form v-if="editingEntitySection === 'field' && editingFieldName === field.name" class="entity-form" @submit.prevent="saveEdit">
              <fieldset class="inline-editor-fields" :disabled="saving">
                <div class="form-row">
                  <label :for="`edit-field-${field.name}`">{{ field.label || prettyFieldName(field.name) }}</label>
                  <textarea :id="`edit-field-${field.name}`" v-model="editValues[field.name]" rows="5" :required="editFields[0]?.required"></textarea>
                </div>
              </fieldset>
              <div class="form-actions">
                <button class="primary-button" type="submit" :disabled="saving">{{ saving ? 'Saving...' : (auth.isAdmin.value ? 'Save' : (entityPendingProposal ? 'Update Proposal' : 'Submit Proposal')) }}</button>
                <button class="secondary-button" type="button" :disabled="saving" @click="cancelEdit">Cancel</button>
              </div>
              <p v-if="saveError" class="status-card error" role="alert">{{ saveError }}</p>
            </form>
            <p v-else><LinkifiedText :text="field.value" /></p>
          </div>
        </details>
      </template>

      <CollapseSection
        v-if="displayedArticles.length > 0"
        class="article-section detail-article-section main-content-section"
        title="Main Content"
        :count="displayedArticles.length"
        :initially-open="true"
      >
        <template v-if="canEditArticles" #header-actions>
          <button
            type="button"
            class="related-section-add-button"
            aria-label="Add article"
            title="Add article"
            :disabled="isEditing || entityEditorBusy"
            @click="startEditArticle(undefined, $event)"
          >
            +
          </button>
        </template>
      <details v-for="(article, index) in displayedArticles" :key="article.id" class="collapsible detail-article-section main-content-article related-record" open>
        <summary class="inline-edit-heading related-record-heading">
          <span class="collapsible-heading" :class="{ 'private-article-heading': article.is_private }">
            {{ article.title || 'New article' }}
            <span v-if="article.is_private" class="badge">Private</span>
          </span>
          <EditButton
            v-if="canEditArticles"
            :label="`Edit ${article.title || 'article'}`"
            :disabled="isEditing || entityEditorBusy || !canEditArticle(article.id)"
            @click.stop.prevent="startEditArticle(article.id, $event)"
          />
        </summary>
        <div class="collapsible-body entity-long-description">
          <form v-if="editingEntitySection === 'article' && editingArticleId === article.id" class="entity-form" @submit.prevent="saveEdit">
            <fieldset class="inline-editor-fields" :disabled="saving">
              <template v-if="!articleMarkedForRemoval">
                <div class="form-row">
                  <label :for="`article-title-${article.id}`">Article title</label>
                  <input :id="`article-title-${article.id}`" v-model="article.title" type="text" required />
                </div>
                <div class="form-row">
                  <label :for="`article-body-${article.id}`">Article text</label>
                  <textarea :id="`article-body-${article.id}`" v-model="article.body" rows="5" required></textarea>
                </div>
                <div class="button-group">
                  <button type="button" class="secondary-button" :disabled="index === 0" @click="moveArticle(index, -1)">Move up</button>
                  <button type="button" class="secondary-button" :disabled="index === draftArticles.length - 1" @click="moveArticle(index, 1)">Move down</button>
                  <label v-if="auth.isAdmin.value"><input v-model="article.is_private" type="checkbox" /> Private</label>
                  <button type="button" class="danger-button" @click="articleMarkedForRemoval = true">Remove article</button>
                </div>
              </template>
              <template v-else>
                <p>Save to remove this article, or undo to keep it.</p>
                <button type="button" class="secondary-button" @click="articleMarkedForRemoval = false">Undo removal</button>
              </template>
            </fieldset>
            <div class="form-actions">
              <button class="primary-button" type="submit" :disabled="saving">{{ saving ? 'Saving...' : (auth.isAdmin.value ? 'Save' : (entityPendingProposal ? 'Update Proposal' : 'Submit Proposal')) }}</button>
              <button class="secondary-button" type="button" :disabled="saving" @click="cancelEdit">Cancel</button>
            </div>
            <p v-if="saveError" class="status-card error" role="alert">{{ saveError }}</p>
          </form>
          <p v-else><LinkifiedText :text="article.body" /></p>
          <LastEditedStamp :by="article.last_edited_by" :at="article.last_edited_at" />
        </div>
      </details>
      </CollapseSection>

      <fieldset class="related-edit-lock" :disabled="isEditing">
      <p v-if="directionError" class="status-card error" role="alert">{{ directionError }}</p>
      <template v-for="group in relatedSectionGroups" :key="group.key">
      <CollapseSection
        v-for="[relatedRoute, records] in group.sections"
        :key="relatedRoute"
        :ref="(instance) => group.key === 'outgoing' && setCollapseSectionRef(relatedRoute, instance)"
        class="article-section detail-article-section related-entity-section"
        :title="`Related ${titleCaseLabel(relatedEntityLabel(relatedRoute))}${group.key === 'incoming' ? ' (Incoming)' : ''}`"
        :count="records.length"
        :initially-open="true"
      >
        <template v-if="auth.isAdmin.value && group.key === 'outgoing'" #header-actions>
          <button
            type="button"
            class="related-section-add-button"
            :aria-label="`${openAddFormRoute === relatedRoute ? 'Cancel adding' : 'Add related'} ${relatedEntityLabel(relatedRoute)}`"
            :title="`${openAddFormRoute === relatedRoute ? 'Cancel adding' : 'Add related'} ${relatedEntityLabel(relatedRoute)}`"
            :aria-expanded="openAddFormRoute === relatedRoute"
            :disabled="directionSavingKey !== null"
            @click="toggleAddForm(relatedRoute)"
          >
            +
          </button>
        </template>

        <div>
          <AddRelatedEntityForm
            v-if="group.key === 'outgoing' && openAddFormRoute === relatedRoute"
            :entity-route="entityRoute"
            :id="id"
            :options="relationSchemaForRoute(relatedRoute)"
            :default-related-route="relatedRoute"
            @created="onRelationCreated"
            @cancel="openAddFormRoute = null"
          />

          <article v-for="(record, index) in records" :key="recordKey(group.key, relatedRoute, record, index)" class="related-record">
            <div
              class="section-heading-row related-record-heading"
              :class="{ 'is-collapsible': !record.locked && !isEditing }"
              @click="toggleRecordFromHeading($event, record, recordKey(group.key, relatedRoute, record, index))"
            >
              <div class="inline-edit-heading">
                <h4>
                  <button
                    v-if="!record.locked"
                    type="button"
                    class="record-collapse-toggle"
                    :class="{ 'is-expanded': !isRecordCollapsed(recordKey(group.key, relatedRoute, record, index)) }"
                    :aria-expanded="!isRecordCollapsed(recordKey(group.key, relatedRoute, record, index))"
                    :aria-label="isRecordCollapsed(recordKey(group.key, relatedRoute, record, index)) ? 'Expand details' : 'Collapse details'"
                    @click="toggleRecordCollapse(recordKey(group.key, relatedRoute, record, index))"
                  >
                    ▸
                  </button>
                  <RouterLink
                    v-if="relatedRecordId(record)"
                    :to="{
                      name: 'entity-detail',
                      params: { entityRoute: relatedRoute, id: relatedRecordId(record) },
                    }"
                  >
                    {{ relatedRecordLabel(record) }}
                  </RouterLink>
                  <template v-else>{{ relatedRecordLabel(record) }}</template>
                  <small v-if="relationHeading(relatedRoute, record, recordKey(group.key, relatedRoute, record, index))">
                    ({{ relationHeading(relatedRoute, record, recordKey(group.key, relatedRoute, record, index)) }})
                  </small>
                </h4>
                <EditButton
                  v-if="!record.locked && (isRelationshipKind(relatedRoute) || (isSimpleRelation(relatedRoute) && auth.isAdmin.value)) && canOpenRelationEdit(relatedRoute) && editingRelationKey !== recordKey(group.key, relatedRoute, record, index) && !pendingProposalOf(relationPayload(record))"
                  :label="`Edit ${relatedRecordLabel(record)} relation`"
                  :disabled="directionSavingKey !== null"
                  @click="startEditRelation(relatedRoute, record, recordKey(group.key, relatedRoute, record, index))"
                />
              </div>
              <div v-if="!record.locked" class="row-actions-end">
                <DirectionSelect
                  v-if="auth.isAdmin.value && !isHistoryKind(relatedRoute) && !findRelationSchema(relatedRoute)?.fields.find(field => field.name === 'visibility_direction')?.hidden && !pendingProposalOf(relationPayload(record))"
                  :direction="relationPayload(record).visibility_direction"
                  :anchor-member-index="relationAnchor(relatedRoute, relationPayload(record))"
                  :subject="relatedRecordLabel(record)"
                  :disabled="directionDisabled"
                  :saving="directionSavingKey === recordKey(group.key, relatedRoute, record, index)"
                  @change="changeRelationDirection(relatedRoute, record, relationPayload(record), recordKey(group.key, relatedRoute, record, index), false, $event)"
                />
                <button
                  v-if="auth.isAdmin.value && !isHistoryKind(relatedRoute) && editingRelationKey !== recordKey(group.key, relatedRoute, record, index) && !pendingProposalOf(relationPayload(record))"
                  type="button"
                  class="danger-button"
                  :disabled="directionSavingKey !== null"
                  @click="confirmDeleteRelation(relatedRoute, record)"
                >
                  Delete
                </button>
              </div>
            </div>

            <ProposalBanner
              v-if="!record.locked && isRelationshipKind(relatedRoute) && pendingProposalOf(relationPayload(record))"
              :proposal="pendingProposalOf(relationPayload(record))!"
              :is-admin="auth.isAdmin.value"
              :is-author="isProposalAuthor(pendingProposalOf(relationPayload(record))!)"
              :busy="proposalActionBusy || directionSavingKey !== null"
              :error-message="proposalActionError"
              @accept="acceptPendingProposal(pendingProposalOf(relationPayload(record))!)"
              @reject="rejectPendingProposal(pendingProposalOf(relationPayload(record))!)"
              @revoke="revokePendingProposal(pendingProposalOf(relationPayload(record))!)"
            />

            <p v-if="record.locked" class="status-card">Locked</p>
            <div
              v-if="auth.isAdmin.value && !record.locked && isHistoryKind(relatedRoute) && isRecordCollapsed(recordKey(group.key, relatedRoute, record, index))"
              class="history-direction-controls"
            >
              <div v-for="historyEntry in historyDisplayPayload(record)" :key="historyKey(recordKey(group.key, relatedRoute, record, index), relatedRoute, historyEntry)" class="history-direction-row">
                <span>{{ historyEntryLabel(relatedRoute, historyEntry) }}</span>
                <DirectionSelect
                  v-if="!pendingProposalOf(historyEntry)"
                  :direction="historyEntry.visibility_direction"
                  :anchor-member-index="relationAnchor(relatedRoute, historyEntry)"
                  :subject="`${relatedRecordLabel(record)}, ${historyEntryLabel(relatedRoute, historyEntry)}`"
                  :disabled="directionDisabled"
                  :saving="directionSavingKey === historyKey(recordKey(group.key, relatedRoute, record, index), relatedRoute, historyEntry)"
                  @change="changeRelationDirection(relatedRoute, record, historyEntry, historyKey(recordKey(group.key, relatedRoute, record, index), relatedRoute, historyEntry), true, $event)"
                />
              </div>
            </div>
            <div
              v-if="!record.locked && !isRecordCollapsed(recordKey(group.key, relatedRoute, record, index))"
            >
            <p
              v-if="isSimpleRelation(relatedRoute) && simpleRelationDescription(relatedRoute, record)"
              class="entity-short-description"
            >
              <LinkifiedText :text="simpleRelationDescription(relatedRoute, record)" />
            </p>
            <form
              v-if="editingRelationKey === recordKey(group.key, relatedRoute, record, index)"
              class="entity-form"
              @submit.prevent="saveEditRelation(relatedRoute, record)"
            >
              <FieldList
                v-if="Object.keys(primaryFieldValues(relatedRoute, relationPayload(record))).length > 0"
                :data="primaryFieldValues(relatedRoute, relationPayload(record))"
              />

              <div
                v-for="field in fieldsForRole(relationSchemaForRoute(relatedRoute)[0]?.fields ?? [])"
                :key="field.name"
                class="form-row"
              >
                <label v-if="field.type !== 'loreDate'" :for="`edit-relation-${group.key}-${relatedRoute}-${index}-${field.name}`">
                  {{ field.label || prettyFieldName(field.name) }}
                  <span v-if="field.required" class="required-marker" aria-hidden="true">*</span>
                </label>

                <input
                  v-if="field.type === 'boolean'"
                  :id="`edit-relation-${group.key}-${relatedRoute}-${index}-${field.name}`"
                  v-model="relationEditValues[field.name]"
                  type="checkbox"
                />
                <SearchableSelect
                  v-else-if="field.enum"
                  :id="`edit-relation-${group.key}-${relatedRoute}-${index}-${field.name}`"
                  v-model="relationEditValues[field.name]"
                  :options="field.name === 'visibility_direction' ? directionOptions(relationAnchor(relatedRoute, relationPayload(record))) : [
                    ...(field.required ? [] : [{ value: '', label: `No ${prettyFieldName(field.name).toLowerCase()}` }]),
                    ...field.enum.map((value) => ({ value, label: prettyEnumValue(value) })),
                  ]"
                  :required="field.required"
                />
                <input
                  v-else-if="field.type === 'number'"
                  :id="`edit-relation-${group.key}-${relatedRoute}-${index}-${field.name}`"
                  v-model="relationEditValues[field.name]"
                  type="number"
                  :step="field.integer ? 1 : 'any'"
                  :min="field.min"
                  :required="field.required"
                />
                <textarea
                  v-else-if="isLongTextField(field)"
                  :id="`edit-relation-${group.key}-${relatedRoute}-${index}-${field.name}`"
                  v-model="relationEditValues[field.name]"
                  rows="4"
                  :required="field.required"
                ></textarea>
                <LoreDateInput
                  v-else-if="field.type === 'loreDate'"
                  v-model="relationEditValues[field.name]"
                  :label="field.label || prettyFieldName(field.name)"
                  :required="field.required"
                />
                <RealDateInput
                  v-else-if="field.type === 'realDate'"
                  v-model="relationEditValues[field.name]"
                  :required="field.required"
                />
                <input
                  v-else
                  :id="`edit-relation-${group.key}-${relatedRoute}-${index}-${field.name}`"
                  v-model="relationEditValues[field.name]"
                  type="text"
                  :required="field.required"
                />
              </div>

              <div class="form-actions">
                <button class="primary-button" type="submit" :disabled="relationEditSaving">
                  {{ relationEditSaving ? (auth.isAdmin.value ? 'Saving...' : 'Submitting...') : (auth.isAdmin.value ? 'Save' : 'Submit Proposal') }}
                </button>
                <button
                  class="secondary-button"
                  type="button"
                  :disabled="relationEditSaving"
                  @click="cancelEditRelation"
                >
                  Cancel
                </button>
              </div>

              <p v-if="relationEditError" class="status-card error">{{ relationEditError }}</p>
            </form>

            <template v-else-if="showRelationMetadata(record)">
              <div class="entity-overview">
                <FieldList
                  v-if="Object.keys(factsData(relationDisplayPayloadForView(recordKey(group.key, relatedRoute, record, index), record), relationSchemaForRoute(relatedRoute)[0]?.fields, relationHeadingField(relatedRoute))).length > 0"
                  class="entity-facts"
                  :data="factsData(relationDisplayPayloadForView(recordKey(group.key, relatedRoute, record, index), record), relationSchemaForRoute(relatedRoute)[0]?.fields, relationHeadingField(relatedRoute))"
                  :fields="factsFields(relationSchemaForRoute(relatedRoute)[0]?.fields)"
                />
                <div
                  v-if="expositoryFieldEntries(relationDisplayPayloadForView(recordKey(group.key, relatedRoute, record, index), record), relationSchemaForRoute(relatedRoute)[0]?.fields).length > 0"
                  class="entity-long-description"
                >
                  <template
                    v-for="field in expositoryFieldEntries(relationDisplayPayloadForView(recordKey(group.key, relatedRoute, record, index), record), relationSchemaForRoute(relatedRoute)[0]?.fields)"
                    :key="field.name"
                  >
                    <h4 v-if="field.name !== 'short_description'">{{ field.label || prettyFieldName(field.name) }}</h4>
                    <p><LinkifiedText :text="field.value" /></p>
                  </template>
                </div>
              </div>
            </template>

            <ProposalViewToggle
              v-if="pendingProposalOf(relationPayload(record))"
              :model-value="getViewMode(recordKey(group.key, relatedRoute, record, index))"
              @update:model-value="(mode) => setViewMode(recordKey(group.key, relatedRoute, record, index), mode)"
            />
            <RelationTimeline
              v-if="findRelationSchema(relatedRoute)?.timeline"
              :entity-route="entityRoute"
              :entity-id="id"
              :related-route="relatedRoute"
              :related-id="relatedRecordId(record)"
              :anchor-member-index="relatedRoute === entityRoute ? relationAnchor(relatedRoute, relationPayload(record)) : undefined"
              :timeline="relationDisplayPayloadForView(recordKey(group.key, relatedRoute, record, index), record).timeline"
              :date-system="dateSystem"
              :editable="auth.isAuthenticated.value && !pendingProposalOf(relationPayload(record))"
              :is-admin="auth.isAdmin.value"
              @updated="loadDetail({ silent: true })"
            />

            <template v-if="historyDisplayPayload(record).length > 0">
              <p class="meta-title">History records</p>
              <article
                v-for="(historyEntry, historyIndex) in historyDisplayPayload(record)"
                :key="historyKey(recordKey(group.key, relatedRoute, record, index), relatedRoute, historyEntry)"
                class="history-record"
              >
                <form
                  v-if="editingHistoryKey === historyKey(recordKey(group.key, relatedRoute, record, index), relatedRoute, historyEntry)"
                  class="entity-form"
                  @submit.prevent="saveEditHistory(relatedRoute, record)"
                >
                  <FieldList
                    v-if="Object.keys(primaryFieldValues(relatedRoute, historyEntry)).length > 0"
                    :data="primaryFieldValues(relatedRoute, historyEntry)"
                  />

                  <div
                    v-for="field in fieldsForRole(relationSchemaForRoute(relatedRoute)[0]?.fields ?? [])"
                    :key="field.name"
                    class="form-row"
                  >
                    <label v-if="field.type !== 'loreDate'" :for="`edit-history-${group.key}-${relatedRoute}-${index}-${historyIndex}-${field.name}`">
                      {{ field.label || prettyFieldName(field.name) }}
                      <span v-if="field.required" class="required-marker" aria-hidden="true">*</span>
                    </label>

                    <input
                      v-if="field.type === 'boolean'"
                      :id="`edit-history-${group.key}-${relatedRoute}-${index}-${historyIndex}-${field.name}`"
                      v-model="historyEditValues[field.name]"
                      type="checkbox"
                    />
                    <SearchableSelect
                      v-else-if="field.enum"
                      :id="`edit-history-${group.key}-${relatedRoute}-${index}-${historyIndex}-${field.name}`"
                      v-model="historyEditValues[field.name]"
                      :options="field.name === 'visibility_direction' ? directionOptions(relationAnchor(relatedRoute, historyEntry)) : [
                        ...(field.required ? [] : [{ value: '', label: `No ${prettyFieldName(field.name).toLowerCase()}` }]),
                        ...field.enum.map((value) => ({ value, label: prettyEnumValue(value) })),
                      ]"
                      :required="field.required"
                    />
                    <input
                      v-else-if="field.type === 'number'"
                      :id="`edit-history-${group.key}-${relatedRoute}-${index}-${historyIndex}-${field.name}`"
                      v-model="historyEditValues[field.name]"
                      type="number"
                      step="any"
                      :required="field.required"
                    />
                    <textarea
                      v-else-if="isLongTextField(field)"
                      :id="`edit-history-${group.key}-${relatedRoute}-${index}-${historyIndex}-${field.name}`"
                      v-model="historyEditValues[field.name]"
                      rows="4"
                      :required="field.required"
                    ></textarea>
                    <LoreDateInput
                      v-else-if="field.type === 'loreDate'"
                      v-model="historyEditValues[field.name]"
                      :label="field.label || prettyFieldName(field.name)"
                      :required="field.required"
                    />
                    <RealDateInput
                      v-else-if="field.type === 'realDate'"
                      v-model="historyEditValues[field.name]"
                      :required="field.required"
                    />
                    <input
                      v-else
                      :id="`edit-history-${group.key}-${relatedRoute}-${index}-${historyIndex}-${field.name}`"
                      v-model="historyEditValues[field.name]"
                      type="text"
                      :required="field.required"
                    />
                  </div>

                  <div class="form-actions">
                    <button class="primary-button" type="submit" :disabled="historyEditSaving">
                      {{ historyEditSaving ? (auth.isAdmin.value ? 'Saving...' : 'Submitting...') : (auth.isAdmin.value ? 'Save' : 'Submit Proposal') }}
                    </button>
                    <button
                      class="secondary-button"
                      type="button"
                      :disabled="historyEditSaving"
                      @click="cancelEditHistory"
                    >
                      Cancel
                    </button>
                  </div>

                  <p v-if="historyEditError" class="status-card error">{{ historyEditError }}</p>
                </form>

                <div v-else class="entity-overview">
                  <ProposalBanner
                    v-if="pendingProposalOf(historyEntry)"
                    :proposal="pendingProposalOf(historyEntry)!"
                    :is-admin="auth.isAdmin.value"
                    :is-author="isProposalAuthor(pendingProposalOf(historyEntry)!)"
                    :busy="proposalActionBusy || directionSavingKey !== null"
                    :error-message="proposalActionError"
                    @accept="acceptPendingProposal(pendingProposalOf(historyEntry)!)"
                    @reject="rejectPendingProposal(pendingProposalOf(historyEntry)!)"
                    @revoke="revokePendingProposal(pendingProposalOf(historyEntry)!)"
                  />
                  <div
                    v-if="canOpenRelationEdit(relatedRoute) && !pendingProposalOf(historyEntry)"
                    class="history-record-actions"
                  >
                    <button
                      type="button"
                      class="secondary-button"
                      :disabled="directionSavingKey !== null"
                      @click="
                        startEditHistory(relatedRoute, recordKey(group.key, relatedRoute, record, index), historyEntry, historyKey(recordKey(group.key, relatedRoute, record, index), relatedRoute, historyEntry))
                      "
                    >
                      Edit
                    </button>
                    <DirectionSelect
                      v-if="auth.isAdmin.value"
                      :direction="historyEntry.visibility_direction"
                      :anchor-member-index="relationAnchor(relatedRoute, historyEntry)"
                      :subject="`${relatedRecordLabel(record)}, ${historyEntryLabel(relatedRoute, historyEntry)}`"
                      :disabled="directionDisabled"
                      :saving="directionSavingKey === historyKey(recordKey(group.key, relatedRoute, record, index), relatedRoute, historyEntry)"
                      @change="changeRelationDirection(relatedRoute, record, historyEntry, historyKey(recordKey(group.key, relatedRoute, record, index), relatedRoute, historyEntry), true, $event)"
                    />
                    <button
                      v-if="auth.isAdmin.value"
                      type="button"
                      class="danger-button"
                      :disabled="directionSavingKey !== null"
                      @click="confirmDeleteHistoryEntry(relatedRoute, record, historyEntry)"
                    >
                      Delete
                    </button>
                  </div>
                  <FieldList
                    v-if="Object.keys(factsData(historyEntryForView(historyKey(recordKey(group.key, relatedRoute, record, index), relatedRoute, historyEntry), historyEntry), relationSchemaForRoute(relatedRoute)[0]?.fields)).length > 0"
                    class="entity-facts"
                    :data="factsData(historyEntryForView(historyKey(recordKey(group.key, relatedRoute, record, index), relatedRoute, historyEntry), historyEntry), relationSchemaForRoute(relatedRoute)[0]?.fields)"
                    :fields="factsFields(relationSchemaForRoute(relatedRoute)[0]?.fields)"
                  />
                  <div
                    v-if="expositoryFieldEntries(historyEntryForView(historyKey(recordKey(group.key, relatedRoute, record, index), relatedRoute, historyEntry), historyEntry), relationSchemaForRoute(relatedRoute)[0]?.fields).length > 0"
                    class="entity-long-description"
                  >
                    <template
                      v-for="field in expositoryFieldEntries(historyEntryForView(historyKey(recordKey(group.key, relatedRoute, record, index), relatedRoute, historyEntry), historyEntry), relationSchemaForRoute(relatedRoute)[0]?.fields)"
                      :key="field.name"
                    >
                      <h4 v-if="field.name !== 'short_description'">{{ field.label || prettyFieldName(field.name) }}</h4>
                      <p><LinkifiedText :text="field.value" /></p>
                    </template>
                  </div>
                  <ProposalViewToggle
                    v-if="pendingProposalOf(historyEntry)"
                    :model-value="getViewMode(historyKey(recordKey(group.key, relatedRoute, record, index), relatedRoute, historyEntry))"
                    @update:model-value="(mode) => setViewMode(historyKey(recordKey(group.key, relatedRoute, record, index), relatedRoute, historyEntry), mode)"
                  />
                  <LastEditedStamp :by="(historyEntry as any).last_edited_by" :at="(historyEntry as any).last_edited_at" />
                </div>
              </article>
            </template>


            <p
              v-if="
                !isSimpleRelation(relatedRoute) &&
                !showRelationMetadata(record) &&
                historyDisplayPayload(record).length === 0
              "
              class="article-note"
            >
              No relationship metadata or history records for this entry.
            </p>
            <LastEditedStamp
              v-if="!isHistoryKind(relatedRoute)"
              :by="(relationPayload(record) as any).last_edited_by"
              :at="(relationPayload(record) as any).last_edited_at"
            />
            </div>
          </article>
        </div>
      </CollapseSection>

      </template>
      <button
        v-if="auth.isAdmin.value && missingRelationSections.length > 0 && !showingNewRelatedPicker"
        type="button"
        class="secondary-button article-section"
        :disabled="directionSavingKey !== null"
        @click="showingNewRelatedPicker = true"
      >
        New Related Entity
      </button>

      <section v-if="auth.isAdmin.value && missingRelationSections.length > 0 && showingNewRelatedPicker" class="article-section">
        <AddRelatedEntityForm
          :entity-route="entityRoute"
          :id="id"
          :options="missingRelationSections"
          @created="onRelationCreated"
          @cancel="showingNewRelatedPicker = false"
        />
      </section>
      </fieldset>
        </div>
        </div>
      </section>
      </template>
    </article>

    <ConfirmModal
      :open="deleteModalOpen"
      title="Confirm delete"
      :message="deleteModalMessage"
      :busy="deleteModalBusy"
      :error-message="deleteModalError"
      @confirm="confirmDeleteConfirm"
      @cancel="cancelDeleteConfirm"
    />
  </section>
</template>

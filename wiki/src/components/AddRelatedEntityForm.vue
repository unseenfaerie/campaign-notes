<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ApiError } from '../services/apiClient'
import { createRelation, listEntities, type DomainEntity } from '../services/domainService'
import type { EntityFieldSchema, RelationFormSchema } from '../services/metaService'
import LoreDateInput from './LoreDateInput.vue'
import RealDateInput from './RealDateInput.vue'
import SearchableSelect from './SearchableSelect.vue'
import { directionOptions } from '../utils/relationDirection'

const props = defineProps<{
  entityRoute: string
  id: string
  options: RelationFormSchema[]
  defaultRelatedRoute?: string
}>()

const emit = defineEmits<{
  created: []
  cancel: []
}>()

const loadingTargets = ref(false)
const submitting = ref(false)
const errorMessage = ref('')
const targets = ref<DomainEntity[]>([])
const selectedRelatedRoute = ref(
  props.defaultRelatedRoute && props.options.some((option) => option.relatedRoute === props.defaultRelatedRoute)
    ? props.defaultRelatedRoute
    : ''
)
const selectedTargetId = ref('')
const roleAnchor = ref('0')
const formValues = ref<Record<string, any>>({})

const selectedSchema = computed(() =>
  props.options.find((option) => option.relatedRoute === selectedRelatedRoute.value)
)
const isContainment = computed(() => selectedSchema.value?.relationName === 'PlaceContainment')
const isEventSequence = computed(() => selectedSchema.value?.relationName === 'EventSequence')
const hasSemanticRoles = computed(() => isContainment.value || isEventSequence.value)
const selectedAnchor = computed(() => hasSemanticRoles.value ? Number(roleAnchor.value) : (selectedSchema.value?.anchorMemberIndex ?? 0))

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

function relatedEntityLabel(): string {
  return selectedSchema.value?.relatedEntityLabel ?? selectedRelatedRoute.value
}

function targetLabel(target: DomainEntity): string {
  if (typeof target.name === 'string' && target.name.trim()) {
    return target.name
  }

  if (typeof target.alias === 'string' && target.alias.trim()) {
    return target.alias
  }

  return String(target.id ?? '')
}

async function loadTargets() {
  const schema = selectedSchema.value
  selectedTargetId.value = ''
  targets.value = []

  if (!schema) {
    return
  }

  loadingTargets.value = true
  errorMessage.value = ''

  try {
    const candidates = await listEntities(schema.relatedEntityRoute)
    targets.value = candidates.filter((candidate) => {
      if (schema.relatedEntityRoute !== props.entityRoute) {
        return true
      }
      return String(candidate.id) !== props.id
    })
  } catch (error) {
    if (error instanceof ApiError) {
      errorMessage.value = error.message
    } else {
      errorMessage.value = 'Could not load related entity options.'
    }
  } finally {
    loadingTargets.value = false
  }
}

function resetFormValues() {
  const initialValues: Record<string, any> = {}
  for (const field of selectedSchema.value?.fields.filter(field => !field.hidden) ?? []) {
    initialValues[field.name] = field.name === 'visibility_direction'
      ? directionOptions(selectedAnchor.value)[0]!.value
      : field.type === 'boolean' ? false : ''
  }
  formValues.value = initialValues
}

function buildPayload(): Record<string, unknown> {
  const payload: Record<string, unknown> = {}

  for (const field of selectedSchema.value?.fields.filter(field => !field.hidden) ?? []) {
    const rawValue = formValues.value[field.name]

    if (field.type === 'boolean') {
      if (rawValue === true || field.required) {
        payload[field.name] = rawValue === true
      }
      continue
    }

    if (field.type === 'number') {
      if (rawValue === '' || rawValue === null || rawValue === undefined) {
        if (field.required) {
          throw new Error(`${prettyFieldName(field.name)} is required.`)
        }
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
      continue
    }

    payload[field.name] = text
  }

  return payload
}

async function submit() {
  errorMessage.value = ''

  if (!selectedSchema.value) {
    errorMessage.value = 'Choose a relation type.'
    return
  }

  if (!selectedTargetId.value) {
    errorMessage.value = 'Choose an entity to relate.'
    return
  }

  submitting.value = true

  try {
    const payload = buildPayload()
    await createRelation(props.entityRoute, props.id, selectedSchema.value.relatedRoute, {
      id: selectedTargetId.value,
      ...payload,
    }, hasSemanticRoles.value ? { anchorMemberIndex: selectedAnchor.value } : undefined)
    emit('created')
  } catch (error) {
    if (error instanceof ApiError || error instanceof Error) {
      errorMessage.value = error.message
    } else {
      errorMessage.value = 'Could not create the relation.'
    }
  } finally {
    submitting.value = false
  }
}

watch(selectedRelatedRoute, () => {
  roleAnchor.value = '0'
  resetFormValues()
  loadTargets()
}, { immediate: true })
watch(roleAnchor, resetFormValues)
</script>

<template>
  <form class="entity-form add-relation-form" @submit.prevent="submit">
    <div class="form-row">
      <label for="add-relation-type">Relation type</label>
      <SearchableSelect
        id="add-relation-type"
        v-model="selectedRelatedRoute"
        :options="options.map((option) => ({ value: option.relatedRoute, label: option.relatedEntityLabel }))"
        placeholder="Select one"
      />
    </div>

    <template v-if="selectedSchema">
      <div v-if="hasSemanticRoles" class="form-row">
        <label for="relation-role">Relationship</label>
        <select id="relation-role" v-model="roleAnchor">
          <template v-if="isContainment">
            <option value="0">This place is within the selected place</option>
            <option value="1">The selected place is within this place</option>
          </template>
          <template v-else>
            <option value="0">This event is before the selected event</option>
            <option value="1">This event is after the selected event</option>
          </template>
        </select>
      </div>
      <div class="form-row">
        <label for="add-relation-target">{{ relatedEntityLabel() }}</label>
        <SearchableSelect
          id="add-relation-target"
          v-model="selectedTargetId"
          :options="targets.map((target) => ({ value: String(target.id), label: targetLabel(target) }))"
          :disabled="loadingTargets"
          :placeholder="loadingTargets ? 'Loading...' : 'Select one'"
        />
      </div>

      <div v-for="field in selectedSchema.fields.filter(field => !field.hidden)" :key="field.name" class="form-row">
        <label v-if="field.type !== 'loreDate'" :for="`add-relation-field-${field.name}`">
          {{ prettyFieldName(field.name) }}
          <span v-if="field.required" class="required-marker" aria-hidden="true">*</span>
        </label>

        <input
          v-if="field.type === 'boolean'"
          :id="`add-relation-field-${field.name}`"
          v-model="formValues[field.name]"
          type="checkbox"
        />
        <SearchableSelect
          v-else-if="field.enum"
          :id="`add-relation-field-${field.name}`"
          v-model="formValues[field.name]"
          :options="field.name === 'visibility_direction' ? directionOptions(selectedAnchor) : [
            ...(field.required ? [] : [{ value: '', label: `No ${prettyFieldName(field.name).toLowerCase()}` }]),
            ...field.enum.map((value) => ({ value, label: prettyEnumValue(value) })),
          ]"
          :required="field.required"
        />
        <input
          v-else-if="field.type === 'number'"
          :id="`add-relation-field-${field.name}`"
          v-model="formValues[field.name]"
          type="number"
          :step="field.integer ? 1 : 'any'"
          :min="field.min"
          :required="field.required"
        />
        <textarea
          v-else-if="isLongTextField(field)"
          :id="`add-relation-field-${field.name}`"
          v-model="formValues[field.name]"
          rows="4"
          :required="field.required"
        ></textarea>
        <LoreDateInput
          v-else-if="field.type === 'loreDate'"
          v-model="formValues[field.name]"
          :label="prettyFieldName(field.name)"
          :required="field.required"
        />
        <RealDateInput
          v-else-if="field.type === 'realDate'"
          v-model="formValues[field.name]"
          :required="field.required"
        />
        <input
          v-else
          :id="`add-relation-field-${field.name}`"
          v-model="formValues[field.name]"
          type="text"
          :required="field.required"
        />
      </div>

    </template>

    <div class="form-actions">
      <button v-if="selectedSchema" class="primary-button" type="submit" :disabled="submitting">
        {{ submitting ? 'Saving...' : 'Save' }}
      </button>
      <button class="secondary-button" type="button" :disabled="submitting" @click="emit('cancel')">Cancel</button>
    </div>

    <p v-if="errorMessage" class="status-card error">{{ errorMessage }}</p>
  </form>
</template>

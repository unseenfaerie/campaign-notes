import { requestJson } from './apiClient'

export type DomainEntity = Record<string, unknown> & { locked?: boolean }

export type EntityArticle = { id: string; title: string; body: string; is_private?: boolean; last_edited_by?: string | null; last_edited_at?: string | null }

export type PendingProposal = {
    id: number
    proposedChanges: Record<string, unknown>
    baseSnapshot: DomainEntity
    proposedById: string
    proposedByUsername: string
    proposedAt: string
}

export type ProposalTargetEntity = {
    entityRoute: string
    id: string
    label: string
}

export type PendingProposalInboxItem = PendingProposal & {
    target: {
        kind: 'entity' | 'relation'
        entities: ProposalTargetEntity[]
    }
}

export type EntityFullResponse = {
    entity: DomainEntity & { pendingProposal?: PendingProposal | null }
    related: Record<string, DomainEntity[]>
}

type RelationSelector = { key?: string; value?: string; anchorMemberIndex?: number }

function relationQuery(selector?: RelationSelector): string {
    const query = new URLSearchParams()
    if (selector?.key && selector.value !== undefined) query.set(selector.key, selector.value)
    if (selector?.anchorMemberIndex !== undefined) query.set('anchorMemberIndex', String(selector.anchorMemberIndex))
    const encoded = query.toString()
    return encoded ? `?${encoded}` : ''
}

export async function listEntities(entityRoute: string): Promise<DomainEntity[]> {
    return requestJson<DomainEntity[]>(`/${entityRoute}`)
}

export async function listPendingProposals(): Promise<PendingProposalInboxItem[]> {
    return requestJson<PendingProposalInboxItem[]>('/proposals')
}

export async function getEntityFull(entityRoute: string, id: string): Promise<EntityFullResponse> {
    return requestJson<EntityFullResponse>(`/${entityRoute}/${encodeURIComponent(id)}/full`)
}

export async function createEntity(entityRoute: string, data: DomainEntity): Promise<DomainEntity> {
    return requestJson<DomainEntity>(`/${entityRoute}`, { method: 'POST', body: data })
}

export async function updateEntity(entityRoute: string, id: string, data: DomainEntity): Promise<DomainEntity> {
    const response = await requestJson<{ updated: number; record: DomainEntity }>(
        `/${entityRoute}/${encodeURIComponent(id)}`,
        { method: 'PATCH', body: data }
    )
    return response.record
}

export async function updateEntityArticles(entityRoute: string, id: string, articles: EntityArticle[]): Promise<EntityArticle[]> {
    return requestJson<EntityArticle[]>(`/${entityRoute}/${encodeURIComponent(id)}/articles`, {
        method: 'PATCH',
        body: articles.map(({ id, title, body, is_private }) => ({ id, title, body, is_private: is_private ?? false })),
    })
}

export async function deleteEntity(entityRoute: string, id: string): Promise<void> {
    await requestJson<void>(`/${entityRoute}/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function createRelation(
    entityRoute: string,
    id: string,
    relatedRoute: string,
    data: DomainEntity,
    selector?: RelationSelector,
): Promise<DomainEntity> {
    return requestJson<DomainEntity>(
        `/${entityRoute}/${encodeURIComponent(id)}/${relatedRoute}${relationQuery(selector)}`,
        { method: 'POST', body: data }
    )
}

export async function updateRelation(
    entityRoute: string,
    id: string,
    relatedRoute: string,
    relatedId: string,
    data: DomainEntity,
    historySelector?: RelationSelector
): Promise<{ updated: number; record: DomainEntity }> {
    const query = relationQuery(historySelector)

    return requestJson<{ updated: number; record: DomainEntity }>(
        `/${entityRoute}/${encodeURIComponent(id)}/${relatedRoute}/${encodeURIComponent(relatedId)}${query}`,
        { method: 'PATCH', body: data }
    )
}

export async function deleteRelation(
    entityRoute: string,
    id: string,
    relatedRoute: string,
    relatedId: string,
    historySelector?: RelationSelector
): Promise<void> {
    const query = relationQuery(historySelector)

    await requestJson<void>(
        `/${entityRoute}/${encodeURIComponent(id)}/${relatedRoute}/${encodeURIComponent(relatedId)}${query}`,
        { method: 'DELETE' }
    )
}

export async function proposeEntityEdit(
    entityRoute: string,
    id: string,
    data: DomainEntity
): Promise<PendingProposal> {
    return requestJson<PendingProposal>(
        `/${entityRoute}/${encodeURIComponent(id)}/propose`,
        { method: 'POST', body: data }
    )
}

export async function amendEntityProposal(
    entityRoute: string,
    id: string,
    proposalId: number,
    changes: DomainEntity
): Promise<PendingProposal | null> {
    return requestJson<PendingProposal | null>(
        `/${entityRoute}/${encodeURIComponent(id)}/propose`,
        { method: 'PATCH', body: { proposalId, changes } }
    )
}

export async function proposeRelationEdit(
    entityRoute: string,
    id: string,
    relatedRoute: string,
    relatedId: string,
    data: DomainEntity,
    historySelector?: RelationSelector
): Promise<PendingProposal> {
    const query = relationQuery(historySelector)

    return requestJson<PendingProposal>(
        `/${entityRoute}/${encodeURIComponent(id)}/${relatedRoute}/${encodeURIComponent(relatedId)}/propose${query}`,
        { method: 'POST', body: data }
    )
}

export async function acceptProposal(proposalId: number): Promise<PendingProposal> {
    return requestJson<PendingProposal>(`/proposals/${proposalId}/accept`, { method: 'POST' })
}

export async function rejectProposal(proposalId: number, note?: string): Promise<PendingProposal> {
    return requestJson<PendingProposal>(`/proposals/${proposalId}/reject`, {
        method: 'POST',
        body: note ? { note } : undefined,
    })
}

export async function revokeProposal(proposalId: number): Promise<PendingProposal> {
    return requestJson<PendingProposal>(`/proposals/${proposalId}/revoke`, { method: 'POST' })
}

export type Alias = DomainEntity & { id: number; alias: string }

export async function getAliases(entityType: string, entityId: string): Promise<Alias[]> {
    const params = new URLSearchParams({
        entity_type: entityType,
        entity_id: entityId,
    })
    return requestJson<Alias[]>(`/aliases?${params.toString()}`)
}

export async function createAlias(
    entityType: string,
    entityId: string,
    alias: string,
    isPublic: boolean
): Promise<Alias> {
    return requestJson<Alias>('/aliases', {
        method: 'POST',
        body: {
            entity_type: entityType,
            entity_id: entityId,
            alias,
            is_public: isPublic,
        },
    })
}

export async function deleteAlias(id: string): Promise<void> {
    await requestJson<void>(`/aliases/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

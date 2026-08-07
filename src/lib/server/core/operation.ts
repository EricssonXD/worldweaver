export type OperationId = string;

export type OperationKind =
	| 'CREATE_SHARD'
	| 'START_SHARD'
	| 'DELETE_SHARD'
	| 'BACKUP'
	| 'RESTORE'
	| 'UPDATE_SHARD'
	| 'IMPORT_VERIFY'
	| 'IMPORT_APPLY';

export type OperationStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'interrupted';

export interface OperationRecord {
	id: OperationId;
	kind: OperationKind;
	shardId: string | null;
	shardType: string | null;
	shardSlug: string | null;
	status: OperationStatus;
	stage: string;
	message: string;
	detailsJson: string;
	errorCode: string | null;
	createdAt: string;
	startedAt: string | null;
	finishedAt: string | null;
}

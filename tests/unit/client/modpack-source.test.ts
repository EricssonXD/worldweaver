import { describe, expect, it } from 'bun:test';
import { isCurrentVersionsResponse, sourceKey } from '../../../src/lib/client/modpack-source';

const pasted = { platform: 'modrinth' as const, projectId: 'AANobbMI', projectSlug: 'pack' };

describe('isCurrentVersionsResponse', () => {
	it('accepts the selected source even when it is a different object (a $state proxy of the pasted source)', () => {
		expect(isCurrentVersionsResponse(1, 1, pasted, { ...pasted })).toBe(true);
	});

	it('rejects stale requests, cleared selections, and other sources', () => {
		expect(isCurrentVersionsResponse(1, 2, pasted, pasted)).toBe(false);
		expect(isCurrentVersionsResponse(1, 1, pasted, null)).toBe(false);
		expect(isCurrentVersionsResponse(1, 1, pasted, { ...pasted, platform: 'curseforge' })).toBe(false);
		expect(isCurrentVersionsResponse(1, 1, pasted, { ...pasted, projectId: 'other' })).toBe(false);
	});

	it('keys sources by platform and project', () => {
		expect(sourceKey(pasted)).toBe('modrinth:AANobbMI');
	});
});

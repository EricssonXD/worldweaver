import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('nginx HTTPS gateway configs', () => {
	for (const file of ['nginx.https.conf', 'nginx.dev.https.conf']) {
		it(`${file} streams SSE unbuffered and keeps idle streams open`, () => {
			const location = readFileSync(resolve(import.meta.dir, '../../..', file), 'utf8').split('location / {')[1];
			expect(location).toContain('\tproxy_buffering off;\n');
			expect(location).toContain('\tproxy_read_timeout 3600s;\n');
		});
	}
});

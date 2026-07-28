import { writeFileSync, renameSync, readFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';

export { existsSync };

export function writeJsonAtomic(filePath: string, data: unknown, mode = 0o640): void {
	const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
	const dir = dirname(filePath);
	if (!existsSync(dir)) {
		mkdirSync(dir, { recursive: true });
	}
	const content = JSON.stringify(data, null, 2) + '\n';
	writeFileSync(tmp, content, { mode, encoding: 'utf-8' });
	renameSync(tmp, filePath);
}

export function writeTextAtomic(filePath: string, content: string, mode = 0o640): void {
	const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
	const dir = dirname(filePath);
	if (!existsSync(dir)) {
		mkdirSync(dir, { recursive: true });
	}
	writeFileSync(tmp, content, { mode, encoding: 'utf-8' });
	renameSync(tmp, filePath);
}

export function moveAtomic(source: string, destination: string): void {
	renameSync(source, destination);
}

export function readJsonFile<T = unknown>(filePath: string): T {
	const content = readFileSync(filePath, 'utf-8');
	return JSON.parse(content) as T;
}

import { isModFilename } from './extra-mods';

// A Forge dedicated server dies with NoClassDefFoundError when a jar in mods/ touches client-only classes.
const LOAD_FAILURE = /LoadingFailedException|has failed to load correctly|Loading errors encountered/;
const CLIENT_ERROR = /(?:NoClassDefFoundError|ClassNotFoundException):\s*(?:net[/.]minecraft[/.]client[/.]|com[/.]mojang[/.]blaze3d[/.]|com[/.]mojang[/.]realmsclient[/.])/;
const FRAME_JAR = /^\s*at\s+(\S+)\(.*~\[([^\s\]%!]+?\.jar)/;
const SYSTEM_FRAME = /^(?:java|jdk|sun|cpw|net\.minecraftforge)\./;
// Loader/game jars are never the culprit; library jars are filtered later by requiring the file in mods/.
const LOADER_JAR = /^(?:forge|fmlcore|fmlloader|javafmllanguage|lowcodelanguage|mclanguage|bootstraplauncher|securejarhandler|modlauncher|eventbus)-\d|^(?:minecraft|client|server)-(?:\d|extra|srg|slim)/i;
const MAX_CANDIDATES = 8;

/** Jar names that go into comma-separated env values: no whitespace, quotes, commas or globs. */
export function isSafeExcludedJar(value: unknown): value is string {
	return isModFilename(value) && /^[A-Za-z0-9][A-Za-z0-9._+-]*\.jar$/.test(value);
}

/** Distinct mod jars named by the stack trace of the last client-class load error, in trace order. */
export function findClientCrashJars(log: string): string[] {
	const lines = log.split(/\r?\n/);
	if (!LOAD_FAILURE.test(log)) return [];
	// Real Forge logs print the culprit's stack trace when the mod fails, then a LoadingFailedException summary
	// (fmlcore frames only) much later. So try client-class errors newest first and keep the first with mod frames.
	// Retries restart with fresh logs, so older runs are not in the log.
	for (let i = lines.length - 1; i >= 0; i--) {
		if (!CLIENT_ERROR.test(lines[i])) continue;
		const found = framesAfter(lines, i);
		if (found.length) return found;
	}
	return [];
}

function framesAfter(lines: string[], start: number): string[] {
	const found: string[] = [];
	let seenFrame = false;
	for (const line of lines.slice(start + 1, start + 120)) {
		const frame = FRAME_JAR.exec(line);
		if (!frame) {
			if (/^\s*at\s/.test(line) || /^\s*Caused by:|^\s*\.\.\. \d+ more/.test(line)) { seenFrame = true; continue; }
			// A few header lines may sit between the error and its first frame; after frames, any other line ends the trace.
			if (seenFrame) break;
			continue;
		}
		seenFrame = true;
		const [, rawMethod, jar] = frame;
		const method = rawMethod.replace(/^[^/]*\//, ''); // "java.base/java.lang.Class" -> "java.lang.Class"
		if (SYSTEM_FRAME.test(method) || LOADER_JAR.test(jar) || !isSafeExcludedJar(jar) || found.includes(jar)) continue;
		found.push(jar);
		if (found.length >= MAX_CANDIDATES) break;
	}
	return found;
}

export function findClientCrashJar(log: string): string | null {
	return findClientCrashJars(log)[0] ?? null;
}

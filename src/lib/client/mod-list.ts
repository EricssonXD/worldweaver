/** Splits a mod jar name into a readable name and its version suffix: "fabric-api-0.100.1+1.21.jar" → "fabric api", "0.100.1+1.21". */
export function splitModFilename(filename: string): { name: string; version: string } {
	const base = filename.replace(/\.jar$/i, '');
	const match = /[-_+ ]v?\d/.exec(base);
	const name = (match ? base.slice(0, match.index) : base).replace(/[-_]+/g, ' ').trim();
	return { name: name || base, version: match ? base.slice(match.index + 1) : '' };
}

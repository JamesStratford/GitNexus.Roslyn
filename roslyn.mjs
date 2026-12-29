// Local preload for GitNexus 1.6.12. Install alongside the published Callers.dll.
// All graph writes go through the analyzer, before communities and processes.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isMainThread } from 'node:worker_threads';

const here = dirname(fileURLToPath(import.meta.url));
const key = (file, name) => file + '\0' + name;

export function supplement(graph, facts) {
	const methods = new Map();
	const existing = new Set();
	graph.forEachNode(node => {
		if (node.label !== 'Method') return;
		const { filePath, name, startLine } = node.properties;
		if (!filePath?.endsWith('.cs')) return;
		const id = key(filePath, name);
		if (!methods.has(id)) methods.set(id, []);
		methods.get(id).push({ id: node.id, line: startLine + 1 });
	});
	graph.forEachRelationshipFields((from, to, type) => {
		if (type === 'CALLS') existing.add(key(from, to));
	});
	const ids = facts.declarations.map(({path, name, start, line}) => {
		const nodes = methods.get(key(path, name)) ?? [];
		const matches = nodes.filter(n => n.line >= start && n.line <= line);
		return matches.length === 1 ? matches[0].id : null;
	});
	// Distinct compiler declarations must not alias one collapsed graph node.
	const unique = new Set(), ambiguous = new Set();
	for (const id of ids) {
		if (unique.has(id)) ambiguous.add(id);
		unique.add(id);
	}
	let added = 0;
	for (const [from, to, line, col, endLine, endCol] of facts.calls) {
		const sourceId = ids[from], targetId = ids[to];
		if (!sourceId || !targetId || ambiguous.has(sourceId) || ambiguous.has(targetId)) continue;
		const pair = key(sourceId, targetId);
		if (existing.has(pair)) continue;
		graph.addRelationship({
			id: 'rel:CALLS:' + sourceId + '->' + targetId + ':' + [line, col, endLine, endCol].join(':'),
			type: 'CALLS', sourceId, targetId, confidence: 1, reason: 'roslyn-invocation'
		});
		existing.add(pair);
		added++;
	}
	return added;
}

if (isMainThread && process.argv[2] === 'analyze' && process.env.GITNEXUS_ROSLYN_ROOT &&
	resolve(process.cwd()) === resolve(process.env.GITNEXUS_ROSLYN_ROOT)) {
	const dist = resolve(dirname(process.argv[1]), '..');
	const pkg = JSON.parse(readFileSync(join(dist, '..', 'package.json'), 'utf8'));
	if (pkg.name !== 'gitnexus' || pkg.version !== '1.6.12') {
		console.error('[callers] Unsupported analyzer version. Using native GitNexus only.');
	} else {
		const phases = join(dist, 'core', 'ingestion', 'pipeline-phases', 'index.js');
		const { scopeResolutionPhase } = await import(pathToFileURL(phases));
		const original = scopeResolutionPhase.execute;
		scopeResolutionPhase.execute = async function(ctx, deps) {
			const output = await original.call(this, ctx, deps);
			if (resolve(ctx.repoPath) !== resolve(process.env.GITNEXUS_ROSLYN_ROOT)) return output;
			let facts;
			try {
				// Resolve dotnet from the trusted installation directory and PATH, outside the checkout.
				const json = execFileSync('dotnet', [join(here, 'Callers.dll'), ctx.repoPath], {
					cwd: here, windowsHide: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 180000
				});
				facts = JSON.parse(json);
			} catch (error) {
				console.error('[callers] Compiler unavailable. Using native GitNexus only.', error.code ?? error.name);
				return output;
			}
			const added = supplement(ctx.graph, facts);
			console.error('[callers] Roslyn added ' + added + ' C# caller pairs');
			return output;
		};
	}
}

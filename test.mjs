import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
// Test the exact published pair that will run inside the analyzer.
const root = fileURLToPath(new URL('.', import.meta.url));
execFileSync('dotnet', ['publish', 'Callers.csproj', '-c', 'Release', '-o', 'artifacts/adapter'],
	{cwd: root, stdio: 'inherit'});
const { supplement } = await import('./artifacts/adapter/roslyn.mjs');
const dll = join(root, 'artifacts', 'adapter', 'Callers.dll');

const fixture = mkdtempSync(join(tmpdir(), 'callers-'));
try {
	mkdirSync(join(fixture, 'Code'));
	writeFileSync(join(fixture, 'Code', 'Jobs.cs'), [
		'using System.Collections.Generic;',
		'partial class Jobs {',
		'  List<int> hands = new();',
		'  void Assign() { var h = hands; Open(h.Count); Open(h.Count); Help(); Unknown(); }',
		'  void Open(int count) {}',
		'  void Open(string name) {}',
		'  void Ambiguous() { Open(default); }',
		'}'
	].join('\n'));
	writeFileSync(join(fixture, 'Code', 'Helper.cs'), 'partial class Jobs { public void Help() {} }');
	const facts = JSON.parse(execFileSync('dotnet', [dll, fixture], { encoding: 'utf8' }));
	const nodes = facts.declarations.map(({path, name, line}) => ({
		id: name + line, label: 'Method', properties: {filePath: path, name, startLine: line - 1}
	}));
	const edges = [];
	const graph = {
		forEachNode: fn => nodes.forEach(fn),
		forEachRelationshipFields: fn => edges.forEach(r => fn(r.sourceId, r.targetId, r.type)),
		addRelationship: r => edges.push(r)
	};
	assert.equal(supplement(graph, facts), 2);
	assert.deepEqual(edges.map(e => [e.sourceId, e.targetId]), [['Assign4', 'Open5'], ['Assign4', 'Help1']]);
	assert.equal(supplement(graph, facts), 0);
	edges.length = 0;
	nodes.push({ ...nodes.find(n => n.id === 'Open5'), id: 'other' });
	assert.equal(supplement(graph, facts), 1);
	assert.equal(edges[0].targetId, 'Help1');
	nodes.pop();
	// A graph node shared by two compiler declarations cannot identify the overload.
	facts.declarations.find(d => d.name === 'Open' && d.line === 6).start = 5;
	nodes.splice(nodes.findIndex(n => n.id === 'Open6'), 1);
	assert.equal(supplement(graph, facts), 0);
	writeFileSync(join(fixture, 'Code', 'Signals.cs'), [
		'using System;',
		'interface I { void Handle(); }',
		'class Base { public virtual void Handle() {} }',
		'class Signals : Base, I { public event Action Ping;',
		'public override void Handle() {} public void Wire() { Ping += Handle; Ping -= Handle; } }'
	].join('\n'));
	mkdirSync(join(fixture, 'Tests'));
	writeFileSync(join(fixture, 'Tests', 'Smoke.cs'), 'class Smoke { void Test() { new Signals().Handle(); } }');
	const refs = name => JSON.parse(execFileSync('dotnet', [dll, fixture, '--refs', name])).sites;
	assert.deepEqual(refs('Ping').map(s => s.kind), ['subscribe', 'unsubscribe']);
	const handles = refs('Handle');
	for (const kind of ['overrides', 'implements', 'reference', 'invoke'])
		assert.ok(handles.some(s => s.kind === kind), kind);
	assert.ok(refs('Signals').some(s => s.kind === 'new' && s.path === 'Tests/Smoke.cs'));
	assert.equal(refs('Open').filter(s => s.kind === 'invoke').length, 2);
	const surface = text => JSON.parse(execFileSync('dotnet', [dll, '--surface', 'PublicService'], {input: JSON.stringify([text])}));
	const api = surface('class PublicService { public void Go(int x) {} private void Secret() {} }');
	assert.equal(api.length, 1);
	assert.deepEqual(api, surface('class PublicService { public void Go(int x) => Other(); }'));
	assert.notDeepEqual(api, surface('class PublicService { public void Go(string x) {} }'));
	mkdirSync(join(fixture, 'src'));
	writeFileSync(join(fixture, 'src', 'More.cs'), '#if EXAMPLE\nclass More { public void Extra() {} }\n#endif');
	for (const dir of ['bin', 'obj', '.git', 'node_modules', 'packages']) {
		mkdirSync(join(fixture, dir));
		writeFileSync(join(fixture, dir, 'Skip.cs'), 'class Skip { void Extra() {} }');
	}
	const enabled = JSON.parse(execFileSync('dotnet', [dll, fixture], {
		env: { ...process.env, GITNEXUS_ROSLYN_DEFINES: 'EXAMPLE;SECOND' }
	}));
	assert.deepEqual(enabled.declarations.filter(d => d.name === 'Extra').map(d => d.path), ['src/More.cs']);
	console.log('Passed caller, reference, public surface, source discovery and symbol tests.');
} finally {
	rmSync(fixture, {recursive: true, force: true});
}

if (process.argv[2]) await import('./compatibility.mjs');

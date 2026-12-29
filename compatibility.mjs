// Run after node test.mjs. Supply the CLI entry point of a trusted GitNexus install.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

assert.ok(process.argv[2], 'Usage: node compatibility.mjs PATH/TO/gitnexus/dist/cli/index.js');
const cli = resolve(process.argv[2]);
const pkg = JSON.parse(readFileSync(resolve(dirname(cli), '../../package.json'), 'utf8'));
assert.equal(pkg.name, 'gitnexus');
assert.equal(pkg.version, '1.6.12');
const adapter = new URL('./artifacts/adapter/roslyn.mjs', import.meta.url);
const base = mkdtempSync(join(tmpdir(), 'roslyn-integration-'));
const repo = join(base, 'fixture');
const sources = {
	'Queue.cs': `namespace Orders;
public sealed partial class Queue
{
    public void Run() { Assign(); }
    void Assign()
    {
        Reserve();
        Dispatch();
        var worker = Pick();
        worker.Complete();
        worker.Complete();
    }
    Worker Pick() => new Worker();
}`,
	'Dispatch.cs': `namespace Orders;
public sealed partial class Queue
{
    void Reserve() {}
    void Dispatch() { Finish(); }
    void Finish() {}
}`,
	'Pipeline.cs': `using System.Collections.Generic;
using System.Linq;
namespace Orders;
public sealed class Pipeline
{
    readonly List<Worker> pending = new();
    readonly Dictionary<string, Worker> byKey = new();
    public void Process()
    {
        pending.First().Confirm();
        byKey["job"].Notify();
        Get<Worker>().Record();
        var w = pending.SingleOrDefault();
        w?.Wake();
        if (byKey.TryGetValue("retry", out var retry)) retry.Reschedule();
        foreach (var item in pending.Where(x => x.Active)) item.Check();
    }
    T Get<T>() where T : new() => new T();
}`,
	'Worker.cs': `namespace Orders;
public sealed class Worker
{
    public bool Active => true;
    public void Complete() {}
    public void Confirm() {}
    public void Notify() {}
    public void Record() {}
    public void Wake() {}
    public void Reschedule() {}
    public void Check() {}
}`
};
// Hand-labelled source pairs. Repeated calls should only count once.
const expected = ['Run->Assign', 'Assign->Reserve', 'Assign->Dispatch',
	'Assign->Pick', 'Assign->Complete', 'Dispatch->Finish', 'Process->Get',
	'Process->Confirm', 'Process->Notify', 'Process->Record', 'Process->Wake',
	'Process->Reschedule', 'Process->Check'];

function measure(enriched) {
	const env = { ...process.env, GITNEXUS_HOME: join(base, enriched ? 'enhanced' : 'native'),
		GITNEXUS_STREAM_GRAPH_EMIT: '0', GITNEXUS_NO_UPDATE_NOTIFIER: '1' };
	delete env.NODE_OPTIONS;
	delete env.GITNEXUS_ROSLYN_ROOT;
	if (enriched) env.GITNEXUS_ROSLYN_ROOT = repo;
	const start = performance.now();
	const indexed = spawnSync(process.execPath, [
		...(enriched ? ['--import', adapter.href] : []), cli, 'analyze', '--index-only', '--force', '--skip-fts'
	], {cwd: repo, env, encoding: 'utf8', timeout: 180000});
	const ms = Math.round(performance.now() - start);
	if (indexed.error) throw indexed.error;
	const log = indexed.stdout + indexed.stderr;
	assert.equal(indexed.status, 0, log.slice(-3000));
	const marker = log.match(/Roslyn added (\d+) C# caller pairs/);
	assert.equal(Boolean(marker), enriched, log.slice(-2000));
	const query = "MATCH (a:Method)-[e:CodeRelation]->(b:Method) WHERE e.type = 'CALLS' RETURN a.name AS caller, b.name AS callee, e.reason AS reason";
	const raw = execFileSync(process.execPath, [cli, 'cypher', query, '--repo', repo],
		{cwd: repo, env, encoding: 'utf8', timeout: 60000});
	const data = JSON.parse(raw);
	assert.ok(typeof data.markdown === 'string', raw);
	const rows = data.markdown.split('\n').slice(2).filter(line => line.startsWith('|'))
		.map(line => line.split('|').slice(1, 4).map(cell => cell.trim()));
	const pairs = new Set(rows.map(([a, b]) => a + '->' + b));
	return {ms, matched: expected.filter(pair => pairs.has(pair)).length,
		missing: expected.filter(pair => !pairs.has(pair)),
		unexpected: [...pairs].filter(pair => !expected.includes(pair)),
		added: Number(marker?.[1] ?? 0), persisted: rows.filter(r => r[2] === 'roslyn-invocation').length};
}

try {
	mkdirSync(repo);
	for (const [path, text] of Object.entries(sources)) writeFileSync(join(repo, path), text);
	const git = (...args) => execFileSync('git', args, {cwd: repo, stdio: 'pipe'});
	git('init', '--quiet');
	git('add', '--', ...Object.keys(sources));
	git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid',
		'-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'Local fixture');
	const native = measure(false);
	const enhanced = measure(true);
	console.log(JSON.stringify({version: pkg.version, expected: expected.length, native, enhanced}, null, 2));
	assert.equal(enhanced.matched, expected.length);
	assert.equal(enhanced.added, enhanced.persisted);
	assert.deepEqual(enhanced.unexpected.filter(x => !native.unexpected.includes(x)), []);
} finally {
	rmSync(base, {recursive: true, force: true, maxRetries: 5});
}

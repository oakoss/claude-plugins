import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';

import { expect } from 'vitest';

export const previews = [
  'do-epic',
  'fix-ci',
  'fix-merge-conflicts',
  'make-pr-easy-to-review',
  'merge',
  'release-check',
  'ship',
];

const gh = `#!/usr/bin/env node
const args=process.argv.slice(2);
const cmd=args.slice(0,2).join(' ');
const repo={defaultBranchRef:{name:'main'},squashMergeAllowed:true,rebaseMergeAllowed:false,mergeCommitAllowed:false};
const pr={isCrossRepository:false,number:7,body:'## Review\\nRecorded by review-cycle: keep me\\n\\nRefs DEM-3',state:'OPEN',reviewDecision:'APPROVED',headRefName:'oakum/version-packages',headRefOid:'a'.repeat(40),baseRefOid:'b'.repeat(40),isDraft:true,mergeStateStatus:'BLOCKED'};
const prefix=Array.from({length:100},(_,index)=>({sha:index.toString(16).padStart(40,'0'),commit:{message:'fixture'}}));
const commits=[{sha:process.env.DUPLICATE?prefix[0].sha:pr.headRefOid,commit:{message:'Work\\n\\nFixes DEM-2\\nRefs DEM-3'}}];
const files=[{filename:'package.json',status:'modified',patch:'- "version": "1.0.0"\\n+ "version": "1.1.0"'},{filename:'.changeset/example.md',status:'removed'},{filename:'plugins/added/package.json',status:'added'},{filename:'plugins/gone/package.json',status:'removed'},{filename:'plugins/new/package.json',previous_filename:'plugins/old/package.json',status:'renamed'},{filename:'plugins/moved/package.json.tmpl',previous_filename:'plugins/moved/package.json',status:'renamed'},{filename:'plugins/copy/package.json',previous_filename:'package.json',status:'copied'},{filename:'plugins/first/package.json',status:'modified'},{filename:'plugins/first/CHANGELOG.md',status:'modified'},{filename:'plugins/added/CHANGELOG.md',previous_filename:'.changeset/first.md',status:'renamed'},{filename:'plugins/bad/package.json',status:'modified'},{filename:'plugins/blank/package.json',status:'modified'},{filename:'plugins/null/package.json',status:'modified'},{filename:'fixtures/not-package.json',status:'modified'},{filename:'tools/package.json',status:'modified'}];
// A path and ref left out of this table fail, as a missing file does on GitHub.
const manifests={'package.json@base':{dependencies:{version:'^1.0.0'},version:'1.0.0'},'package.json@head':{dependencies:{version:'^1.1.0'},version:process.env.NESTED?'1.0.0':'1.1.0'},'plugins/added/package.json@head':{version:'0.1.0'},'plugins/gone/package.json@base':{version:'0.9.0'},'plugins/old/package.json@base':{version:'2.0.0'},'plugins/new/package.json@head':{version:'2.0.0'},'plugins/moved/package.json@base':{version:'3.0.0'},'plugins/copy/package.json@head':{version:'1.0.0'},'plugins/first/package.json@base':{private:true},'plugins/first/package.json@head':{version:'0.1.0'},'plugins/bad/package.json@base':{version:'1.0.0'},'plugins/bad/package.json@head':{version:2},'plugins/blank/package.json@base':{version:'1.0.0'},'plugins/blank/package.json@head':{version:' '},'plugins/null/package.json@base':{version:'1.0.0'},'plugins/null/package.json@head':{version:null},'tools/package.json@base':{private:true},'tools/package.json@head':{private:false}};
if(process.env.MISSING)delete manifests['package.json@'+process.env.MISSING];
prefix[0].commit.message='Closes DEM-98';
prefix[1].commit.message='Closes DEM-99';
prefix[2].commit.message='Other work\\n\\nRefs XYZ-2\\nRefs my-app-a3f8\\nCloses #42\\nFixes typo';
if(process.env.NESTED)files[0].patch='-    "version": "^1.0.0"\\n+    "version": "^1.1.0"';
const mergeBase='c'.repeat(40);
function answer(value){console.log(JSON.stringify(value))}
if(cmd==='repo view')answer(repo);
else if(cmd==='pr view'){
 if(process.env.LAZY)pr.mergeStateStatus=args[2]==='--json'?'UNKNOWN':'CLEAN';
 if(process.env.EDIT && args[2]==='7')pr.body='Edited';
 answer(pr);
}
else if(cmd==='pr list')answer(args.includes('--base')?[]:[args.includes('--head')?{...pr,headRefName:'topic',body:process.env.CONFLICT?'Refs DEM-2':pr.body}:pr]);
else if(cmd==='pr checks'){
 if(process.env.NOCHECKS){
  if(process.env.GH_DEBUG)console.error('* Request at 2026-12-21');
  console.error("no checks reported on the 'it\\x27s-topic' branch");
  if(process.env.NOCHECKS==='extra')console.error('HTTP 401: Bad credentials');
 }
 else if(process.env.GHFAIL)console.error('HTTP 401: Bad credentials (https://api.github.com/graphql)');
 else if(process.env.EMPTYLIST)answer([]);
 else answer([{name:'Pullfrog approval',bucket:'pass'},{name:'CI Summary',bucket:'fail'},{name:'External',bucket:'pending'}]);
 process.exitCode=process.env.EMPTYLIST?0:process.env.NOCHECKS==='4'?4:1;
}else if(cmd==='api --method' &&args[2]==='GET'){
 const path=args[3].split('?')[0];
 const contents='repos/{owner}/{repo}/contents/';
 if(path.startsWith(contents)){
  const side={[mergeBase]:'base',[pr.headRefOid]:'head'}[args[3].split('?ref=')[1]];
  const manifest=manifests[path.slice(contents.length)+'@'+side];
  if(!manifest||!args.includes('Accept: application/vnd.github.raw+json'))process.exit(3);
  answer(manifest);
 }
 else if(path==='repos/{owner}/{repo}/compare/'+pr.baseRefOid+'...'+pr.headRefOid)answer({merge_base_commit:{sha:mergeBase}});
 else if(path.endsWith('/stacks'))answer([]);
 else if(path.endsWith('/commits')&&args.includes('--paginate'))answer([prefix,commits]);
 else if(path.endsWith('/files')&&args.includes('--paginate'))answer([files]);
 else if(path.endsWith('/pulls/7'))answer({commits:101,changed_files:files.length,head:{sha:process.env.DRIFT?'x':pr.headRefOid},base:{sha:pr.baseRefOid}});
 else process.exit(3);
}else process.exit(3);
`;
const tm = `#!/usr/bin/env node
const [json,command,key]=process.argv.slice(2);
const children=['DEM-2','DEM-3','DEM-4','DEM-5','DEM-6'];
const item={key,id:key,project:process.env.WRONG?'OTHER':'DEM',fields:{type:key==='DEM-1'?'epic':'task',parent:'DEM-1',status:key==='DEM-4'?'in_review':key==='DEM-6'?'triage':'todo',title:key,archived:process.env.ARCHIVED===key},links:[]};
if(key==='DEM-3'||key==='DEM-5')item.links=[{direction:'inward',type:'blocks',other:{key:key==='DEM-3'?'DEM-2':'DEM-4',category:'active'}}];
if(json!=='--json'||!['list','show'].includes(command))process.exit(3);
console.log(JSON.stringify({schema_version:1,warnings:[],data:command==='show'?item:{issues:children.map(key=>({key})),total:children.length}}));
`;

export function checkPreview(cwd: string, skillPath: string, name: string) {
  const dir = join(cwd, name);
  mkdirSync(dir);
  const env = {
    HOME: dir,
    PATH: `${dir}:${process.env.PATH}`,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_OPTIONAL_LOCKS: '0',
  };
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=test@example.test',
        '-c',
        'commit.gpgSign=false',
        ...args,
      ],
      { env, cwd: dir, encoding: 'utf8' },
    );
  writeFileSync(join(dir, 'gh'), gh, { mode: 0o700 });
  writeFileSync(join(dir, 'tm'), tm, { mode: 0o700 });
  mkdirSync(join(dir, '.config'));
  writeFileSync(
    join(dir, '.config/tm.toml'),
    'workspace = "00000000-0000-0000-0000-000000000001"\nproject = "DEM"\n',
  );
  mkdirSync(join(dir, 'infra'));
  git('init', '-qb', 'main');
  // A name ending in "lock" alone does not make it a lockfile.
  const files =
    name === 'fix-merge-conflicts'
      ? ['a', 'deadlock', 'pnpm-lock.yaml', 'infra/.terraform.lock.hcl', 'npm-shrinkwrap.json']
      : ['a'];
  const commit = (content: string) => {
    for (const file of files) writeFileSync(join(dir, file), content);
    git('add', ...files, '.config/tm.toml');
    git('commit', '-qm', 'Change a', '-m', 'Refs DEM-2\nCloses DEM-2\nRefs DEM-3');
  };
  commit('base');
  git('switch', '-qc', 'topic');
  if (name === 'ship') git('commit', '--allow-empty', '-qm', 'Closes DEM-99');
  commit('work');
  if (name === 'fix-merge-conflicts') {
    git('switch', '-q', 'main');
    commit('conflict');
    git('switch', '-q', 'topic');
    expect(() => git('merge', 'main')).toThrow();
  }
  const before = () => [
    git('rev-parse', 'HEAD'),
    git('status', '--porcelain'),
    git('ls-files', '--stage'),
    readFileSync(join(dir, 'a'), 'utf8'),
  ];
  let original = before();
  const skill = readFileSync(skillPath, 'utf8');
  const match = /^node "([^"]+)" ([\w-]+)$/m.exec(skill);
  expect(match?.[2]).toBe(name);
  expect(skill).toContain('No preview, check, review or queued message grants it.');
  expect(skill).toContain('never report it as passing');
  expect(skill).not.toMatch(
    /gh pr (edit|merge|create)|git (push|checkout|add)|tm (move|edit|start|comment)|via the Skill tool/,
  );
  const script = join(dirname(skillPath), '../../preview.mjs');
  expect(match?.[1]).toContain(`/preview-${name}/../../preview.mjs`);
  const args =
    name === 'do-epic'
      ? ['DEM-1']
      : name === 'ship'
        ? ['main']
        : ['fix-ci', 'fix-merge-conflicts', 'release-check'].includes(name)
          ? []
          : ['7'];
  function run(extra = {}, more: string[] = []) {
    const result = spawnSync(process.execPath, [script, name, ...args, ...more], {
      cwd: dir,
      env: { ...env, ...extra },
      encoding: 'utf8',
      timeout: 10_000,
    });
    const out = JSON.parse(result.stdout);
    expect(out).toMatchObject({
      preview: true,
      workflow: name,
      consent: { push: false, pr: false, merge: false, release: false },
    });
    expect(result.status).toBe(out.unavailable ? 1 : 0);
    expect(before()).toEqual(original);
    return out;
  }
  const preview = run();
  expect(preview.reviewCoverage, preview.unavailable).toBe('unverified');
  const result = preview.result;
  if (name === 'do-epic') {
    expect(result.layers).toMatchObject([[{ key: 'DEM-2' }], [{ key: 'DEM-3' }]]);
    expect(result.held.map((i: { key: string }) => i.key)).toEqual(['DEM-4', 'DEM-5', 'DEM-6']);
    expect(run({ WRONG: '1' }).unavailable).toMatch(/tm issue/);
    expect(run({ ARCHIVED: 'DEM-3' }).unavailable).toMatch(/archived tm issue/);
  } else if (name === 'fix-merge-conflicts') {
    expect(result.operation).toBe('merge');
    expect(result.paths).toEqual(
      expect.arrayContaining([
        { path: 'a', regenerate: false },
        { path: 'deadlock', regenerate: false },
        { path: 'pnpm-lock.yaml', regenerate: true },
        { path: 'infra/.terraform.lock.hcl', regenerate: true },
        { path: 'npm-shrinkwrap.json', regenerate: true },
      ]),
    );
    expect(result.paths).toHaveLength(files.length);
  } else {
    expect(result.pr).toMatchObject({
      isDraft: true,
      reviewDecision: 'APPROVED',
      body: expect.stringContaining('keep me'),
    });
    if (name !== 'ship') expect(run({ DRIFT: '1' }).unavailable).toMatch(/changed/);
    if (['ship', 'merge', 'make-pr-easy-to-review'].includes(name)) {
      // Another tracker's items are reported and never looked up in tm.
      const others = name === 'ship' ? [] : ['Closes #42', 'Refs my-app-a3f8', 'Refs XYZ-2'];
      expect(result.squash).toMatchObject({
        tracker: { project: 'DEM' },
        missing: [...others, 'Closes DEM-2'],
        proposed: ['Refs DEM-3', ...others, 'Closes DEM-2'],
        items: [
          { key: 'DEM-3', afterShip: 'todo' },
          { key: 'DEM-2', afterShip: 'in_review' },
        ],
      });
    }
    if (name === 'ship') {
      expect(run({ CONFLICT: '1' }).result.squash).toMatchObject({
        conflicts: ['Closes DEM-2'],
        proposed: ['Refs DEM-2', 'Refs DEM-3'],
      });
      expect(run({ CONFLICT: '1', ARCHIVED: 'DEM-2' }).result.squash.items).toContainEqual(
        expect.objectContaining({
          key: 'DEM-2',
          archived: true,
          afterShip: 'resolve footer conflict',
        }),
      );
    }
    if (name === 'ship')
      expect(result).toMatchObject({ branch: 'topic', publishedHeadMatches: false, files: ['a'] });
    if (name === 'make-pr-easy-to-review') expect(result.files).toHaveLength(15);
    if (name === 'merge') {
      expect(result.methods).toEqual(['squash']);
      expect(run({ ARCHIVED: 'DEM-2' }).result.squash.items).toContainEqual({
        key: 'DEM-2',
        status: 'todo',
        archived: true,
        afterShip: 'todo',
      });
      expect(run({ NOCHECKS: '1' }).result?.checks).toEqual([]);
      expect(run({ GHFAIL: '1' }).unavailable).toMatch(/Cannot verify gh pr/);
      expect(run({ DUPLICATE: '1' }).unavailable).toBe('Incomplete PR pages');
      // Without a tm mapping the footers are still reported, and nothing is looked up.
      rmSync(join(dir, '.config/tm.toml'));
      original = before();
      expect(run().result.squash).toMatchObject({
        tracker: null,
        items: [],
        missing: ['Closes #42', 'Refs my-app-a3f8', 'Refs XYZ-2', 'Closes DEM-2'],
      });
    }
    if (name === 'release-check') {
      expect(skill).toContain(
        'List top-level version changes from the merge base and head manifests. A null side has no version there, as for a package the PR adds or removes; a renamed package is listed as both. Report an unverified entry as unknown, never as unchanged. Use the patches to identify consumed bump files and missing evidence.',
      );
      const others = [
        { filename: 'plugins/added/package.json', from: null, to: '0.1.0' },
        { filename: 'plugins/gone/package.json', from: '0.9.0', to: null },
        { filename: 'plugins/old/package.json', from: '2.0.0', to: null },
        { filename: 'plugins/new/package.json', from: null, to: '2.0.0' },
        { filename: 'plugins/moved/package.json', from: '3.0.0', to: null },
        { filename: 'plugins/copy/package.json', from: null, to: '1.0.0' },
        { filename: 'plugins/first/package.json', from: null, to: '0.1.0' },
        { filename: 'plugins/bad/package.json', unverified: true },
        { filename: 'plugins/blank/package.json', unverified: true },
        { filename: 'plugins/null/package.json', unverified: true },
      ];
      expect(result.versions).toEqual([
        { filename: 'package.json', from: '1.0.0', to: '1.1.0' },
        ...others,
      ]);
      expect(run({ NESTED: '1' }).result.versions).toEqual(others);
      for (const side of ['base', 'head'])
        expect(run({ MISSING: side }).result.versions).toEqual([
          { filename: 'package.json', unverified: true },
          ...others,
        ]);
      expect(result.releaseFiles).toHaveLength(16);
      expect(result.releaseFiles).toContainEqual(
        expect.objectContaining({ filename: '.changeset/first.md', status: 'removed' }),
      );
      expect(result.releaseFiles.slice(0, 2)).toMatchObject([
        { patch: expect.stringContaining('1.1.0') },
        { status: 'removed' },
      ]);
    }
    if (name === 'fix-ci') {
      expect(run({ LAZY: '1' }).result?.pr.mergeStateStatus).toBe('CLEAN');
      expect(run({ EDIT: '1' }).unavailable).toBe('PR changed during preview');
      expect(run({ NOCHECKS: '1' }).result?.checks).toEqual([]);
      expect(run({ NOCHECKS: '4' }).unavailable).toMatch(/Cannot verify gh pr/);
      expect(run({ NOCHECKS: 'extra' }).unavailable).toMatch(/Cannot verify gh pr/);
      expect(run({ NOCHECKS: '1', GH_DEBUG: '1' }).result?.checks).toEqual([]);
      expect(run({ EMPTYLIST: '1' }).unavailable).toBe('Unverified checks');
      expect(run({ GHFAIL: '1' }).unavailable).toMatch(/Cannot verify gh pr/);
      expect(result.checks.map((check: { bucket: string }) => check.bucket)).toEqual([
        'pass',
        'fail',
        'pending',
      ]);
    }
  }
  expect(run({}, ['--publish']).unavailable).toBeTruthy();
  return preview;
}

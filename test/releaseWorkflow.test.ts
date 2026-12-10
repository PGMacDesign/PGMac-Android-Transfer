import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

type Step = {
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
  'continue-on-error'?: unknown;
};
type Permissions = Record<string, string> | string;
type Job = {
  'runs-on': string;
  needs?: string | string[];
  if?: string;
  environment?: string | { name: string };
  permissions?: Permissions;
  env?: Record<string, string>;
  'continue-on-error'?: unknown;
  steps: Step[];
};
type Workflow = {
  on: Record<string, unknown>;
  permissions: Permissions;
  env?: Record<string, string>;
  jobs: Record<string, Job>;
};

const file = path.resolve(import.meta.dirname, '../.github/workflows/release.yml');
const source = readFileSync(file, 'utf8');
const workflow = parse(source) as Workflow;
const { mac, linux, publish } = workflow.jobs as Record<'mac' | 'linux' | 'publish', Job>;

const hasSecret = (value: unknown) => JSON.stringify(value ?? null).includes('secrets.');
const runsGhRelease = (step: Step) => /\bgh\s+release\b/.test(step.run ?? '');
const indexIn = (steps: Step[], match: (step: Step) => boolean) => {
  const index = steps.findIndex(match);
  expect(index).toBeGreaterThanOrEqual(0);
  return index;
};
const findIn = (steps: Step[], match: (step: Step) => boolean) => steps[indexIn(steps, match)]!;
const uses = (action: string) => (step: Step) => step.uses?.startsWith(`${action}@`) ?? false;
const clone = () => structuredClone(workflow);

// A small evaluator for the expressions GitHub allows in `if`: `||`, `&&`, `!`, `==`, `!=`,
// parentheses, string literals and context properties. A function call (always(), success())
// or an unknown property throws, so a condition this can't read fails the test instead of
// passing by accident.
type Value = string | boolean | null;
function evaluate(expression: string, context: Record<string, Value>): Value {
  const src = expression.trim().replace(/^\$\{\{([\s\S]*)\}\}$/, '$1');
  const tokens: string[] = [];
  const pattern = /\s*(\|\||&&|==|!=|!|\(|\)|'(?:[^']|'')*'|[A-Za-z_][\w.-]*)\s*/y;
  while (pattern.lastIndex < src.length) {
    const match = pattern.exec(src);
    if (!match) throw new Error(`Can't read ${JSON.stringify(src)}`);
    tokens.push(match[1]!);
  }
  let i = 0;
  const truthy = (v: Value) => v !== false && v !== null && v !== '';
  const primary = (): Value => {
    const token = tokens[i++];
    if (token === undefined) throw new Error('Unexpected end of expression');
    if (token === '(') {
      const value = or();
      if (tokens[i++] !== ')') throw new Error('Missing )');
      return value;
    }
    if (token.startsWith("'")) return token.slice(1, -1).replaceAll("''", "'");
    if (token === 'true') return true;
    if (token === 'false') return false;
    if (token === 'null') return null;
    if (tokens[i] === '(') throw new Error(`Function calls aren't supported: ${token}()`);
    if (!(token in context)) throw new Error(`Unknown property ${token}`);
    return context[token]!;
  };
  const unary = (): Value => {
    if (tokens[i] === '!') {
      i++;
      return !truthy(unary());
    }
    return primary();
  };
  const compare = (): Value => {
    const left = unary();
    if (tokens[i] === '==' || tokens[i] === '!=') {
      const op = tokens[i++];
      const equal = left === unary();
      return op === '==' ? equal : !equal;
    }
    return left;
  };
  const and = (): Value => {
    let value = compare();
    while (tokens[i] === '&&') {
      i++;
      const right = compare();
      value = truthy(value) ? right : value;
    }
    return value;
  };
  function or(): Value {
    let value = and();
    while (tokens[i] === '||') {
      i++;
      const right = and();
      value = truthy(value) ? value : right;
    }
    return value;
  }
  const result = or();
  if (i !== tokens.length) throw new Error(`Unexpected ${tokens[i]}`);
  return result;
}

const pushEvent = { 'github.event_name': 'push', 'inputs.publish': null };
const dispatch = (publish: boolean) => ({
  'github.event_name': 'workflow_dispatch',
  'inputs.publish': publish,
});
// A job with no `if` runs whenever its needs succeed.
const runsWhen = (job: Job, context: Record<string, Value>) =>
  job.if === undefined ? true : Boolean(evaluate(job.if, context));

// Each law of the release pipeline is a function that lists how a workflow breaks it, so the
// same check runs against the real file (no problems) and against copies broken on purpose.

function singlePublisher(wf: Workflow): string[] {
  const problems: string[] = [];
  const effective = (job: Job) => job.permissions ?? wf.permissions;
  const writes = (p: Permissions) =>
    typeof p === 'string' ? p.includes('write') : Object.values(p).includes('write');
  if (writes(wf.permissions)) problems.push('the workflow default can write');
  for (const [name, job] of Object.entries(wf.jobs)) {
    if (name === 'publish') continue;
    if (writes(effective(job))) problems.push(`${name} can write`);
    if (job.steps.some(runsGhRelease)) problems.push(`${name} runs gh release`);
  }
  const p = wf.jobs.publish;
  if (!p) return [...problems, 'no publish job'];
  if (JSON.stringify(effective(p)) !== JSON.stringify({ contents: 'write' })) {
    problems.push('publish does not have exactly contents: write');
  }
  return problems;
}

function noPartialRelease(wf: Workflow): string[] {
  const problems: string[] = [];
  const p = wf.jobs.publish;
  if (!p) return ['no publish job'];
  const needs = [p.needs ?? []].flat();
  for (const build of ['mac', 'linux']) {
    if (!needs.includes(build)) problems.push(`publish doesn't need ${build}`);
    const job = wf.jobs[build];
    // A job or step that may fail without failing its job would let publish run anyway.
    if (job?.['continue-on-error'] !== undefined) problems.push(`${build} continues on error`);
    if (job?.steps.some((step) => step['continue-on-error'] !== undefined)) {
      problems.push(`a ${build} step continues on error`);
    }
  }
  if (/\b(always|failure|cancelled)\s*\(/.test(p.if ?? '')) {
    problems.push('publish.if overrides the success of its needs');
  }
  return problems;
}

function greenTagPublishes(wf: Workflow): string[] {
  const problems: string[] = [];
  const p = wf.jobs.publish;
  if (!p) return ['no publish job'];
  if (!runsWhen(p, pushEvent)) problems.push("publish doesn't run on a tag push");
  if (!runsWhen(p, dispatch(true))) problems.push("publish doesn't run on a dispatch with publish");
  if (runsWhen(p, dispatch(false))) problems.push('publish runs on a dispatch without publish');
  // A step-level condition could still skip the upload on a push.
  if (p.steps.some((step) => step.if !== undefined)) problems.push('a publish step has its own if');
  return problems;
}

function versionGateFirst(wf: Workflow): string[] {
  const p = wf.jobs.publish;
  if (!p) return ['no publish job'];
  // Every line the job runs, in order, across its steps.
  const lines = p.steps.flatMap((step) => (step.run ?? '').split('\n').map((l) => l.trim()));
  const firstWrite = lines.findIndex((line) => /\bgh\s+release\b/.test(line));
  const checks: Record<string, (line: string) => boolean> = {
    'a tag ref': (l) => l.includes('"$GITHUB_REF_TYPE" != tag'),
    "package.json's version": (l) => l.includes(`node -p "require('./package.json').version"`),
    'the tag against the version': (l) => l.includes('[ "$tag" != "v$version" ]'),
    'one .dmg': (l) => l.includes('"${#dmgs[@]}" -ne 1'),
    'two .deb': (l) => l.includes('"${#debs[@]}" -ne 2'),
    'two .AppImage': (l) => l.includes('"${#appimages[@]}" -ne 2'),
    'nothing else': (l) => l.includes('"${#all[@]}" -ne 5'),
    // GitHub renames an asset with a space, so its checksum line would name a missing file.
    'names without spaces': (l) => l.includes("*' '*) echo \"::error::Asset name has a space"),
  };
  const problems: string[] = [];
  if (firstWrite < 0) problems.push('publish never runs gh release');
  for (const [what, matches] of Object.entries(checks)) {
    const at = lines.findIndex(matches);
    if (at < 0) problems.push(`publish never checks ${what}`);
    else if (at > firstWrite) problems.push(`publish checks ${what} after gh release`);
  }
  for (const glob of [
    'dmgs=(assets/*.dmg)',
    'debs=(assets/*.deb)',
    'appimages=(assets/*.AppImage)',
  ]) {
    if (!lines.includes(glob)) problems.push(`publish doesn't count ${glob}`);
  }
  return problems;
}

function secretsBehindApproval(wf: Workflow): string[] {
  const problems: string[] = [];
  const { jobs, ...rest } = wf;
  if (hasSecret(rest)) problems.push('a secret outside the jobs');
  for (const [name, job] of Object.entries(jobs)) {
    if (name !== 'mac' && hasSecret(job)) problems.push(`${name} references a secret`);
    if (name !== 'mac' && job.environment !== undefined)
      problems.push(`${name} has an environment`);
  }
  const m = jobs.mac;
  if (!m) return [...problems, 'no mac job'];
  if (m.environment !== 'release') problems.push('mac is not behind the release environment');
  // Job-level env would hand them to every step, including npm ci and the tests.
  if (hasSecret(m.env)) problems.push('mac passes secrets through job env');
  const cleanup = m.steps.at(-1);
  if (cleanup?.if !== 'always()' || !cleanup.run?.includes('security delete-keychain')) {
    problems.push("mac's last step isn't an always() cleanup");
  }
  return problems;
}

describe('release workflow triggers', () => {
  it('starts only from a v* tag push or a manual dispatch', () => {
    expect(Object.keys(workflow.on).sort()).toEqual(['push', 'workflow_dispatch']);
    expect(workflow.on.push).toEqual({ tags: ['v*'] });
  });

  it('takes a publish input that defaults to off', () => {
    expect(workflow.on.workflow_dispatch).toEqual({
      inputs: {
        publish: expect.objectContaining({ type: 'boolean', default: false }),
      },
    });
  });

  it('never names a trigger that runs with secrets for someone else, even in a comment', () => {
    for (const trigger of ['pull_request_target', 'workflow_run']) {
      const lines = source.split('\n').filter((line) => line.includes(trigger));
      expect(lines.every((line) => line.trimStart().startsWith('#'))).toBe(true);
    }
  });

  it('keeps the warning against those triggers in the header', () => {
    const header = source.slice(0, source.indexOf('\nname:'));
    expect(header).toContain('Never add `pull_request_target` or `workflow_run`.');
  });
});

describe('release workflow jobs', () => {
  it('has a mac build, a linux build and a publish job', () => {
    expect(Object.keys(workflow.jobs)).toEqual(['mac', 'linux', 'publish']);
    expect(mac['runs-on']).toBe('macos-latest');
    expect(linux['runs-on']).toBe('ubuntu-latest');
    expect(publish['runs-on']).toBe('ubuntu-latest');
  });

  it('pins every action to a full commit SHA with its version noted', () => {
    const refs = Object.values(workflow.jobs).flatMap((job) =>
      job.steps.filter((step) => step.uses).map((step) => step.uses!),
    );
    expect(refs.some((ref) => ref.startsWith('actions/download-artifact@'))).toBe(true);
    for (const ref of refs) expect(ref).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
    const lines = source.split('\n').filter((l) => /^\s*(- )?uses:/.test(l));
    expect(lines).toHaveLength(refs.length);
    for (const line of lines) expect(line).toMatch(/@[0-9a-f]{40} # v\d+(\.\d+)*$/);
  });

  it('uses only the checkout, Node and artifact actions, none of which writes a release', () => {
    const actions = new Set(
      Object.values(workflow.jobs).flatMap((job) =>
        job.steps.filter((step) => step.uses).map((step) => step.uses!.split('@')[0]),
      ),
    );
    expect([...actions].sort()).toEqual([
      'actions/checkout',
      'actions/download-artifact',
      'actions/setup-node',
      'actions/upload-artifact',
    ]);
  });

  it('keeps the token out of every checkout', () => {
    for (const job of [mac, linux, publish]) {
      const checkout = findIn(job.steps, uses('actions/checkout'));
      expect(checkout.with).toMatchObject({ 'persist-credentials': false });
    }
  });

  it('uses Node 22 in every job, with the npm cache where npm installs', () => {
    for (const job of [mac, linux]) {
      expect(findIn(job.steps, uses('actions/setup-node')).with).toMatchObject({
        'node-version': 22,
        cache: 'npm',
      });
    }
    expect(findIn(publish.steps, uses('actions/setup-node')).with).toEqual({ 'node-version': 22 });
  });
});

describe('mac job', () => {
  const steps = mac.steps;

  it('runs the checks before any secret is in reach, then builds, verifies and uploads', () => {
    const order = [
      indexIn(steps, uses('actions/checkout')),
      indexIn(steps, uses('actions/setup-node')),
      indexIn(steps, (step) => step.run === 'npm ci'),
      indexIn(steps, (step) => step.run === 'npm run typecheck'),
      indexIn(steps, (step) => step.run === 'npm run lint'),
      indexIn(steps, (step) => step.run === 'npm test'),
      indexIn(steps, (step) => step.run?.includes('AuthKey.p8') ?? false),
      indexIn(steps, (step) => step.run?.includes('make:signed') ?? false),
      indexIn(steps, (step) => step.run?.includes('xcrun stapler validate') ?? false),
      indexIn(steps, (step) => step.run?.includes('shasum -a 256') ?? false),
      indexIn(steps, uses('actions/upload-artifact')),
      steps.length - 1,
    ];
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(new Set(order).size).toBe(order.length);
    expect(steps.slice(0, order[6]).some(hasSecret)).toBe(false);
  });

  it('passes secrets only through env on the key and build steps', () => {
    const withSecrets = steps.filter(hasSecret);
    expect(withSecrets.map((step) => step.name)).toEqual([
      'Write the App Store Connect API key',
      'Build, sign and notarize',
    ]);
    for (const step of withSecrets) {
      const { env, ...rest } = step;
      expect(hasSecret(rest)).toBe(false);
      expect(hasSecret(env)).toBe(true);
    }
  });

  it('gives the build step every signing and notarization variable', () => {
    const build = findIn(steps, (step) => step.run?.includes('make:signed') ?? false);
    expect(build.env).toMatchObject({
      CSC_LINK: '${{ secrets.MAC_CERT_P12_BASE64 }}',
      CSC_KEY_PASSWORD: '${{ secrets.MAC_CERT_PASSWORD }}',
      APPLE_API_KEY: '${{ runner.temp }}/AuthKey.p8',
      APPLE_API_KEY_ID: '${{ secrets.APPLE_API_KEY_ID }}',
      APPLE_API_ISSUER: '${{ secrets.APPLE_API_ISSUER }}',
    });
  });

  it('writes the API key with owner-only permissions', () => {
    const key = findIn(steps, (step) => step.run?.includes('AuthKey.p8') ?? false);
    expect(key.run).toContain('chmod 600 "$RUNNER_TEMP/AuthKey.p8"');
    expect(key.env).toEqual({ APPLE_API_KEY_P8: '${{ secrets.APPLE_API_KEY_P8 }}' });
  });

  it('keeps electron-builder from publishing on its own', () => {
    const build = findIn(steps, (step) => step.run?.includes('make:signed') ?? false);
    expect(build.run).toBe('npm run make:signed -- -- --publish never');
  });

  it('checks the signature, Gatekeeper and the stapled ticket', () => {
    const verify = findIn(steps, (step) => step.run?.includes('xcrun stapler validate') ?? false);
    expect(verify.run).toContain('codesign --verify --deep --strict --verbose=2');
    expect(verify.run).toContain('spctl --assess --type execute -vv');
  });

  it('checks for exactly one DMG and uploads it under a fixed artifact name', () => {
    const dmg = findIn(steps, (step) => step.run?.includes('shasum -a 256') ?? false);
    expect(dmg.run).toContain('"${#dmgs[@]}" -ne 1');
    expect(findIn(steps, uses('actions/upload-artifact')).with).toEqual({
      name: 'mac-dmg',
      path: '${{ steps.dmg.outputs.path }}',
      'if-no-files-found': 'error',
    });
  });

  it('always removes the API key and the signing keychain last', () => {
    const cleanup = steps.at(-1)!;
    expect(cleanup.if).toMatch(/^always\(\)$/);
    expect(cleanup.run).toContain('rm -f "$RUNNER_TEMP/AuthKey.p8"');
    expect(cleanup.run).toContain('security delete-keychain');
    expect(steps.filter((step) => step.if?.includes('always()'))).toEqual([cleanup]);
  });
});

describe('linux job', () => {
  const steps = linux.steps;

  it('checks, builds both packages for both architectures, counts them, then uploads', () => {
    const order = [
      indexIn(steps, uses('actions/checkout')),
      indexIn(steps, uses('actions/setup-node')),
      indexIn(steps, (step) => step.run === 'npm ci'),
      indexIn(steps, (step) => step.run === 'npm run typecheck'),
      indexIn(steps, (step) => step.run === 'npm run lint'),
      indexIn(steps, (step) => step.run === 'npm test'),
      indexIn(steps, (step) => step.run === 'npm run make:linux -- --publish never'),
      indexIn(steps, (step) => step.run?.includes('"${#debs[@]}" -ne 2') ?? false),
      indexIn(steps, uses('actions/upload-artifact')),
    ];
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(new Set(order).size).toBe(order.length);
  });

  it('fails unless release/ holds exactly two .deb and two .AppImage files', () => {
    const check = findIn(steps, (step) => step.run?.includes('"${#debs[@]}" -ne 2') ?? false);
    expect(check.run).toContain('debs=(release/*.deb)');
    expect(check.run).toContain('appimages=(release/*.AppImage)');
    expect(check.run).toContain('"${#appimages[@]}" -ne 2');
    expect(check.run).toContain("*' '*) echo \"::error::Package name has a space");
    expect(check.run).toContain('exit 1');
  });

  it('uploads only the four packages under a fixed artifact name', () => {
    expect(findIn(steps, uses('actions/upload-artifact')).with).toEqual({
      name: 'linux-packages',
      path: 'release/*.deb\nrelease/*.AppImage\n',
      'if-no-files-found': 'error',
    });
  });
});

describe('publish job', () => {
  const steps = publish.steps;
  const release = findIn(steps, runsGhRelease);

  it('runs on a tag push, or on a dispatch only when asked', () => {
    expect(publish.if).toBe("github.event_name == 'push' || inputs.publish");
  });

  it('runs one publish per tag at a time and never cancels one midway', () => {
    expect((publish as { concurrency?: unknown }).concurrency).toEqual({
      group: 'release-publish-${{ github.ref }}',
      'cancel-in-progress': false,
    });
  });

  it('counts hidden files towards "nothing else"', () => {
    const gate = steps.find((step) => step.run?.includes('"${#all[@]}" -ne 5'));
    const run = gate!.run!;
    // Package globs run without dotglob, so a hidden ".x.deb" is never counted as a package
    // (the publish step's assets/* would skip it); the total runs with it, so it fails there.
    const on = run.indexOf('shopt -s dotglob');
    expect(run.indexOf('shopt -s nullglob\n')).toBeGreaterThan(-1);
    expect(run.indexOf('debs=(assets/*.deb)')).toBeLessThan(on);
    expect(run.indexOf('appimages=(assets/*.AppImage)')).toBeLessThan(on);
    expect(run.indexOf('all=(assets/*)')).toBeGreaterThan(on);
  });

  it('downloads both artifacts into one folder before the checks', () => {
    const downloads = steps.filter(uses('actions/download-artifact'));
    expect(downloads.map((step) => step.with)).toEqual([
      { name: 'mac-dmg', path: 'assets' },
      { name: 'linux-packages', path: 'assets' },
    ]);
    const gate = indexIn(steps, (step) => step.run?.includes('"v$version"') ?? false);
    for (const step of downloads) expect(steps.indexOf(step)).toBeLessThan(gate);
    expect(indexIn(steps, uses('actions/checkout'))).toBeLessThan(gate);
  });

  it('builds the notes with the tested helper, from files, and uploads with --clobber', () => {
    const run = release.run!;
    expect(run).toContain('sha256sum -- *');
    expect(run).toContain(
      'node scripts/release-notes.ts "$RUNNER_TEMP/old-notes.md" "$RUNNER_TEMP/checksums.txt" > "$RUNNER_TEMP/notes.md"',
    );
    expect(run).toContain(
      'gh release view "$tag" --json body -q .body > "$RUNNER_TEMP/old-notes.md"',
    );
    expect(run).toContain(
      'gh release edit "$tag" --notes-file "$RUNNER_TEMP/notes.md" --draft=false',
    );
    // An existing release is hidden while its files are replaced and published at the end.
    const existing = run.split('\n').map((line) => line.trim());
    const hide = existing.indexOf('gh release edit "$tag" --draft=true');
    const upload = existing.indexOf('gh release upload "$tag" assets/* --clobber');
    const show = existing.findIndex((line) => line.endsWith('--draft=false --latest="$newest"'));
    // Latest is read while the release is still published, before the draft edit hides it.
    const lookup = existing.findIndex((line) => line.includes('releases/latest'));
    expect(lookup).toBeGreaterThan(-1);
    expect(lookup).toBeLessThan(hide);
    expect(hide).toBeGreaterThan(-1);
    expect(hide).toBeLessThan(upload);
    expect(upload).toBeLessThan(show);
    expect(run).toContain(
      'gh release create "$tag" assets/* --verify-tag --title "$tag" --notes-file "$RUNNER_TEMP/notes.md"',
    );
    // A new release is created with its files, never created first and uploaded to after.
    const lines = run.split('\n').map((line) => line.trim());
    const create = lines.findIndex((line) => line.startsWith('gh release create'));
    const elseAt = lines.indexOf('else');
    expect(
      lines.slice(elseAt, lines.indexOf('fi')).some((l) => l.startsWith('gh release upload')),
    ).toBe(false);
    expect(create).toBeGreaterThan(elseAt);
    // No inline notes text and no inline checksum filtering: both belong to the helper.
    expect(run).not.toMatch(/--notes\s/);
    expect(source).not.toContain("grep -v '^SHA-256");
    const uploads = run.split('\n').filter((line) => line.includes('gh release upload'));
    expect(uploads.length).toBeGreaterThan(0);
    for (const line of uploads)
      expect(line.trim()).toBe('gh release upload "$tag" assets/* --clobber');
    expect(release.env).toEqual({
      GH_TOKEN: '${{ github.token }}',
      GH_REPO: '${{ github.repository }}',
    });
  });
});

describe('release pipeline invariants', () => {
  describe('single publisher', () => {
    it('holds for the workflow', () => {
      expect(singlePublisher(workflow)).toEqual([]);
      expect(mac.permissions).toEqual({ contents: 'read' });
      expect(linux.permissions).toEqual({ contents: 'read' });
      expect(workflow.permissions).toEqual({ contents: 'read' });
    });

    it('catches a build job that can write or runs gh release', () => {
      const writer = clone();
      writer.jobs.mac!.permissions = { contents: 'write' };
      expect(singlePublisher(writer)).toContain('mac can write');

      const inherits = clone();
      inherits.permissions = { contents: 'write' };
      delete inherits.jobs.linux!.permissions;
      expect(singlePublisher(inherits)).toEqual(
        expect.arrayContaining(['the workflow default can write', 'linux can write']),
      );

      const uploader = clone();
      uploader.jobs.linux!.steps.push({ run: 'gh release upload "$tag" release/*.deb' });
      expect(singlePublisher(uploader)).toContain('linux runs gh release');

      const readOnly = clone();
      readOnly.jobs.publish!.permissions = { contents: 'read' };
      expect(singlePublisher(readOnly)).toContain('publish does not have exactly contents: write');
    });
  });

  describe('no partial release', () => {
    it('holds for the workflow', () => {
      expect(noPartialRelease(workflow)).toEqual([]);
      expect([publish.needs].flat().sort()).toEqual(['linux', 'mac']);
    });

    it('catches a missing need or a status function in the condition', () => {
      const onlyMac = clone();
      onlyMac.jobs.publish!.needs = ['mac'];
      expect(noPartialRelease(onlyMac)).toContain("publish doesn't need linux");

      for (const status of ['always()', 'failure()', '!cancelled()']) {
        const broken = clone();
        broken.jobs.publish!.if = `${status} && (github.event_name == 'push' || inputs.publish)`;
        expect(noPartialRelease(broken)).toContain('publish.if overrides the success of its needs');
      }
    });

    it('catches a build that is allowed to fail', () => {
      const lenientJob = clone();
      lenientJob.jobs.linux!['continue-on-error'] = true;
      expect(noPartialRelease(lenientJob)).toContain('linux continues on error');

      const lenientStep = clone();
      lenientStep.jobs.mac!.steps[0]!['continue-on-error'] = true;
      expect(noPartialRelease(lenientStep)).toContain('a mac step continues on error');
    });
  });

  describe('a green tag always publishes', () => {
    it('holds for the workflow', () => {
      expect(greenTagPublishes(workflow)).toEqual([]);
      expect(runsWhen(publish, pushEvent)).toBe(true);
      expect(runsWhen(publish, dispatch(true))).toBe(true);
      expect(runsWhen(publish, dispatch(false))).toBe(false);
    });

    it('catches a condition that skips a push or publishes a dry run', () => {
      const pushNeedsInput = clone();
      pushNeedsInput.jobs.publish!.if = "github.event_name == 'push' && inputs.publish";
      expect(greenTagPublishes(pushNeedsInput)).toContain("publish doesn't run on a tag push");

      const dispatchOnly = clone();
      dispatchOnly.jobs.publish!.if = 'inputs.publish';
      expect(greenTagPublishes(dispatchOnly)).toContain("publish doesn't run on a tag push");

      const always = clone();
      delete always.jobs.publish!.if;
      expect(greenTagPublishes(always)).toContain('publish runs on a dispatch without publish');

      const skippedStep = clone();
      findIn(skippedStep.jobs.publish!.steps, runsGhRelease).if = 'inputs.publish';
      expect(greenTagPublishes(skippedStep)).toContain('a publish step has its own if');
    });

    it("refuses a condition the evaluator can't read rather than passing it", () => {
      expect(() => evaluate("success() && github.event_name == 'push'", pushEvent)).toThrow(
        "Function calls aren't supported",
      );
      expect(() => evaluate('github.ref_type', pushEvent)).toThrow('Unknown property');
    });
  });

  describe('version gate before any write', () => {
    it('holds for the workflow', () => {
      expect(versionGateFirst(workflow)).toEqual([]);
      const gate = indexIn(publish.steps, (step) => step.run?.includes('"v$version"') ?? false);
      expect(runsGhRelease(publish.steps[gate]!)).toBe(false);
      expect(gate).toBeLessThan(publish.steps.findIndex(runsGhRelease));
    });

    it('catches the checks moved after the release step, or dropped', () => {
      const moved = clone();
      const steps = moved.jobs.publish!.steps;
      const gate = steps.findIndex((step) => step.run?.includes('"v$version"'));
      steps.push(...steps.splice(gate, 1));
      expect(versionGateFirst(moved)).toContain(
        'publish checks the tag against the version after gh release',
      );

      const dropped = clone();
      dropped.jobs.publish!.steps.splice(gate, 1);
      expect(versionGateFirst(dropped)).toContain(
        'publish never checks the tag against the version',
      );
    });

    it('catches a gh release call ahead of the checks inside the same script', () => {
      const early = clone();
      const gate = early.jobs.publish!.steps.find((step) => step.run?.includes('"v$version"'))!;
      gate.run = `gh release upload "$GITHUB_REF_NAME" assets/* --clobber\n${gate.run}`;
      expect(versionGateFirst(early)).toContain('publish checks one .dmg after gh release');
    });

    it('catches a loosened file count', () => {
      const loose = clone();
      const gate = loose.jobs.publish!.steps.find((step) => step.run?.includes('"v$version"'))!;
      gate.run = gate.run!.replace('"${#debs[@]}" -ne 2', '"${#debs[@]}" -lt 1');
      expect(versionGateFirst(loose)).toContain('publish never checks two .deb');
    });
  });

  describe('secrets stay behind the approval', () => {
    it('holds for the workflow', () => {
      expect(secretsBehindApproval(workflow)).toEqual([]);
      expect(mac.environment).toBe('release');
      expect(linux.environment).toBeUndefined();
      expect(publish.environment).toBeUndefined();
    });

    it('catches a secret outside mac, a moved environment or a conditional cleanup', () => {
      const leaked = clone();
      findIn(leaked.jobs.publish!.steps, runsGhRelease).env!.GH_TOKEN = '${{ secrets.PAT }}';
      expect(secretsBehindApproval(leaked)).toContain('publish references a secret');

      const unguarded = clone();
      delete unguarded.jobs.mac!.environment;
      expect(secretsBehindApproval(unguarded)).toContain(
        'mac is not behind the release environment',
      );

      const linuxEnv = clone();
      linuxEnv.jobs.linux!.environment = 'release';
      expect(secretsBehindApproval(linuxEnv)).toContain('linux has an environment');

      const topLevel = clone();
      topLevel.env = { KEY: '${{ secrets.APPLE_API_KEY_ID }}' };
      expect(secretsBehindApproval(topLevel)).toContain('a secret outside the jobs');

      const jobEnv = clone();
      jobEnv.jobs.mac!.env = { KEY: '${{ secrets.APPLE_API_KEY_ID }}' };
      expect(secretsBehindApproval(jobEnv)).toContain('mac passes secrets through job env');

      const conditional = clone();
      conditional.jobs.mac!.steps.at(-1)!.if = 'success()';
      expect(secretsBehindApproval(conditional)).toContain(
        "mac's last step isn't an always() cleanup",
      );
    });
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkApprover, evaluate, type PolicyRequest, type Subject } from '../src/policy/evaluate.js';
import { parsePolicy, PolicyParseError } from '../src/policy/parse.js';

const fixture = (name: string) => readFileSync(`test/fixtures/policy/${name}.yaml`, 'utf8');
const policy = parsePolicy(fixture('example'), 'example.yaml');

const alice: Subject = { login: 'alice', teams: ['engineering'] };
const olu: Subject = { login: 'olu', teams: ['engineering', 'on-call'] };
const outsider: Subject = { login: 'mallory', teams: ['marketing'] };
const H = 3_600_000;

const temp = (over: Partial<PolicyRequest> = {}): PolicyRequest => ({
  action: 'temporary_access',
  requester: alice,
  repository: 'payments-api',
  role: 'write',
  durationMs: 4 * H,
  ...over,
});

function parseErrors(name: string) {
  try {
    parsePolicy(fixture(name), `${name}.yaml`);
  } catch (e) {
    if (e instanceof PolicyParseError) return e;
    throw e;
  }
  throw new Error('expected a parse error');
}

describe('parsePolicy', () => {
  it('parses the example policy, converting durations to milliseconds', () => {
    expect(policy.rules).toHaveLength(6);
    expect(policy.rules[0]?.max_duration).toBe(8 * H);
    expect(policy.emergency).toMatchObject({ max_role: 'write', max_duration: 2 * H, allow_admin: false, review_by: 'platform' });
  });

  it('accepts an empty policy', () => {
    expect(parsePolicy(fixture('minimal')).rules).toEqual([]);
  });

  it('gives the line and field of a bad value', () => {
    const e = parseErrors('invalid-duration');
    expect(e.problems).toEqual([{ line: 9, column: 19, field: 'rules[0].max_duration', message: 'must be a duration like 30m, 8h or 2d' }]);
    expect(e.message).toContain('invalid-duration.yaml:9:19 rules[0].max_duration: must be a duration like 30m, 8h or 2d');
  });

  it('reports an approver group that is not defined, at its line', () => {
    const e = parseErrors('invalid-approver');
    expect(e.problems).toEqual([{ line: 8, column: 15, field: 'rules[0].approver', message: 'approver group "platfrom" is not defined under "approvers"' }]);
  });

  it('reports fields missing for, or not applying to, an action', () => {
    const e = parseErrors('invalid-fields');
    expect(e.problems.map((p) => `${p.line} ${p.field}: ${p.message}`)).toEqual([
      '5 rules[0]: temporary_access rules need "max_duration"',
      '13 rules[1].roles: "roles" does not apply to create_repository rules',
    ]);
  });

  it('reports YAML syntax errors with a line number', () => {
    const e = parseErrors('invalid-yaml');
    expect(e.problems[0]?.line).toBeGreaterThan(0);
    expect(e.problems[0]?.message).toMatch(/^YAML: /);
  });

  it('rejects unknown keys and the wrong version', () => {
    expect(() => parsePolicy('version: 2\napprovers: {}\nrules: []\n')).toThrow(PolicyParseError);
    expect(() => parsePolicy('version: 1\napprovers: {}\nrules: []\nextra: true\n')).toThrow(/extra|Unrecognized/i);
  });
});

describe('evaluate', () => {
  it('allows a matching request and names the approver group', () => {
    expect(evaluate(policy, temp())).toEqual({ allowed: true, approver: 'platform', matched: 0 });
  });

  it('uses the first matching rule: admin goes to the second rule and security', () => {
    expect(evaluate(policy, temp({ role: 'admin', durationMs: H }))).toEqual({ allowed: true, approver: 'security', matched: 1 });
  });

  it('allows creating a private repository with no approval', () => {
    expect(evaluate(policy, { action: 'create_repository', requester: alice, visibility: 'private' })).toMatchObject({ allowed: true, approver: 'none' });
  });

  it('matches repository patterns', () => {
    const r = (repository: string) => evaluate(policy, { action: 'repository_access', requester: alice, repository, role: 'write' }).allowed;
    expect([r('svc-billing'), r('payments-api'), r('website')]).toEqual([true, true, false]);
  });

  it('refuses with the reason when the duration is too long', () => {
    const v = evaluate(policy, temp({ durationMs: 10 * H }));
    expect(v).toMatchObject({ allowed: false, reason: 'No rule allows write access to payments-api for 10h: 10h is longer than the 8h allowed' });
  });

  it('refuses a request no rule matches, and names the rule that would be needed', () => {
    const v = evaluate(policy, { action: 'create_repository', requester: alice, visibility: 'public' });
    expect(v.allowed).toBe(false);
    if (v.allowed) return;
    expect(v.reason).toBe('No rule allows create a public repository: visibility public is not one of private, internal');
    expect(v.neededRule).toBe('- action: create_repository\n  who: { github_team: engineering }\n  visibility: [public]\n  approver: <group>');
  });

  it('refuses someone no rule covers', () => {
    const v = evaluate(policy, temp({ requester: outsider }));
    expect(v).toMatchObject({ allowed: false, reason: 'No rule allows mallory to ask for write access to payments-api for 4h' });
  });

  it('refuses temporary access without a duration', () => {
    const { durationMs: _d, ...noDuration } = temp();
    expect(evaluate(policy, noDuration)).toMatchObject({ allowed: false, reason: expect.stringContaining('a duration is required') });
  });
});

describe('emergency', () => {
  const em = (over: Partial<PolicyRequest> = {}) => evaluate(policy, temp({ requester: olu, emergency: true, durationMs: H, ...over }));

  it('allows within the cap, with no approver and a review group', () => {
    expect(em()).toEqual({ allowed: true, approver: 'none', matched: 'emergency', reviewBy: 'platform' });
  });

  it('refuses above the duration cap', () => {
    expect(em({ durationMs: 3 * H })).toEqual({ allowed: false, reason: 'Emergency access is capped at 2h' });
  });

  it('refuses above the role cap', () => {
    expect(em({ role: 'maintain' })).toEqual({ allowed: false, reason: 'Emergency access is capped at write' });
  });

  it('refuses admin unless allow_admin is true', () => {
    expect(em({ role: 'admin' })).toEqual({ allowed: false, reason: 'Emergency access cannot grant admin in this organization' });
    const withAdmin = parsePolicy(fixture('emergency-admin'));
    expect(evaluate(withAdmin, temp({ requester: olu, emergency: true, role: 'admin', durationMs: H }))).toMatchObject({ allowed: true });
    // allow_admin does not lift the cap for maintain.
    expect(evaluate(withAdmin, temp({ requester: olu, emergency: true, role: 'maintain', durationMs: H }))).toMatchObject({ allowed: false });
  });

  it('refuses people outside the emergency group', () => {
    expect(em({ requester: alice })).toEqual({ allowed: false, reason: 'You are not in the group allowed to use emergency access' });
  });
});

describe('checkApprover', () => {
  const lead: Subject = { login: 'bob', teams: ['platform-leads'] };

  it('accepts a member of the approver group', () => {
    expect(checkApprover(policy, 'platform', 'alice', lead)).toEqual({ ok: true });
    expect(checkApprover(policy, 'security', 'alice', { login: 'sam-sec', teams: [] })).toEqual({ ok: true });
  });

  it('refuses self-approval even for a member of the group', () => {
    expect(checkApprover(policy, 'platform', 'bob', lead)).toEqual({ ok: false, reason: 'You cannot approve your own request' });
    expect(checkApprover(policy, 'platform', 'BOB', lead)).toMatchObject({ ok: false });
  });

  it('refuses someone outside the group', () => {
    expect(checkApprover(policy, 'platform', 'alice', { login: 'carol', teams: ['engineering'] })).toEqual({ ok: false, reason: 'carol is not in the approver group platform' });
  });
});

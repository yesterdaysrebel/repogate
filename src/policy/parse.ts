import { isNode, LineCounter, parseDocument, type Document } from 'yaml';
import { PolicySchema, RULE_FIELDS, type Policy, type Rule } from './schema.js';

export interface PolicyProblem {
  /** 1-based; 0 when the position is unknown. */
  readonly line: number;
  readonly column: number;
  /** Field path, for example `rules[2].max_duration`. Empty for the whole file. */
  readonly field: string;
  readonly message: string;
}

export class PolicyParseError extends Error {
  constructor(
    readonly file: string,
    readonly problems: readonly PolicyProblem[],
  ) {
    super(
      `Invalid policy file ${file}:\n` +
        problems.map((p) => `  ${file}:${p.line}:${p.column} ${p.field ? `${p.field}: ` : ''}${p.message}`).join('\n'),
    );
    this.name = 'PolicyParseError';
  }
}

function fieldName(path: ReadonlyArray<PropertyKey>): string {
  return path.reduce<string>((acc, key) => (typeof key === 'number' ? `${acc}[${key}]` : acc ? `${acc}.${String(key)}` : String(key)), '');
}

/** Finds the line of the deepest node that exists along `path`. */
function locate(doc: Document, lines: LineCounter, path: ReadonlyArray<PropertyKey>): { line: number; col: number } {
  for (let depth = path.length; depth >= 0; depth--) {
    const node = depth === 0 ? doc.contents : doc.getIn(path.slice(0, depth) as unknown[], true);
    if (isNode(node) && node.range) return lines.linePos(node.range[0]);
  }
  return { line: 0, col: 0 };
}

/** Checks that each rule has the fields its action needs, and that approver groups exist. */
function crossCheck(policy: Policy): Array<{ path: Array<string | number>; message: string }> {
  const issues: Array<{ path: Array<string | number>; message: string }> = [];
  const groups = new Set(Object.keys(policy.approvers));
  policy.rules.forEach((rule, i) => {
    const spec = RULE_FIELDS[rule.action];
    for (const f of spec.required) {
      if (rule[f] === undefined) issues.push({ path: ['rules', i], message: `${rule.action} rules need "${f}"` });
    }
    for (const f of ['repositories', 'roles', 'max_duration', 'visibility', 'teams'] as const satisfies ReadonlyArray<keyof Rule>) {
      if (rule[f] !== undefined && !spec.allowed.includes(f)) {
        issues.push({ path: ['rules', i, f], message: `"${f}" does not apply to ${rule.action} rules` });
      }
    }
    if (rule.approver !== 'none' && !groups.has(rule.approver)) {
      issues.push({ path: ['rules', i, 'approver'], message: `approver group "${rule.approver}" is not defined under "approvers"` });
    }
  });
  if (policy.emergency && !groups.has(policy.emergency.review_by)) {
    issues.push({ path: ['emergency', 'review_by'], message: `approver group "${policy.emergency.review_by}" is not defined under "approvers"` });
  }
  return issues;
}

/**
 * Parses and validates a policy file. Throws {@link PolicyParseError} with a
 * line, column and field for each problem.
 */
export function parsePolicy(text: string, file = 'policy.yaml'): Policy {
  const lines = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lines, prettyErrors: true, uniqueKeys: true });

  if (doc.errors.length) {
    throw new PolicyParseError(
      file,
      doc.errors.map((e) => {
        const pos = e.linePos?.[0] ?? { line: 0, col: 0 };
        return { line: pos.line, column: pos.col, field: '', message: `YAML: ${e.message.split('\n')[0]}` };
      }),
    );
  }

  const result = PolicySchema.safeParse(doc.toJS());
  if (!result.success) {
    throw new PolicyParseError(
      file,
      result.error.issues.map((issue) => {
        const pos = locate(doc, lines, issue.path);
        return { line: pos.line, column: pos.col, field: fieldName(issue.path), message: issue.message };
      }),
    );
  }

  const cross = crossCheck(result.data);
  if (cross.length) {
    throw new PolicyParseError(
      file,
      cross.map((c) => {
        const pos = locate(doc, lines, c.path);
        return { line: pos.line, column: pos.col, field: fieldName(c.path), message: c.message };
      }),
    );
  }
  return result.data;
}

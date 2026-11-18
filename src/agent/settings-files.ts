import { isMap, isSeq, parseDocument, YAMLSeq, type Document, type YAMLMap } from 'yaml';

/**
 * Edits safe-settings files (`.github/repos/<repo>.yml`) the way a person
 * would: change only the entry concerned and keep everything else, including
 * comments and order. safe-settings reverts anything not in these files
 * (spike S3), so every RepoGate change is written here before it is applied.
 */

export type Permission = 'pull' | 'triage' | 'push' | 'maintain' | 'admin';

/** Repository settings for a new repository's safe-settings file. */
export function newRepositoryFile(input: { name: string; visibility: string; description?: string; team?: string; teamPermission?: Permission }): string {
  const doc = parseDocument('# Managed by safe-settings. Created through RepoGate.\n');
  doc.contents = doc.createNode({
    repository: {
      name: input.name,
      visibility: input.visibility,
      ...(input.description !== undefined && { description: input.description }),
    },
    ...(input.team && { teams: [{ name: input.team, permission: input.teamPermission ?? 'maintain' }] }),
  }) as unknown as typeof doc.contents;
  return doc.toString();
}

/**
 * A safe-settings file for a repository that has none yet, listing the
 * access it has **now**. Without this, adding one person to a new file would
 * make safe-settings remove everyone else's direct access (spike S3).
 */
export function seedRepositoryFile(name: string, access: { collaborators: ReadonlyArray<{ username: string; permission: Permission }>; teams: ReadonlyArray<{ name: string; permission: Permission }> }): string {
  const doc = parseDocument('# Managed by safe-settings. Started by RepoGate from the access this repository had.\n');
  doc.contents = doc.createNode({
    repository: { name },
    collaborators: access.collaborators.map((c) => ({ username: c.username, permission: c.permission })),
    teams: access.teams.map((t) => ({ name: t.name, permission: t.permission })),
  }) as unknown as typeof doc.contents;
  return doc.toString();
}

function listOf(doc: Document, key: 'collaborators' | 'teams'): YAMLSeq {
  const existing = doc.get(key, true);
  if (isSeq(existing)) return existing;
  const seq = new YAMLSeq();
  doc.set(key, seq);
  return seq;
}

function setEntry(text: string, key: 'collaborators' | 'teams', idField: 'username' | 'name', id: string, permission: Permission | undefined): string {
  const doc = parseDocument(text);
  if (doc.errors.length) throw new Error(`Cannot edit a safe-settings file with YAML errors: ${doc.errors[0]!.message}`);
  if (doc.contents !== null && !isMap(doc.contents)) throw new Error('A safe-settings file must be a YAML mapping');
  const seq = listOf(doc, key);
  const index = seq.items.findIndex((item) => isMap(item) && String((item as YAMLMap).get(idField)).toLowerCase() === id.toLowerCase());

  if (permission === undefined) {
    if (index >= 0) seq.items.splice(index, 1);
  } else if (index >= 0) {
    (seq.items[index] as YAMLMap).set('permission', permission);
  } else {
    seq.items.push(doc.createNode({ [idField]: id, permission }));
  }
  return doc.toString();
}

/** Sets a person's permission on a repository; `undefined` removes the entry. */
export function setCollaborator(text: string, username: string, permission: Permission | undefined): string {
  return setEntry(text, 'collaborators', 'username', username, permission);
}

/** Sets a team's permission on a repository; `undefined` removes the entry. */
export function setTeam(text: string, team: string, permission: Permission | undefined): string {
  return setEntry(text, 'teams', 'name', team, permission);
}

/** Sets or clears `repository.archived`, which safe-settings' archive plugin applies. */
export function setArchived(text: string, archived: boolean): string {
  const doc = parseDocument(text);
  if (doc.errors.length) throw new Error(`Cannot edit a safe-settings file with YAML errors: ${doc.errors[0]!.message}`);
  if (archived) doc.setIn(['repository', 'archived'], true);
  else if (doc.hasIn(['repository', 'archived'])) doc.deleteIn(['repository', 'archived']);
  return doc.toString();
}

/** The permission a person currently has in the file, if any. */
export function collaboratorPermission(text: string, username: string): Permission | undefined {
  const doc = parseDocument(text);
  const seq = doc.get('collaborators', true);
  if (!isSeq(seq)) return undefined;
  const entry = seq.items.find((i) => isMap(i) && String((i as YAMLMap).get('username')).toLowerCase() === username.toLowerCase());
  return entry ? ((entry as YAMLMap).get('permission') as Permission) : undefined;
}

/**
 * Expiry of temporary access (spike S3 case 4b): put back the permission the
 * person had before the grant, or remove the entry only if they had none.
 * safe-settings then restores, rather than removes, their access.
 */
export function restorePrevious(text: string, username: string, previous: Permission | undefined): string {
  return setCollaborator(text, username, previous);
}

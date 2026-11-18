import { RequestError } from 'octokit';
import type { GitHubClient } from '../github/client.js';

/**
 * The changes the agent can make on GitHub. Every operation checks the
 * current state first, so running it twice has the same effect as once:
 * a repository that already exists with the requested settings is a success.
 *
 * There is deliberately no operation that changes organization roles: the
 * access app's Members permission could make anyone an owner (spike S2).
 */
export interface GitHubOperations {
  createRepository(input: CreateRepositoryInput): Promise<{ outcome: 'created' | 'already_exists'; url: string }>;
  /** For integration tests only; no job type maps to it. */
  deleteRepository(name: string): Promise<{ outcome: 'deleted' | 'not_found' }>;
  repositoryExists(name: string): Promise<boolean>;
  /** Gives a person a role on a repository; someone outside the organization gets an invitation. */
  addCollaborator(input: { repository: string; username: string; permission: TeamPermission }): Promise<{ outcome: 'granted' | 'invited' }>;
  removeCollaborator(input: { repository: string; username: string }): Promise<{ outcome: 'removed' | 'not_found' }>;
  /** A person's direct role on a repository, if any (not counting teams or the organization's base role). */
  collaboratorPermission(input: { repository: string; username: string }): Promise<TeamPermission | undefined>;
  addTeamMember(input: { team: string; username: string; role: 'member' | 'maintainer' }): Promise<{ outcome: 'active' | 'pending' }>;
  removeTeamMember(input: { team: string; username: string }): Promise<{ outcome: 'removed' | 'not_member' }>;
  teamMembership(input: { team: string; username: string }): Promise<{ role: 'member' | 'maintainer'; state: 'active' | 'pending' } | undefined>;
  grantTeamRepository(input: { team: string; repository: string; permission: TeamPermission }): Promise<{ outcome: 'granted' }>;
  revokeTeamRepository(input: { team: string; repository: string }): Promise<{ outcome: 'removed' | 'not_found' }>;
  teamPermission(input: { team: string; repository: string }): Promise<TeamPermission | undefined>;
  /** Current direct collaborators and teams, to seed a new safe-settings file (record 0006). */
  repositoryAccess(repository: string): Promise<RepositoryAccess>;
  archiveRepository(input: { repository: string }): Promise<{ outcome: 'archived' | 'already_archived' }>;
  isArchived(repository: string): Promise<boolean>;
}

export interface RepositoryAccess {
  readonly collaborators: ReadonlyArray<{ username: string; permission: TeamPermission }>;
  readonly teams: ReadonlyArray<{ name: string; permission: TeamPermission }>;
}

/** GitHub reports role names; safe-settings and the API take permission names. */
export function permissionFromRoleName(role: string | undefined, fallback?: { admin?: boolean; maintain?: boolean; push?: boolean; triage?: boolean; pull?: boolean }): TeamPermission | undefined {
  switch (role) {
    case 'admin':
      return 'admin';
    case 'maintain':
      return 'maintain';
    case 'write':
    case 'push':
      return 'push';
    case 'triage':
      return 'triage';
    case 'read':
    case 'pull':
      return 'pull';
  }
  if (!fallback) return undefined;
  if (fallback.admin) return 'admin';
  if (fallback.maintain) return 'maintain';
  if (fallback.push) return 'push';
  if (fallback.triage) return 'triage';
  if (fallback.pull) return 'pull';
  return undefined;
}

export interface CreateRepositoryInput {
  readonly name: string;
  readonly visibility: 'private' | 'internal' | 'public';
  readonly description?: string;
  /** Template repository, `repo` (same organization) or `owner/repo`. */
  readonly template?: string;
}

export type TeamPermission = 'pull' | 'triage' | 'push' | 'maintain' | 'admin';

/** The request cannot succeed as asked; retrying will not help. */
export class OperationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OperationError';
  }
}

export class NotImplementedError extends OperationError {
  constructor(what: string) {
    super(`${what} is not available yet`);
    this.name = 'NotImplementedError';
  }
}

/** Repositories RepoGate must never change: the policy and settings repositories (record 0003). */
export class ProtectedTargets {
  private readonly names: Set<string>;
  constructor(repositories: readonly string[]) {
    this.names = new Set(repositories.map((r) => r.toLowerCase()));
  }
  assertAllowed(repository: string): void {
    if (this.names.has(repository.toLowerCase())) {
      throw new OperationError(`RepoGate does not change its own policy or settings repository (${repository})`);
    }
  }
}

const isStatus = (e: unknown, status: number) => e instanceof RequestError && e.status === status;

export class OctokitOperations implements GitHubOperations {
  constructor(
    private readonly options: { client: GitHubClient; org: string; protectedTargets: ProtectedTargets },
  ) {}

  /** Whether a repository with this name exists (used to check names while the form is open). */
  async repositoryExists(name: string): Promise<boolean> {
    return (await this.getRepository(name)) !== undefined;
  }

  private async getRepository(name: string) {
    try {
      const { data } = await this.options.client.request('GET /repos/{owner}/{repo}', { owner: this.options.org, repo: name });
      return data;
    } catch (e) {
      if (isStatus(e, 404)) return undefined;
      throw e;
    }
  }

  private sameOrConflict(existing: { visibility?: string; html_url: string }, input: CreateRepositoryInput) {
    if (existing.visibility !== input.visibility) {
      throw new OperationError(`Repository ${input.name} already exists as ${existing.visibility ?? 'unknown'}, not ${input.visibility}`);
    }
    return { outcome: 'already_exists' as const, url: existing.html_url };
  }

  async createRepository(input: CreateRepositoryInput) {
    this.options.protectedTargets.assertAllowed(input.name);
    const existing = await this.getRepository(input.name);
    if (existing) return this.sameOrConflict(existing, input);
    try {
      if (input.template) {
        const [owner, repo] = input.template.includes('/') ? input.template.split('/', 2) : [this.options.org, input.template];
        const { data } = await this.options.client.request('POST /repos/{template_owner}/{template_repo}/generate', {
          template_owner: owner!,
          template_repo: repo!,
          owner: this.options.org,
          name: input.name,
          private: input.visibility !== 'public',
          ...(input.description !== undefined && { description: input.description }),
        });
        // Generating from a template only knows private or public; set internal afterwards.
        if (input.visibility === 'internal') {
          await this.options.client.request('PATCH /repos/{owner}/{repo}', { owner: this.options.org, repo: input.name, visibility: 'internal' as 'private' });
        }
        return { outcome: 'created' as const, url: data.html_url };
      }
      const { data } = await this.options.client.request('POST /orgs/{org}/repos', {
        org: this.options.org,
        name: input.name,
        // GitHub accepts "internal" for organizations on Enterprise Cloud;
        // Octokit's types only list private and public.
        visibility: input.visibility as 'private' | 'public',
        ...(input.description !== undefined && { description: input.description }),
      });
      return { outcome: 'created' as const, url: data.html_url };
    } catch (e) {
      // A retried POST whose first attempt succeeded, or a race with a person:
      // GitHub says the name exists. Check what is there instead of failing.
      if (isStatus(e, 422)) {
        const now = await this.getRepository(input.name);
        if (now) return this.sameOrConflict(now, input);
        throw new OperationError(`GitHub refused to create ${input.name}: ${(e as RequestError).message}`);
      }
      throw e;
    }
  }

  async deleteRepository(name: string) {
    this.options.protectedTargets.assertAllowed(name);
    try {
      await this.options.client.request('DELETE /repos/{owner}/{repo}', { owner: this.options.org, repo: name });
      return { outcome: 'deleted' as const };
    } catch (e) {
      if (isStatus(e, 404)) return { outcome: 'not_found' as const };
      throw e;
    }
  }

  private get org() {
    return this.options.org;
  }

  async addCollaborator(input: { repository: string; username: string; permission: TeamPermission }) {
    this.options.protectedTargets.assertAllowed(input.repository);
    try {
      const res = await this.options.client.request('PUT /repos/{owner}/{repo}/collaborators/{username}', { owner: this.org, repo: input.repository, username: input.username, permission: input.permission });
      // 201: an invitation was created (outside collaborator); 204: access given or updated (spike S3: same either way).
      return { outcome: res.status === 201 ? ('invited' as const) : ('granted' as const) };
    } catch (e) {
      if (isStatus(e, 404)) throw new OperationError(`Repository ${input.repository} or user ${input.username} was not found`);
      if (isStatus(e, 422)) throw new OperationError(`GitHub refused to give ${input.username} access: ${(e as RequestError).message}`);
      throw e;
    }
  }

  async removeCollaborator(input: { repository: string; username: string }) {
    this.options.protectedTargets.assertAllowed(input.repository);
    if ((await this.collaboratorPermission(input)) === undefined) return { outcome: 'not_found' as const };
    await this.options.client.request('DELETE /repos/{owner}/{repo}/collaborators/{username}', { owner: this.org, repo: input.repository, username: input.username });
    return { outcome: 'removed' as const };
  }

  async collaboratorPermission(input: { repository: string; username: string }): Promise<TeamPermission | undefined> {
    // Direct collaborators only: the organization's base role and team roles are not ours to change here.
    const list = await this.options.client.paginate('GET /repos/{owner}/{repo}/collaborators', { owner: this.org, repo: input.repository, affiliation: 'direct', per_page: 100 });
    const hit = list.find((c) => c.login.toLowerCase() === input.username.toLowerCase());
    return hit ? permissionFromRoleName(hit.role_name, hit.permissions) : undefined;
  }

  async addTeamMember(input: { team: string; username: string; role: 'member' | 'maintainer' }) {
    try {
      const { data } = await this.options.client.request('PUT /orgs/{org}/teams/{team_slug}/memberships/{username}', { org: this.org, team_slug: input.team, username: input.username, role: input.role });
      return { outcome: data.state === 'pending' ? ('pending' as const) : ('active' as const) };
    } catch (e) {
      if (isStatus(e, 404)) throw new OperationError(`Team ${input.team} or user ${input.username} was not found`);
      if (isStatus(e, 422)) throw new OperationError(`GitHub refused to add ${input.username} to ${input.team}: ${(e as RequestError).message}`);
      throw e;
    }
  }

  async removeTeamMember(input: { team: string; username: string }) {
    if (!(await this.teamMembership(input))) return { outcome: 'not_member' as const };
    await this.options.client.request('DELETE /orgs/{org}/teams/{team_slug}/memberships/{username}', { org: this.org, team_slug: input.team, username: input.username });
    return { outcome: 'removed' as const };
  }

  async teamMembership(input: { team: string; username: string }) {
    try {
      const { data } = await this.options.client.request('GET /orgs/{org}/teams/{team_slug}/memberships/{username}', { org: this.org, team_slug: input.team, username: input.username });
      return { role: data.role === 'maintainer' ? ('maintainer' as const) : ('member' as const), state: data.state === 'pending' ? ('pending' as const) : ('active' as const) };
    } catch (e) {
      if (isStatus(e, 404)) return undefined;
      throw e;
    }
  }

  async revokeTeamRepository(input: { team: string; repository: string }) {
    this.options.protectedTargets.assertAllowed(input.repository);
    if ((await this.teamPermission(input)) === undefined) return { outcome: 'not_found' as const };
    await this.options.client.request('DELETE /orgs/{org}/teams/{team_slug}/repos/{owner}/{repo}', { org: this.org, team_slug: input.team, owner: this.org, repo: input.repository });
    return { outcome: 'removed' as const };
  }

  async teamPermission(input: { team: string; repository: string }): Promise<TeamPermission | undefined> {
    const teams = await this.options.client.paginate('GET /repos/{owner}/{repo}/teams', { owner: this.org, repo: input.repository, per_page: 100 });
    const hit = teams.find((t) => t.slug === input.team);
    return hit ? permissionFromRoleName(hit.permission) : undefined;
  }

  async repositoryAccess(repository: string): Promise<RepositoryAccess> {
    const [collabs, teams] = await Promise.all([
      this.options.client.paginate('GET /repos/{owner}/{repo}/collaborators', { owner: this.org, repo: repository, affiliation: 'direct', per_page: 100 }),
      this.options.client.paginate('GET /repos/{owner}/{repo}/teams', { owner: this.org, repo: repository, per_page: 100 }),
    ]);
    return {
      collaborators: collabs.map((c) => ({ username: c.login, permission: permissionFromRoleName(c.role_name, c.permissions) ?? 'pull' })),
      teams: teams.map((t) => ({ name: t.slug, permission: permissionFromRoleName(t.permission) ?? 'pull' })),
    };
  }
  /** Idempotent: GitHub answers 204 whether or not the team already had this permission (spike S3 case 5). */
  async grantTeamRepository(input: { team: string; repository: string; permission: TeamPermission }) {
    this.options.protectedTargets.assertAllowed(input.repository);
    try {
      await this.options.client.request('PUT /orgs/{org}/teams/{team_slug}/repos/{owner}/{repo}', {
        org: this.options.org,
        team_slug: input.team,
        owner: this.options.org,
        repo: input.repository,
        permission: input.permission,
      });
      return { outcome: 'granted' as const };
    } catch (e) {
      if (isStatus(e, 404)) throw new OperationError(`Team ${input.team} or repository ${input.repository} was not found`);
      throw e;
    }
  }
  async isArchived(repository: string): Promise<boolean> {
    const repo = await this.getRepository(repository);
    if (!repo) throw new OperationError(`Repository ${repository} was not found`);
    return Boolean(repo.archived);
  }

  async archiveRepository(input: { repository: string }) {
    this.options.protectedTargets.assertAllowed(input.repository);
    if (await this.isArchived(input.repository)) return { outcome: 'already_archived' as const };
    await this.options.client.request('PATCH /repos/{owner}/{repo}', { owner: this.org, repo: input.repository, archived: true });
    return { outcome: 'archived' as const };
  }
}

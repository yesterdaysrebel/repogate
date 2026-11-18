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
  addCollaborator(input: { repository: string; username: string; permission: string }): Promise<never>;
  addTeamMember(input: { team: string; username: string }): Promise<never>;
  grantTeamRepository(input: { team: string; repository: string; permission: TeamPermission }): Promise<{ outcome: 'granted' }>;
  archiveRepository(input: { repository: string }): Promise<never>;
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

  async addCollaborator(): Promise<never> {
    throw new NotImplementedError('Adding a collaborator');
  }
  async addTeamMember(): Promise<never> {
    throw new NotImplementedError('Adding a team member');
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
  async archiveRepository(): Promise<never> {
    throw new NotImplementedError('Archiving a repository');
  }
}

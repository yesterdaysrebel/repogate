import type { Logger } from '../logger.js';
import type { Directory } from '../policy/requests.js';
import type { GitHubClient } from './client.js';

/**
 * GitHub team membership, for policy checks. Uses GraphQL's
 * `teams(userLogins:)` so one call answers "which teams is this person in".
 * Results are cached briefly; both the control plane and the agent look the
 * person up again on every request after the cache expires.
 */
export class GitHubDirectory implements Directory {
  private readonly cache = new Map<string, { teams: string[]; until: number }>();
  private readonly members = new Map<string, { logins: string[]; until: number }>();

  constructor(private readonly options: { client: GitHubClient; org: string; logger: Logger; ttlMs?: number; now?: () => number }) {}

  async teamsOf(login: string): Promise<string[]> {
    const now = this.options.now?.() ?? Date.now();
    const key = login.toLowerCase();
    const hit = this.cache.get(key);
    if (hit && hit.until > now) return hit.teams;

    const teams: string[] = [];
    let after: string | null = null;
    do {
      const res: TeamsPage = await this.options.client.graphql(
        `query($org: String!, $login: String!, $after: String) {
          organization(login: $org) {
            teams(first: 100, userLogins: [$login], after: $after) {
              nodes { slug }
              pageInfo { hasNextPage endCursor }
            }
          }
        }`,
        { org: this.options.org, login, after },
      );
      const page = res.organization?.teams;
      teams.push(...(page?.nodes ?? []).map((n) => n.slug));
      after = page?.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
    } while (after);

    this.cache.set(key, { teams, until: now + (this.options.ttlMs ?? 60_000) });
    this.options.logger.debug({ login, teams }, 'team membership looked up');
    return teams;
  }

  async membersOf(team: string): Promise<string[]> {
    const now = this.options.now?.() ?? Date.now();
    const hit = this.members.get(team);
    if (hit && hit.until > now) return hit.logins;
    const list = await this.options.client.paginate('GET /orgs/{org}/teams/{team_slug}/members', { org: this.options.org, team_slug: team, per_page: 100 });
    const logins = list.map((m) => m.login);
    this.members.set(team, { logins, until: now + (this.options.ttlMs ?? 60_000) });
    return logins;
  }
}

interface TeamsPage {
  organization: { teams: { nodes: Array<{ slug: string }>; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } | null;
}

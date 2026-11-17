/**
 * Links between chat users and GitHub logins (record 0004). A person links
 * once with GitHub's device flow (S1-05/S2); policy checks always use the
 * GitHub login, never the chat identity.
 */
export interface IdentityLinks {
  githubLogin(workspaceId: string, chatUserId: string): Promise<string | undefined>;
  link(workspaceId: string, chatUserId: string, githubLogin: string): Promise<void>;
}

export class InMemoryIdentityLinks implements IdentityLinks {
  private readonly links = new Map<string, string>();

  async githubLogin(workspaceId: string, chatUserId: string): Promise<string | undefined> {
    return this.links.get(`${workspaceId}/${chatUserId}`);
  }

  async link(workspaceId: string, chatUserId: string, githubLogin: string): Promise<void> {
    this.links.set(`${workspaceId}/${chatUserId}`, githubLogin);
  }
}

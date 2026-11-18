/**
 * Links between chat users and GitHub logins (record 0004). A person links
 * once with GitHub's device flow (S1-05/S2); policy checks always use the
 * GitHub login, never the chat identity.
 */
export interface IdentityLinks {
  githubLogin(workspaceId: string, chatUserId: string): Promise<string | undefined>;
  link(workspaceId: string, chatUserId: string, githubLogin: string): Promise<void>;
  /** Chat users linked to a GitHub login (case-insensitive), to reach approvers. */
  chatUsers(githubLogin: string): Promise<Array<{ workspaceId: string; chatUserId: string }>>;
}

export class InMemoryIdentityLinks implements IdentityLinks {
  private readonly links = new Map<string, string>();

  async githubLogin(workspaceId: string, chatUserId: string): Promise<string | undefined> {
    return this.links.get(`${workspaceId}/${chatUserId}`);
  }

  async link(workspaceId: string, chatUserId: string, githubLogin: string): Promise<void> {
    this.links.set(`${workspaceId}/${chatUserId}`, githubLogin);
  }

  async chatUsers(githubLogin: string): Promise<Array<{ workspaceId: string; chatUserId: string }>> {
    const out: Array<{ workspaceId: string; chatUserId: string }> = [];
    for (const [key, login] of this.links) {
      if (login.toLowerCase() !== githubLogin.toLowerCase()) continue;
      const [workspaceId = '', chatUserId = ''] = key.split('/');
      out.push({ workspaceId, chatUserId });
    }
    return out;
  }
}

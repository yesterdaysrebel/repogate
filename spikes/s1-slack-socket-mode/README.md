# Spike S1: Slack Socket Mode (S0-04)

Throwaway code for [spike S1](../../PLAN.md#s1--slack-socket-mode-half-a-day). It is not part of the product and is deleted once the report in `docs/spikes/` is merged.

**Questions:** Does a Socket Mode app receive slash commands, modal submissions and button clicks with no public address? Does it reconnect by itself after a network drop? Can the app be created from a manifest?

## Needs

- The Slack test workspace (P-04).
- Docker. Node is not needed on the host.

## Steps

1. **Create the app from the manifest.** At <https://api.slack.com/apps>, choose **Create New App → From a manifest**, pick the test workspace and paste [manifest.yaml](manifest.yaml). Note whether it is created without edits (question 3).
2. **Get the tokens.**
   - **Basic Information → App-Level Tokens → Generate**, scope `connections:write`. This is the `xapp-…` token.
   - **Install App → Install to Workspace**. Copy the **Bot User OAuth Token** (`xoxb-…`).
3. **Create `.env`** in this folder (it is git-ignored):
   ```
   SLACK_APP_TOKEN=xapp-...
   SLACK_BOT_TOKEN=xoxb-...
   ```
4. **Start the app:** `./run.sh`. Wait for `socket_connected` and `app_started`.
5. **Event test.** In a channel, invite the bot (`/invite @repogate-spike`), then:
   - Run `/repogate-spike` → a form opens (`slash_command` logged).
   - Enter a name and submit → a message with an **Approve** button appears (`modal_submission` logged).
   - Click **Approve** → the message changes to "Approved by …" (`button_click` logged).
6. **Reconnection test.** In a second terminal, run `./cut-network.sh 60`. While it is cut, run `/repogate-spike` once and note what Slack shows. After the network returns, without restarting the app, check the log for `socket_reconnecting` then `socket_connected`, and repeat step 5.
7. **Record the results** in `docs/spikes/S1-slack-socket-mode.md`, attaching `spike-events.log`.
8. **Clean up:** delete the Slack app and revoke its tokens.

## Pass

All three event types arrive; reconnection happens without a restart; the manifest works without edits.

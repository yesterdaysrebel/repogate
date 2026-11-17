import { App, LogLevel, SocketModeReceiver, type Logger as BoltLogger } from '@slack/bolt';
import type { Logger } from '../../logger.js';
import type {
  ChatAdapter,
  ChatUser,
  CommandEvent,
  DecisionEvent,
  DecisionRequest,
  Destination,
  Form,
  FormResponse,
  FormSubmitEvent,
  FormTrigger,
  MessageContent,
  MessageRef,
} from '../chat/index.js';
import { APPROVE_ACTION, DENY_ACTION, fallbackText, parseCommand, readValues, toBlocks, toErrors, toModal, type ViewStateValues } from './blocks.js';

export const SLACK_ADAPTER_NAME = 'slack';

export type SlackConnectionState = 'starting' | 'connected' | 'reconnecting' | 'disconnected';

/**
 * Slack adapter in Socket Mode (record 0004): an outbound WebSocket, so a
 * self-hosted install needs no public address. Spike S1 showed it reconnects
 * by itself; the connection state is exposed for the health endpoint.
 */
export class SlackAdapter implements ChatAdapter {
  readonly name = SLACK_ADAPTER_NAME;
  private readonly app: App;
  private readonly receiver: SocketModeReceiver;
  private state: SlackConnectionState = 'starting';
  private readonly forms = new Map<string, readonly string[]>();
  private readonly users = new Map<string, ChatUser>();

  private commandHandler?: (e: CommandEvent) => Promise<void>;
  private formHandler?: (e: FormSubmitEvent) => Promise<FormResponse>;
  private decisionHandler?: (e: DecisionEvent) => Promise<void>;

  constructor(
    private readonly options: { botToken: string; appToken: string; logger: Logger; command?: string },
  ) {
    const log = options.logger.child({ component: 'slack' });
    const logger: BoltLogger = {
      debug: (...m: unknown[]) => log.debug(m.map(String).join(' ')),
      info: (...m: unknown[]) => log.info(m.map(String).join(' ')),
      warn: (...m: unknown[]) => log.warn(m.map(String).join(' ')),
      error: (...m: unknown[]) => log.error(m.map(String).join(' ')),
      setLevel: () => undefined,
      getLevel: () => LogLevel.WARN,
      setName: () => undefined,
    };
    // Our own receiver, so we can watch the connection state (the app's is private).
    this.receiver = new SocketModeReceiver({ appToken: options.appToken, logger, logLevel: LogLevel.WARN });
    this.app = new App({ token: options.botToken, receiver: this.receiver, logger, logLevel: LogLevel.WARN });
    this.register(log);
  }

  /** Socket Mode connection state, for /healthz. */
  get connectionState(): SlackConnectionState {
    return this.state;
  }

  private register(log: Logger): void {
    const command = this.options.command ?? '/repogate';

    this.app.command(command, async ({ ack, command: c }) => {
      await ack();
      const { subcommand, args } = parseCommand(c.text ?? '');
      const event: CommandEvent = {
        context: { workspaceId: c.team_id, channelId: c.channel_id, user: { id: c.user_id, displayName: c.user_name } },
        subcommand,
        args,
        trigger: { token: c.trigger_id },
      };
      await this.commandHandler?.(event).catch((e: unknown) => log.error({ err: e }, 'command handler failed'));
    });

    this.app.view({ type: 'view_submission' }, async ({ ack, view, body }) => {
      const event: FormSubmitEvent = {
        context: { workspaceId: body.team?.id ?? body.user.team_id ?? '', user: { id: body.user.id, displayName: body.user.name } },
        formId: view.callback_id,
        ...(view.private_metadata ? { metadata: view.private_metadata } : {}),
        values: readValues(view.state.values as ViewStateValues),
      };
      // Slack waits for this answer to keep or close the form, so the handler
      // only validates and returns quickly (docs/adapters.md).
      let response: FormResponse;
      try {
        response = (await this.formHandler?.(event)) ?? { ok: true };
      } catch (e) {
        log.error({ err: e }, 'form handler failed');
        response = { ok: false, errors: { _form: 'Something went wrong. Please try again.' } };
      }
      if (response.ok) await ack();
      else {
        const fieldIds = this.forms.get(view.callback_id) ?? view.blocks.map((b) => b.block_id ?? '').filter(Boolean);
        await ack({ response_action: 'errors', errors: toErrors({ fieldIds }, response.errors) });
      }
    });

    this.app.action({ type: 'block_actions', action_id: new RegExp(`^(${APPROVE_ACTION}|${DENY_ACTION})$`) }, async ({ ack, body, action }) => {
      await ack();
      if (body.type !== 'block_actions' || action.type !== 'button' || !body.channel || !body.message) return;
      const event: DecisionEvent = {
        context: { workspaceId: body.team?.id ?? '', channelId: body.channel.id, user: { id: body.user.id, displayName: body.user.name ?? body.user.id } },
        requestId: action.value ?? '',
        decision: action.action_id === APPROVE_ACTION ? 'approve' : 'deny',
        message: { destination: { kind: 'channel', id: body.channel.id }, id: `${body.channel.id}|${body.message.ts}` },
      };
      await this.decisionHandler?.(event).catch((e: unknown) => log.error({ err: e }, 'decision handler failed'));
    });

    const socket = this.receiver.client;
    const set = (state: SlackConnectionState) => () => {
      if (this.state !== state) log.info({ state }, 'Slack connection state');
      this.state = state;
    };
    socket.on('connected', set('connected'));
    socket.on('reconnecting', set('reconnecting'));
    socket.on('disconnected', set('disconnected'));
  }

  // --- ChatAdapter --------------------------------------------------------

  async start(): Promise<void> {
    await this.app.start();
  }

  async stop(): Promise<void> {
    await this.app.stop();
    this.state = 'disconnected';
  }

  onCommand(handler: (event: CommandEvent) => Promise<void>): void {
    this.commandHandler = handler;
  }

  onFormSubmit(handler: (event: FormSubmitEvent) => Promise<FormResponse>): void {
    this.formHandler = handler;
  }

  onDecision(handler: (event: DecisionEvent) => Promise<void>): void {
    this.decisionHandler = handler;
  }

  async openForm(trigger: FormTrigger, form: Form): Promise<void> {
    this.forms.set(form.id, form.fields.map((f) => f.id));
    await this.app.client.views.open({ trigger_id: trigger.token, view: toModal(form) });
  }

  async postMessage(destination: Destination, content: MessageContent): Promise<MessageRef> {
    return this.post(destination, content);
  }

  async postDecision(destination: Destination, content: MessageContent, request: DecisionRequest): Promise<MessageRef> {
    return this.post(destination, content, request);
  }

  async updateMessage(ref: MessageRef, content: MessageContent): Promise<void> {
    const [channel, ts] = ref.id.split('|');
    if (!channel || !ts) throw new Error(`Not a Slack message reference: ${ref.id}`);
    await this.app.client.chat.update({ channel, ts, text: fallbackText(content), blocks: toBlocks(content) });
  }

  async resolveUser(_workspaceId: string, userId: string): Promise<ChatUser> {
    const cached = this.users.get(userId);
    if (cached) return cached;
    const { user } = await this.app.client.users.info({ user: userId });
    const resolved = { id: userId, displayName: user?.profile?.display_name || user?.real_name || user?.name || userId };
    this.users.set(userId, resolved);
    return resolved;
  }

  private async post(destination: Destination, content: MessageContent, request?: DecisionRequest): Promise<MessageRef> {
    // A user id as the channel posts in the app's direct-message tab.
    const res = await this.app.client.chat.postMessage({ channel: destination.id, text: fallbackText(content), blocks: toBlocks(content, request) });
    if (!res.ts || !res.channel) throw new Error('Slack did not return a message reference');
    return { destination, id: `${res.channel}|${res.ts}` };
  }
}

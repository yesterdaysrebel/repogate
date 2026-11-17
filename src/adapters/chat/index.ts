/**
 * Chat adapter interface (design record 0004). The core, policy engine and
 * agent may import from here, but never from a specific adapter such as
 * `adapters/slack`; a lint rule enforces this.
 *
 * The operations are defined in S1-04.
 */
export interface ChatAdapter {
  readonly name: string;
  start(): Promise<void>;
  stop(): Promise<void>;
}

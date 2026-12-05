/**
 * The chat-completions transport now lives in the shared `ai` package, so the measurement side and the product side
 * route through one retry / Retry-After / timeout / key-hygiene path. This module is a re-export shim: every existing
 * benchmark import site and test keeps its original specifier, and the single implementation stays in
 * `packages/ai/src/chat-completions.ts` where its own ≥95 % coverage gate measures it.
 *
 * The shim has no logic of its own. Adding transport behaviour here would reintroduce the drift this extraction
 * removes — two copies of the same call, one measured and one not.
 */
export {
  CHAT_KEY_VARIABLE,
  ChatCompletionError,
  DEFAULT_CHAT_ENDPOINT,
  DEFAULT_CHAT_LIMITS,
  createChatClient,
  createChatClientFromEnv,
  retryAfterMs,
} from '@agentix-e/micro-kinetic-ai';

export type {
  ChatClient,
  ChatClientOptions,
  ChatCompletion,
  ChatTurn,
} from '@agentix-e/micro-kinetic-ai';

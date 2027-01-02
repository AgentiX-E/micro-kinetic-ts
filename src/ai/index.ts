// ── Interfaces ──────────────────────────────────────────
export type {
  AlignmentFallbackStrategy,
  EmbeddingProviderMeta,
  EmbeddingResult,
  EntityAlignmentResult,
  IEmbeddingProvider,
  ServiceDescriptor,
} from './interfaces/embedding-provider.js';

export type {
  EntityAlignmentCandidate,
  ILLMProvider,
  IModelRouter,
  LlmAlignmentResult,
  SingleEntityAlignmentResult,
} from './interfaces/llm-provider.js';

// ── Chat transport ──────────────────────────────────────
// One provider-agnostic OpenAI-compatible chat-completions client shared by the measurement side (benchmarks) and
// the product side (optimize's LLM advisor, kinetic's LLM fault classifier). Routing both sides through the same
// retry / Retry-After / timeout / key-hygiene path is what keeps a bare `fetch` from bypassing central policy.
export {
  CHAT_KEY_VARIABLE,
  ChatCompletionError,
  DEFAULT_CHAT_ENDPOINT,
  DEFAULT_CHAT_LIMITS,
  createChatClient,
  createChatClientFromEnv,
  retryAfterMs,
} from './chat-completions.js';

export type {
  ChatClient,
  ChatClientOptions,
  ChatCompletion,
  ChatTurn,
} from './chat-completions.js';

// ── Providers ───────────────────────────────────────────
export {
  DEFAULT_SEMANTIC_ALIGNMENT_CONFIG,
  SemanticAlignmentProvider,
} from './providers/semantic-alignment.js';
export { TfIdfEmbeddingProvider, tokenizeServiceName } from './providers/tfidf-embedding.js';

export type { SemanticAlignmentConfig } from './providers/semantic-alignment.js';

export { ApiEmbeddingProvider } from './providers/api-embedding.js';

export { createApiEmbeddingFromEnv } from './providers/env-embedding.js';

export type {
  ApiEmbeddingConfig,
  ApiEmbeddingConfigInput,
  EmbeddingApiFormat,
  EmbeddingRetryConfig,
} from './providers/api-embedding-config.js';

export type { EnvEmbeddingConfig } from './providers/env-embedding.js';

export {
  DEFAULT_EMBEDDING_RETRY_CONFIG,
  resolveApiEmbeddingConfig,
} from './providers/api-embedding-config.js';

// ── Utils ────────────────────────────────────────────────
export {
  cosineDistance,
  cosineSimilarity,
  jaccardSimilarity,
  normalizeL2,
} from './utils/similarity.js';

// ── Agent ────────────────────────────────────────────────
// The bounded hypothesis space, the claim verifier and the budget ledger. `micro-kinetic-ts-docs/agentic-layer-plan.md` owns what
// this layer may and may not do; `0d6ae609` owns why the previous one was removed.
export {
  AgentBudget,
  CLAIM_REJECTIONS,
  CLAIM_STATISTICS,
  DEEPSEEK_FROZEN_MODEL,
  DEEPSEEK_PRICE,
  DEFAULT_CONSULTATION_OPTIONS,
  DEFAULT_ELIMINATOR_BUDGET,
  DEFAULT_ELIMINATOR_OPTIONS,
  DEFAULT_FUSION_OPTIONS,
  DEFAULT_INVESTIGATOR_BUDGET,
  DEFAULT_REPAIR_ATTEMPTS,
  ELIMINATOR_PROTOCOL,
  FUSION_STRATEGIES,
  GATE_TRIPS,
  MAX_REPAIR_ATTEMPTS,
  MECHANISMS_OFF,
  PROMPTABLE_STATISTICS,
  RANK_STRATEGIES,
  SKIP_REASONS,
  SYNTHESIS_REPAIR_PROTOCOL,
  applyClaims,
  assertComparable,
  assertValidContract,
  backboneKeyOf,
  buildEliminatorPrompt,
  buildRepairTurn,
  channelsByEvidence,
  classifyFault,
  compareChannelEvidence,
  decideConsultation,
  deltaOf,
  departureOf,
  digestOf,
  evidenceOf,
  fingerprintOf,
  formatMicroUsd,
  fuseClaims,
  fuseRanks,
  impliedOrder,
  isZeroToken,
  parseBudget,
  parseEliminatorReply,
  repairSynthesis,
  roundCost,
  tokenCost,
  verifyClaim,
} from './agent/index.js';

export type {
  BudgetLimits,
  BudgetSpend,
  CandidateFingerprint,
  ChannelEvidence,
  ChannelFingerprint,
  ClaimBasis,
  ClaimRejection,
  ClaimStatistic,
  ClaimVerdict,
  ConsultationDecision,
  DataLock,
  EliminationClaim,
  EliminatorOptions,
  EliminatorPrompt,
  FreezeContract,
  FusionOptions,
  FusionStrategy,
  GateTrip,
  MechanismFlags,
  ModelLock,
  ModelPrice,
  ParsedReply,
  PromptLock,
  RankFusionOptions,
  RankStrategy,
  RepairOptions,
  RepairOutcome,
  RepairStep,
  RepairTurn,
  RoundCost,
  SkipReason,
  SynthesisComplete,
  SynthesisFault,
  SynthesisReply,
} from './agent/index.js';

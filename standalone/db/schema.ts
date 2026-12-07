import { primaryKey, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

// One shared cooldown survives Worker restarts and applies to every visitor.
export const inferenceProviderState = sqliteTable("inference_provider_state", {
  provider: text("provider").primaryKey(),
  unavailableUntil: integer("unavailable_until").notNull(),
});

// No prompts, responses, raw IP addresses, or credentials are persisted here.
export const inferenceUsage = sqliteTable("inference_usage", {
  id: text("id").primaryKey(),
  day: text("day").notNull(),
  month: text("month").notNull(),
  client: text("client").notNull(),
  kind: text("kind").notNull(),
  reserved: integer("reserved").notNull(),
  charged: integer("charged").notNull(),
  createdAt: integer("created_at").notNull(),
  activeUntil: integer("active_until").notNull(),
}, table => [
  index("idx_usage_month").on(table.month),
  index("idx_usage_day_client_kind").on(table.day, table.client, table.kind),
  index("idx_usage_created").on(table.createdAt),
  index("idx_usage_active").on(table.activeUntil),
]);

export const accountProfiles = sqliteTable('account_profiles', {
 userId:text('user_id').primaryKey(),
 dataVersion:text('data_version').notNull().default(''),
 displayName:text('display_name').notNull().default(''),
 instructions:text('instructions').notNull().default(''),
 memoryEnabled:integer('memory_enabled').notNull().default(1),
 historyEnabled:integer('history_enabled').notNull().default(1),
 modelPolicy:text('model_policy').notNull().default('auto'),
 createdAt:integer('created_at').notNull(),updatedAt:integer('updated_at').notNull(),
});
export const accountMemories = sqliteTable('account_memories', {
 id:text('id').primaryKey(),userId:text('user_id').notNull(),content:text('content').notNull(),createdAt:integer('created_at').notNull(),
},table=>[index('idx_memory_user').on(table.userId)]);
export const accountConversations = sqliteTable('account_conversations', {
 id:text('id').primaryKey(),userId:text('user_id').notNull(),title:text('title').notNull(),messages:text('messages').notNull(),updatedAt:integer('updated_at').notNull(),
},table=>[index('idx_conversation_user_updated').on(table.userId,table.updatedAt)]);

export const accountPersonalities=sqliteTable('account_personalities',{
 id:text('id').primaryKey(),userId:text('user_id').notNull(),nodeSlot:integer('node_slot'),name:text('name').notNull(),description:text('description').notNull(),instructions:text('instructions').notNull(),capability:text('capability').notNull(),modelPolicy:text('model_policy').notNull().default('inherit'),createdAt:integer('created_at').notNull(),
},table=>[index('idx_personality_user').on(table.userId),uniqueIndex('idx_personality_user_slot').on(table.userId,table.nodeSlot)]);

// Speech text/audio is never stored in the quota ledger. Failed/ambiguous calls
// retain their character reservation to keep possible provider charges bounded.
export const voiceUsage=sqliteTable('voice_usage',{
 id:text('id').primaryKey(),userId:text('user_id').notNull(),day:text('day').notNull(),month:text('month').notNull(),characters:integer('characters').notNull(),createdAt:integer('created_at').notNull(),activeUntil:integer('active_until').notNull(),
},table=>[index('idx_voice_day').on(table.day),index('idx_voice_month').on(table.month),index('idx_voice_user_created').on(table.userId,table.createdAt)]);

export const mediaJobs=sqliteTable('media_jobs',{
 id:text('id').primaryKey(),userId:text('user_id').notNull(),remoteId:text('remote_id').notNull(),kind:text('kind').notNull(),model:text('model').notNull(),width:integer('width').notNull(),status:text('status').notNull(),reservationId:text('reservation_id').notNull(),createdAt:integer('created_at').notNull(),expiresAt:integer('expires_at').notNull(),artifactJson:text('artifact_json').notNull().default(''),
},table=>[index('idx_media_user_created').on(table.userId,table.createdAt)]);

export const accountIntegrations=sqliteTable('account_integrations',{
 userId:text('user_id').notNull(),provider:text('provider').notNull(),dataVersion:text('data_version').notNull(),label:text('label').notNull(),endpointHint:text('endpoint_hint').notNull().default(''),encryptedValue:text('encrypted_value').notNull(),updatedAt:integer('updated_at').notNull(),
},table=>[uniqueIndex('idx_integrations_user_provider').on(table.userId,table.provider)]);
export const accountRoutingFeedback=sqliteTable('account_routing_feedback',{
 userId:text('user_id').notNull(),item:text('item').notNull(),model:text('model').notNull(),task:text('task').notNull(),rating:integer('rating').notNull(),
},table=>[primaryKey({columns:[table.userId,table.item]})]);

// Aggregate operational evidence only. No user IDs, prompts or response text.
export const routingModelMetrics=sqliteTable('routing_model_metrics',{
 provider:text('provider').notNull(),model:text('model').notNull(),task:text('task').notNull(),day:text('day').notNull(),attempts:integer('attempts').notNull(),successes:integer('successes').notNull(),elapsedMs:integer('elapsed_ms').notNull(),charged:integer('charged').notNull(),unknownUsage:integer('unknown_usage').notNull(),
},table=>[primaryKey({columns:[table.provider,table.model,table.task,table.day]})]);

// Anonymous ranking comparisons only; never counterfactual quality claims.
export const routingPolicyShadow=sqliteTable('routing_policy_shadow',{
 day:text('day').notNull(),task:text('task').notNull(),champion:text('champion').notNull(),challenger:text('challenger').notNull(),decisions:integer('decisions').notNull(),disagreements:integer('disagreements').notNull(),
},table=>[primaryKey({columns:[table.day,table.task,table.champion,table.challenger]})]);

export const routingQualityTrials=sqliteTable('routing_quality_trials',{
 id:text('id').primaryKey(),day:text('day').notNull(),suite:text('suite').notNull(),snapshot:text('snapshot').notNull(),createdAt:integer('created_at').notNull(),
},table=>[uniqueIndex('idx_quality_trial_day').on(table.day)]);
export const routingQualityResults=sqliteTable('routing_quality_results',{
 id:text('id').primaryKey(),runId:text('run_id').notNull(),caseId:text('case_id').notNull(),arm:text('arm').notNull(),status:text('status').notNull(),result:text('result').notNull(),createdAt:integer('created_at').notNull(),
},table=>[index('idx_quality_result_run').on(table.runId)]);

export const sourceProjects=sqliteTable('source_projects',{
 id:text('id').primaryKey(),userId:text('user_id').notNull(),title:text('title').notNull(),
 revision:text('revision').notNull(),objectKey:text('object_key').notNull(),updatedAt:integer('updated_at').notNull(),
},table=>[index('idx_source_projects_owner').on(table.userId,table.updatedAt)]);

export const modelChecks=sqliteTable('model_checks',{
 target:text('target').notNull(),day:text('day').notNull(),checkedAt:integer('checked_at').notNull(),
 outcome:text('outcome').notNull(),actualModel:text('actual_model'),
},table=>[primaryKey({columns:[table.target,table.day]})]);

export const researchChecks=sqliteTable('research_checks',{
 id:text('id').primaryKey(),scheduleId:text('schedule_id').notNull(),userId:text('user_id').notNull(),
 question:text('question').notNull(),due:integer('due').notNull(),status:text('status').notNull(),
 started:integer('started'),result:text('result'),
},table=>[index('idx_research_due').on(table.status,table.due),index('idx_research_owner').on(table.userId,table.due)]);

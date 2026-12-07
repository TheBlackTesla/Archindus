import {textRetrySeconds} from "./budget";
import {currentOfficial} from './current-official';
import {liveSearchWithFallback} from './live-search';
import {currentPresidentQuestion,needsLiveSearch} from '../../app/archindus/freshness';
import {classifyTask} from '../../app/archindus/task-complexity';
import {modelLabel} from './model-label';
import {routedCompletion} from './multi-router';
import type {Provider} from './providers';
import { z } from "zod";
import { AGENTS, getAgentPrompt, type AgentId } from "../../app/archindus/agents";
import { finalAnswer, formatAnswer, modelContext, validateAnswer } from "../../app/archindus/answer";
import { fallbackPlan, parsePlan, PLANNER_PROMPT, PLAN_SCHEMA, taskInstructions } from "../../app/archindus/orchestration";
import { validateGeneratedImage } from "../../app/archindus/image-output";
import { clientKey, pauseProvider, providerCooldownSeconds, reserve, settle, type Limits, type UsageDb } from "./budget";
import { streamedCompletion } from "./stream";
import { MODEL_CATALOG, selectTextModel, textCost, textUsageCost, type ModelPolicy, type TextModel } from './models';

// Fixed models/parameters: request bodies cannot select a more expensive model,
// change resolution/quality, invoke tools, or increase the output allowance.
export const TEXT_MODEL = "gpt-6-luna";
export const IMAGE_MODEL = "gpt-image-2.6-flare";
export const FALLBACK_IMAGE_MODEL = "gpt-image-1-mini";
const utf8 = (text: string) => new TextEncoder().encode(text).length;
type Message = { role: string; content: string };
export const textReservation = (messages: Message[], output: number, model:TextModel=MODEL_CATALOG[0]) => textCost(messages.reduce((sum,m)=>sum+utf8(m.content)+32,256),output,model);
export const imageReservation = (prompt: string) => 60_000 + (utf8(prompt) + 256) * 5;

const schema = z.object({
  requestId: z.string().uuid(),
  action: z.enum(["plan", "generate", "image"]),
  stream: z.boolean().optional(),
  temporary: z.boolean().optional(),
  referenceOnly:z.boolean().optional(),
  personalityId:z.string().uuid().optional(),
  selectedAgentId: z.string().max(30),
  searchBudget:z.union([z.literal(50000),z.literal(250000),z.literal(300000)]).optional(),
  objective: z.string().trim().min(1).max(16_000),
  history: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(16_000), agentId: z.string().max(30).optional(), status: z.string().max(30).optional(), objective: z.string().max(3500).optional() })).max(40).default([]),
  plan: z.object({ primaryId: z.string().max(30), task: z.enum(["chat", "code", "document", "analysis", "image", "video"]) }).optional(),
}).strict();
const json = (value: unknown, status = 200, retryAfter?: number) => Response.json(value, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...(retryAfter ? { "Retry-After": String(retryAfter) } : {}) } });
async function boundedJson(request: Request | Response, max: number) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error("Empty body");
  const decoder = new TextDecoder(); let bytes = 0, text = "";
  try {
    while (true) {
      const part = await reader.read(); if (part.done) break;
      bytes += part.value.length;
      if (bytes > max) { await reader.cancel(); throw new Error("Body limit"); }
      text += decoder.decode(part.value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally { reader.releaseLock(); }
}
type Personalization={modelPolicy?:ModelPolicy;personalContext?:string;capability?:AgentId;personalityContext?:string};
export type HostedDependencies = { providers?:Provider[];routerSecret?:string; key?: string; enabled: boolean; db?: UsageDb; limits: Limits; fetch?: typeof fetch; now?: () => number; modelPolicy?:ModelPolicy; personalContext?:string; personalize?:(temporary:boolean,personalityId?:string)=>Promise<Personalization> };
export async function handleHosted(request: Request, deps: HostedDependencies) {
  const origin = request.headers.get("origin");
  if (origin !== new URL(request.url).origin || !request.headers.get("content-type")?.startsWith("application/json")) return json({ error: "Send this request from Archindus." }, 403);
  if (!deps.enabled || (!deps.key&&!deps.providers?.length) || !deps.db) return json({ error: "Hosted inference is unavailable. Trying local inference." }, 503);
  let input;
  try { input = schema.parse(await boundedJson(request, 150_000)); }
  catch { return json({ error: "Invalid or oversized request." }, 400); }
  if(input.action==='image'&&!deps.key)return json({error:'The hosted image provider is not connected.'},503);
  let personal:Personalization={};
  if(input.personalityId&&!deps.personalize)return json({error:'Personality not found.'},404);
  try{if(deps.personalize)personal=await deps.personalize(input.temporary===true,input.personalityId)}catch(e){return json({error:e instanceof Error&&e.name==='PersonalityNotFound'?'This personality is unavailable. Select another personality.':'Your personalization could not be loaded. Please retry.'},e instanceof Error&&e.name==='PersonalityNotFound'?404:503)}
  if (!AGENTS.some(a => a.id === input.selectedAgentId) || (input.plan && !AGENTS.some(a => a.id === input.plan!.primaryId))) return json({ error: "Unknown agent." }, 400);
  if (input.action === "image" && input.objective.length > 2400) return json({ error: "Use an image description under 2,400 characters." }, 400);
  if(!input.referenceOnly&&input.action==='generate'&&currentPresidentQuestion(input.objective)){const official=await currentOfficial(deps.fetch??fetch);const result=await official.clone().json();if(!result.model.includes('unavailable'))return official;}
  if(!input.referenceOnly&&input.action==='generate'&&needsLiveSearch(input.objective,input.history))return liveSearchWithFallback(request,input.objective,input.history,{searchBudget:input.searchBudget,key:deps.providers?.find(p=>p.id==='gemini')?.key,openAIKey:deps.key,accountingSecret:deps.routerSecret??deps.key,db:deps.db,limits:deps.limits,send:deps.fetch??fetch,now:(deps.now??Date.now)(),id:input.requestId});
  let plan = fallbackPlan(input.objective, input.selectedAgentId as AgentId, input.history);
  if (input.plan) plan = parsePlan(JSON.stringify({ agentId: input.plan.primaryId, task: input.plan.task }), plan);
  if(personal.capability)plan={...plan,primaryId:personal.capability};
  const planning = input.action === "plan", image = input.action === "image";
  const routingObjective=input.objective;
  const complexity=classifyTask(routingObjective,plan.task,input.history);
  const model=selectTextModel(routingObjective,plan,complexity.level==='demanding'&&(personal.modelPolicy??deps.modelPolicy)!=='economy'?'quality':personal.modelPolicy??deps.modelPolicy,planning);
  const outputLimit = planning ? 240 : model.reasoning==='high' ? 8000 : ["code", "document"].includes(plan.task) ? 6000 : 1800;
  const personalization=personal.personalContext??deps.personalContext;
  const messages = [{ role: "system", content: planning ? `${PLANNER_PROMPT}\nJSON schema: ${PLAN_SCHEMA}` : `${getAgentPrompt(plan.primaryId)}\n${taskInstructions(plan)}${personalization?'\n'+personalization:''}${personal.personalityContext?'\n'+personal.personalityContext:''}` }, ...modelContext(input.history, input.objective, 12_000)];
  if(!image&&deps.providers?.length){const routed=await routedCompletion({request,complexity,temporary:input.temporary,id:input.requestId,plan,objective:routingObjective,messages,stream:input.stream===true&&!planning,planning,policy:personal.modelPolicy??deps.modelPolicy,providers:deps.providers,routerSecret:deps.routerSecret,openAIKey:deps.key,openAIModel:model,db:deps.db,limits:deps.limits,send:deps.fetch??fetch.bind(globalThis),now:deps.now??Date.now});const headers=new Headers(routed.headers);headers.set('X-Archindus-Complexity',complexity.level);headers.set('X-Archindus-Route-Reason',complexity.reasons.join('. '));return new Response(routed.body,{status:routed.status,headers});}
  const imagePrompt=input.objective+(personal.personalityContext?'\nCreative direction: '+personal.personalityContext+' Do not render instructions as text.':'');
  const amount = image ? imageReservation(imagePrompt) : textReservation(messages, outputLimit,model);
  const now = deps.now?.() ?? Date.now();
  try {
    request.signal.throwIfAborted();
    const client = await clientKey(request, deps.key!, new Date(now).toISOString().slice(0, 10));
    if (!await reserve(deps.db, { id: input.requestId, client, kind: image ? "image" : "text", amount, now, limits: deps.limits })) {
      // reserve checks cooldown atomically; explain a rejection only on failure.
    const retryAfter = await providerCooldownSeconds(deps.db, now);
    if (retryAfter) return json({ error: "Hosted inference is temporarily unavailable. Trying local inference.", code: "hosted_cooldown" }, 503, retryAfter);
      const seconds=image?0:await textRetrySeconds(deps.db,client,now);
      if(seconds)return json({error:"Too many chat requests in one minute. Try again in "+seconds+" seconds.",code:"chat_rate_limit"},429,seconds);
      return json({ error: "Hosted capacity or spending limit reached.", code: "hosted_limit" },429);
    }
  } catch { return json({ error: "Hosted cost controls are unavailable. Trying local inference." }, 503); }

  let actual: number | undefined;
  let streamOwnsSettlement = false;
  const upstream = new AbortController();
  const streaming = input.stream === true && !planning && !image;
  const signal = AbortSignal.any([request.signal, upstream.signal, AbortSignal.timeout(image || model.reasoning==='high' ? 110_000 : 60_000)]);
  try {
    request.signal.throwIfAborted();
    const send=deps.fetch??fetch.bind(globalThis);
    let imageModel = IMAGE_MODEL;
    const sendRequest = () => send(`https://api.openai.com/v1/${image ? "images/generations" : "chat/completions"}`, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${deps.key}` },
      signal,
      body: JSON.stringify(image ? { model: imageModel, ...(imageModel === IMAGE_MODEL ? { complexity: "low" } : {}), prompt: imagePrompt, n: 1, size: "1024x1024", quality: "low", output_format: "png" } : {
        model: model.id, messages, max_completion_tokens: outputLimit, reasoning_effort:model.reasoning, stream: streaming, store: false,
        ...(streaming ? { stream_options: { include_usage: true } } : {}),
        ...(planning ? { response_format: { type: "json_object" } } : {}),
      }),
    });
    let response = await sendRequest();
    let error = response.ok ? null : await boundedJson(response, 32_000).catch(() => null);
    // Retry only an explicit model access failure before generation starts.
    if (image && [400, 403, 404].includes(response.status) && error?.error?.code === "model_not_found") {
      imageModel = FALLBACK_IMAGE_MODEL;
      response = await sendRequest();
      error = response.ok ? null : await boundedJson(response, 32_000).catch(() => null);
    }
    if (!response.ok) {
      // Respect a provider safety refusal; never route it to another generator.
      const code = error?.error?.code;
      if (["content_policy_violation", "moderation_blocked", "safety_violations"].includes(code) || /safety|content policy|moderation/i.test(error?.error?.message ?? "")) return json({ error: "This request could not be generated. Please revise the description.", code: "content_refused" }, 422);
      const accountUnavailable = [401, 402, 403].includes(response.status) || ["credit_balance_exhausted", "insufficient_quota", "billing_hard_limit_reached", "invalid_api_key"].includes(code);
      const retryAfter = accountUnavailable ? 300 : response.status === 408 || response.status === 429 || response.status >= 500 ? 60 : 0;
      if (retryAfter) await pauseProvider(deps.db, retryAfter, deps.now?.() ?? Date.now());
      console.warn("Hosted inference unavailable", { status: response.status, kind: image ? "image" : "text", code: typeof code === "string" ? code.slice(0, 80) : "upstream" });
      return json({ error: "Hosted inference is temporarily unavailable. Trying local inference.", code: "hosted_unavailable" }, 503, retryAfter);
    }
    if (streaming && response.headers.get("Content-Type")?.includes("text/event-stream")) {
      streamOwnsSettlement = true;
      return streamedCompletion(response, { signal, cancel: () => upstream.abort(), task: plan.task, model: modelLabel(model,'OpenAI'), identity:{model,provider:'OpenAI'}, rates:model, settle: actual => settle(deps.db!, input.requestId, actual) });
    }
    const data = await boundedJson(response, image ? 14_000_000 : 200_000);
    if (image) {
      const encoded = data.data?.[0]?.b64_json;
      if (typeof encoded !== "string" || encoded.length > 13_400_000) throw new Error("Missing image");
      const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
      const blob = new Blob([bytes], { type: "image/png" });
      await validateGeneratedImage(blob, 1024);
      const usage = data.usage;
      if (Number.isSafeInteger(usage?.input_tokens) && usage.input_tokens >= 0 && Number.isSafeInteger(usage?.output_tokens) && usage.output_tokens > 0) actual = Math.ceil(usage.input_tokens * (imageModel === IMAGE_MODEL ? 5 : 2) + usage.output_tokens * (imageModel === IMAGE_MODEL ? 30 : 8));
      return new Response(blob, { headers: { "Content-Type": "image/png", "Cache-Control": "no-store", "Content-Disposition": 'inline; filename="ounumi.png"', "X-Content-Type-Options": "nosniff", "X-Archindus-Model": imageModel } });
    }
    const usage = data.usage;
    if (Number.isSafeInteger(usage?.prompt_tokens) && usage.prompt_tokens > 0 && Number.isSafeInteger(usage?.completion_tokens) && usage.completion_tokens >= 0) actual = textUsageCost(usage,model);
    const choice = data.choices?.[0];
    if (choice?.message?.refusal || choice?.finish_reason === "content_filter") return json({ error: "This request could not be completed. Please revise it.", code: "content_refused" }, 422);
    if (choice?.finish_reason !== "stop" || typeof choice?.message?.content !== "string") throw new Error("Incomplete answer");
    if (planning) return json({ plan: parsePlan(choice.message.content, plan), model: modelLabel(model,'OpenAI',data.model) });
    const text = formatAnswer(choice.message.content,plan.task);
    if (validateAnswer(text, plan.task)) throw new Error("Invalid answer");
    const reportedModel = typeof data.model === 'string' && /^[\w.:/@+-]{1,180}$/.test(data.model) ? data.model : undefined;
    return json({ text, model: modelLabel(model,'OpenAI',data.model), reportedModel });
  } catch(error) { console.warn('Hosted transport failure',{name:error instanceof Error?error.name:'Unknown',message:error instanceof Error?error.message.replace(/sk-[\w-]+/g,'[redacted]').slice(0,160):'Request failed'});return json({ error: "Hosted inference could not complete the request. Trying local inference." }, 503); }
  finally {
    try { if (!streamOwnsSettlement) await settle(deps.db, input.requestId, actual); }
    catch { console.warn("Inference reservation retained after accounting failure"); }
  }
}

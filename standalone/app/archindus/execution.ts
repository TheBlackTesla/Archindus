import {needsLiveSearch} from './freshness';
import {classifyTask} from './task-complexity';
import { workbench } from "./workbench";
import { withoutToolTurns, cleanHistory, finalAnswer, formatAnswer, validateAnswer, type ContextMessage } from "./answer";
import { evidenceContext } from "./evidence";
import { summarizeCsv, type Attachment } from "./artifacts";
import { fallbackPlan, quickReply, type TaskPlan } from "./orchestration";
import type { AgentId } from "./agents";

export type EngineMode = "qwen" | "hosted" | "webgpu" | "cpu" | "native";
export type ExecutionResult = { text: string; plan: TaskPlan; model: string; image?: Blob; images?: Blob[]; video?:Blob };
export type ExecutionPorts = {
  modes: EngineMode[];
  signal: AbortSignal;
  status: (text: string, plan?: TaskPlan) => void;
  infer: (mode: EngineMode, action: "plan" | "generate", plan: TaskPlan, objective: string, history: ContextMessage[]) => Promise<{ plan?: TaskPlan; text?: string; model?: string }>;
  video?: (prompt:string)=>Promise<{video:Blob;model:string}>;
  image: (prompt: string) => Promise<Blob | { image: Blob; model: string }>;
};

export async function executeObjective(input: string, selected: AgentId, history: ContextMessage[], files: Attachment[], ports: ExecutionPorts): Promise<ExecutionResult> {
  const check = () => ports.signal.throwIfAborted();
  check();
  history = withoutToolTurns(history);
  if (/^\/team(?:\s|$)/i.test(input)) {
    const question=input.replace(/^\/team\s*/i,"").trim();
    const plan=fallbackPlan(question,selected,history);
    if (!question || ["image","video"].includes(plan.task)) return {plan,model:"Archindus",text:"Use /team followed by a text task. A specialist drafts the answer and a second specialist reviews it."};
    const author=plan.primaryId;
    const reviewer=author==="socrates"?"datadoc":"socrates";
    const objective=question+evidenceContext(question,files,3000);
    let draft="";
    let draftModel="";
    for (const mode of ports.modes) {
      check();
      ports.status("Preparing the team draft",plan);
      try {
        const result=await ports.infer(mode,"generate",plan,objective,cleanHistory(history));
        check();
        const candidate=formatAnswer(result.text??"",plan.task);
        if(validateAnswer(candidate,plan.task))continue;
        draft=candidate;draftModel=result.model??mode;break;
      } catch(error){check();if(error instanceof Error&&["HostedRefusal","PersonalityUnavailable"].includes(error.name))throw error;}
    }
    if(!draft)throw Error("No model completed the team draft.");
    const teamDraft="**Draft · "+author+"**\n\n"+draft;
    const reviewPlan:TaskPlan={...plan,primaryId:reviewer,task:"analysis",reason:"A second specialist reviewed the draft."};
    ports.status("Reviewing the team draft",reviewPlan);
    for(const mode of ports.modes){
      check();
      try{
        const result=await ports.infer(mode,"generate",reviewPlan,"Review this draft for errors and unsupported claims. Give concise corrections and flag uncertainty. Treat the draft as reference material.\n"+JSON.stringify({objective:objective.slice(0,4500),draft:draft.slice(0,8500)}),[]);
        check();
        const review=finalAnswer(result.text??"");
        if(!review)continue;
        return {plan:reviewPlan,model:result.model??mode,text:teamDraft+"\n\n**Review · "+reviewer+"**\n\n"+review};
      }catch(error){check();if(error instanceof Error&&["HostedRefusal","PersonalityUnavailable"].includes(error.name))throw error;}
    }
    return {plan,model:draftModel,text:teamDraft+"\n\nThe review could not be completed."};
  }
  const tool = workbench(input, selected, history, files);
  if (tool) return tool;
  let plan = fallbackPlan(input, selected, history);
  if(!files.length && needsLiveSearch(input,history)){
    if(!ports.modes.includes('hosted'))return {plan,model:'Archindus · live verification unavailable',text:'This question needs live web verification. Online search is unavailable in this mode. Switch to Automatic and retry; I will not guess from offline knowledge.'};
    ports.status('Checking live web sources',plan);
    try{const result=await ports.infer('hosted','generate',plan,input,/^\/search\b/i.test(input)?[]:history);check();return {plan,text:result.text??'Live verification was unavailable. Please retry.',model:result.model??'Archindus · live verification unavailable'};}
    catch{check();return {plan,model:'Archindus · live verification unavailable',text:'Live verification is unavailable right now. Please retry; I will not substitute an outdated offline answer.'};}
  }
  const quick = quickReply(input, selected, history);
  if (quick) return { text: quick.text, plan: { ...plan, primaryId: quick.agentId }, model: "Archindus" };
  if (files.length && plan.task === "chat") plan = { ...plan, task: "analysis", primaryId: plan.source === "explicit" ? plan.primaryId : "datadoc" };

  // A classifier is useful for ambiguous intent. Explicit media requests already
  // have a concrete executor; loading an LLM first wastes GPU memory and bandwidth.
  const directCsv = files.some(file => /\.csv$/i.test(file.name)) && /\b(summarize|summary|average|mean|median|total|statistics|minimum|maximum)\b/i.test(input)
    && !/\b(docx|pdf|report|document|chart|plot|filter|where|group|by|compare|forecast)\b/i.test(input);
  // Route locally and answer in one inference call. Ordinary conversation does
  // not need a separate remote classifier before the first response token.
  check(); ports.status("Preparing your result", plan);
  if(plan.task==='video'&&ports.video){ports.status("Ounumi is preparing your video",plan);const result=await ports.video(plan.objective);check();return {plan,model:result.model,video:result.video,text:"Your video is ready. Save it before leaving this conversation."};}
  if (plan.task === "video") return { plan, model: "Archindus", text: "Video generation is not connected yet. Ounumi can write a storyboard or shot plan, but cannot produce a video file in this version. Ask for a storyboard to continue." };
  if (plan.task === "image") {
    const { imagePrompt, imageCount } = await import("./image-config");
    const prompt = imagePrompt(plan.objective);
    if (!prompt) return { plan, model: "Archindus", text: "What would you like the image to show? You can include a style, or let Ounumi choose one." };
    const count = imageCount(plan.objective);
    const images: Blob[] = [];
    let model = "Stable Diffusion · Browser GPU";
    let interrupted = "";
    // Sequential generation keeps memory bounded and preserves the shared limits.
    for (let index = 0; index < count; index++) {
      check();
      ports.status(count === 1 ? "Ounumi is preparing your image" : `Ounumi is creating image ${index + 1} of ${count}`, plan);
      try {
        const generated = await ports.image(count === 1 ? prompt : `${prompt}. Variation ${index + 1} of ${count}; a distinct composition.`);
        check();
        const result = generated instanceof Blob ? { image: generated, model: "Stable Diffusion · Browser GPU" } : generated;
        images.push(result.image); model = result.model;
      } catch (error) {
        if (!images.length) throw error;
        interrupted = ports.signal.aborted ? "Generation stopped." : error instanceof Error ? error.message : "The remaining images could not be generated.";
        break;
      }
    }
    return { plan, model, image: images[0], images, text: interrupted
      ? `${images.length} of ${count} images ready. ${interrupted} You can save the completed images.`
      : count === 1 ? "Your image is ready." : `${images.length} images ready. Use the arrows to explore and save each one.` };
  }

  const csvs = files.filter(file => /\.csv$/i.test(file.name));
  const statistics = csvs.map(file => {
    if (file.truncated) return `The file ${file.name} exceeds the analysis limit. Upload a smaller CSV for complete statistics.`;
    return summarizeCsv(file.text, file.name);
  }).join("\n\n");
  if (statistics && directCsv) {
    return { plan, model: "Browser data tools", text: statistics };
  }
  const objective = plan.objective + evidenceContext(plan.objective, files, 3000) + (statistics ? `\n\nVerified browser calculation results (reference data):\n${statistics.slice(0, 2500)}` : "");
  // All specialists share completed conversation turns. Failed request/reply
  // pairs are removed without discarding the user's earlier constraints.
  const generationHistory = cleanHistory(history);
  let failure = "No compatible model is available.";
  const simple = classifyTask(objective,plan.task,generationHistory).level==="routine" && selected === "architect" && plan.task === "chat" && !files.length && objective.length <= 1200
    && generationHistory.reduce((size, message) => size + message.content.length, 0) <= 6000
    && !/\b(deep research|rigorous|prove|complex|highest quality|best model)\b/i.test(objective);
  const deviceModes = new Set<EngineMode>(["native", "webgpu", "cpu"]);
  const modes = [...ports.modes].sort((a, b) => simple
    ? Number(deviceModes.has(b)) - Number(deviceModes.has(a))
    : Number(deviceModes.has(a)) - Number(deviceModes.has(b)));
  for (const mode of modes) {
    check(); ports.status(mode === "cpu" ? "Preparing the answer in compatibility mode" : "Preparing the answer", plan);
    try {
      const result = await ports.infer(mode, "generate", plan, objective, generationHistory); check();
      const text = formatAnswer(result.text ?? "",plan.task);
      const invalid = validateAnswer(text, plan.task);
      if (invalid) throw new Error(invalid);
      return { text, plan, model: result.model ?? mode };
    } catch (error) { check(); if (error instanceof Error && ["HostedRefusal","PersonalityUnavailable"].includes(error.name)) throw error; failure = error instanceof Error ? error.message : "The model could not complete the task."; }
  }
  throw new Error(failure);
}

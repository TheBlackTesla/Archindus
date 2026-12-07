"use client";
import {MAX_CONVERSATION_MESSAGES,checkConversationPayload} from "./conversation-limits";
import type {RoutingReceipt} from "./routing-receipt";
import {AccountResearch} from "./account-research";
import {ResearchMonitor} from "./research-monitor";
import {ResponseEditor,type EditorDrafts} from "./response-editor";
import {needsLiveSearch} from "./freshness";
import {ResponseFeedback} from "./response-feedback";
import {runModelLabel} from './run-record';
import { requestId } from "./request-id";
import { publicModelLabel, hideProviderProfiles } from "../../lib/inference/provider-privacy";
import { isModelInventoryQuestion, modelInventoryAnswer } from "./model-inventory";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ChangeEvent } from "react";
import { AGENTS, canonicalAgentId, getAgent, type AgentId } from "./agents";
import { finalAnswer, transportHistory } from "./answer";
import { fallbackPlan, type TaskKind } from "./orchestration";
import { BrowserRuntime, type ModelPreference, type RuntimeReport } from "./browser-runtime";
import { executeObjective } from "./execution";
import {chatModes,duration,engineLabel,type RunRecord} from "./run-record";
import {deviceModel,discoverDeviceModels,LAST_MODEL_KEY,setupTarget,usableModels,withInstallLock,type DeviceModel} from "./device-models";
import {nativeAnswer,nativeReady} from "./native-model";
import {readEvents} from "./stream";
import { type Attachment } from "./artifacts";
import { RichResponse } from "./rich-response";
import { ArtifactCards } from "./artifact-cards";
import { preferredGpuAdapter, imageGpuIssue } from "./gpu";
import { HostedRuntime, imageWithFallback } from "./hosted-runtime";
import { ArrowUp, Check, ChevronLeft, ChevronRight, Copy, History, Paperclip, Plus, RotateCcw, Settings2, Square, Terminal, Network, Braces, Volume2, VolumeX, Waves, X } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import type {PublicModel} from '../../lib/inference/providers';
import {ProviderConnections} from './provider-connections';
import {generateCloudMedia,generateWorkerMedia} from './media-runtime';
import {RoutingBrain} from "./routing-brain";
import {livingEntities, requestPath} from "./living-brain";
import {ObservedRoute} from "./observed-route";
import {personalityContext,restorePersonalitySelection} from "./personalities";
import { MediaGallery, type MediaArtifact } from "./media-gallery";
import { useOracleVoice } from "./use-oracle-voice";
import "./oracle.css";
import {AccountButton,AccountSettings,accountRequest,useAccount,type Thread} from './account-settings';

const STORAGE_KEY = "archindus-native-conversation-v1";
type Match = {id:string;title:string;messageId:string|null;excerpt:string};
type Branch = {parentId:string;messageId:string;agentId:AgentId;personalityId?:string;name:string};
type ConversationMessage = {
  searchBudget?:number; projectId?:string; drafts?:EditorDrafts; branch?: Branch;
  id: string; role: "user" | "assistant"; content: string; agentId?: AgentId;
  status: "complete" | "generating" | "stopped" | "error"; sourceText?: string;
  searchSuggestions?:string; receipt?: RoutingReceipt; run?: RunRecord; routeReason?: string; model?: string; imageUrl?: string; hadImage?: boolean; objective?: string; task?: TaskKind;
  completedAt?:number; attachments?: Array<{ id: string; name: string }>; selectedAgentId?: AgentId; personalityId?:string; personalityName?:string; media?: MediaArtifact[];
};
const INITIAL_MESSAGE: ConversationMessage = { id: "welcome", role: "assistant", agentId: "architect", status: "complete", content: "What would you like to work on?" };

function savedConversation(messages: ConversationMessage[]) {
  return messages.map(m => ({
    ...m, imageUrl: undefined, media: undefined,
    model: m.model ? publicModelLabel(m.model) : undefined,
    receipt: m.receipt ? {...m.receipt,attempts:m.receipt.attempts.map(a=>({...a,model:publicModelLabel(a.model)}))} : undefined,
    searchSuggestions: m.searchSuggestions&&hideProviderProfiles(m.searchSuggestions)===m.searchSuggestions?m.searchSuggestions:undefined,
    status: m.status === "generating" ? "stopped" : m.status,
    content: m.status === "generating" ? "This request was interrupted. Select Retry to continue." : m.role === "assistant" ? finalAnswer(m.content) : m.content,
  }));
}

async function allConversations(){
  const items=new Map<string,Thread>();
  let path='/conversations';
  while(path){
    const page=await accountRequest(path);
    for(const thread of page.conversations)items.set(thread.id,thread);
    path=page.next?'/conversations?'+new URLSearchParams({before:String(page.next.before),afterId:page.next.afterId}):'';
  }
  return {conversations:[...items.values()]};
}

export default function ArchindusClient() {
  const accountState=useAccount(), account=accountState.account;
  const [threads,setThreads]=useState<Thread[]>([]),[temporary,setTemporary]=useState(false);
  const threadId=useRef(requestId()),skipPersistence=useRef(false);
  const storageKey=account?.user?.id?`${STORAGE_KEY}:${account.user.id}`:STORAGE_KEY;
  const [brainExpanded,setBrainExpanded]=useState(false);
  const [brainNode,setBrainNode]=useState<string>();
  const [selectedPersonalityId,setSelectedPersonalityId]=useState<string>();
  const [selectedAgentId, setSelectedAgentId] = useState<AgentId>("architect");
  const [messages, setMessages] = useState<ConversationMessage[]>([INITIAL_MESSAGE]);
  const [query,setQuery]=useState("");
  const [search,setSearch]=useState<{key:string;hits:Match[];error?:boolean}>({key:"",hits:[]});
  const [navigating,setNavigating]=useState(false);
  const [deviceOnly, setDeviceOnly] = useState(false);
  const canSync=Boolean(account?.authenticated && account.settings.historyEnabled && !temporary && !deviceOnly);
  const [projects,setProjects]=useState<{id:string;title:string}[]>([]);
  const [scope,setScope]=useState("all");
  const [budget,setBudget]=useState(50000);
  const [research,setResearch]=useState(false),[plan,setPlan]=useState("Find primary sources, compare the evidence, and identify unresolved questions.");
  const [comparison,setComparison]=useState<{thread:string;message:ConversationMessage}>();
  const [webSearch,setWebSearch]=useState(false);
  const projectId=canSync?messages[0]?.projectId:undefined;
  useEffect(()=>{
    let alive=true;
    if(canSync)accountRequest('/projects').then(data=>{if(alive)setProjects(data.projects??[])}).catch(()=>{if(alive)setProjects([])});
    else setProjects([]);
    return ()=>{alive=false};
  },[canSync,account?.user?.id]);
  async function chooseProject(id:string){
    setNavigating(true);
    try{
      if(id){
        const context=await accountRequest('/projects/'+id+'/context');
        setSelectedAgentId(canonicalAgentId(context.preferredAgent));setSelectedPersonalityId(undefined);
      }
      setMessages(current=>current.map((m,i)=>i===0?{...m,projectId:id||undefined}:m));
    }catch(e){setStorageError(e instanceof Error?e.message:'Project unavailable.')}
    finally{setNavigating(false)}
  }
  const term=query.trim();
  const searchKey=JSON.stringify([account?.user?.id,term,threads]);
  useEffect(()=>{
    if(!term || !canSync)return;
    let current=true;
    const timer=setTimeout(()=>{
      accountRequest('/conversation-search','POST',{query:term}).then(data=>{
        if(current)setSearch({key:searchKey,hits:data.results});
      }).catch(()=>{if(current)setSearch({key:searchKey,hits:[],error:true})});
    },200);
    return ()=>{current=false;clearTimeout(timer)};
  },[searchKey,canSync,term]);
  const [input, setInput] = useState("");
  const [files, setFiles] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [fileError, setFileError] = useState("");
  const [isGenerating, setIsGenerating] = useState(false);
  const [progressText, setProgressText] = useState("Ready when you are");
  const [progress, setProgress] = useState(0);
  const [runtimeError, setRuntimeError] = useState("");
  const [hydrated, setHydrated] = useState(false);
  const [gpuAvailable, setGpuAvailable] = useState<boolean | null>(null);
  const [imageDeviceIssue, setImageDeviceIssue] = useState<string | null>(null);
  const [qwenOnline, setQwenOnline] = useState(false);
  const [qwenConfigured, setQwenConfigured] = useState(false);
  const [providerModels,setProviderModels]=useState<PublicModel[]>([]);
  const [hostedAvailable, setHostedAvailable] = useState<boolean|null>(null);
  const [native, setNative] = useState(false);
  const [models, setModels] = useState<DeviceModel[]>([]);
  const [catalog, setCatalog] = useState<"checking"|"checked"|"unavailable">("checking");
  const [f16,setF16] = useState<boolean|null>(null);
  const [lastId,setLastId] = useState<string>();
  const [repair,setRepair] = useState(false);
  const [mayFetchImage,setMayFetchImage] = useState(false);
  const [imageFiles,setImageFiles] = useState(false);
  const [retainedStorage,setRetainedStorage] = useState(false);


  const [preference, setPreference] = useState<ModelPreference>("auto");
  const [preparingBrowser, setPreparingBrowser] = useState(false);
  const [browserReady, setBrowserReady] = useState(false);
  const [copied, setCopied] = useState("");
  const [storageError, setStorageError] = useState("");
  const controller = useRef<AbortController | null>(null);
  const runtime = useRef<BrowserRuntime | null>(null);
  const hostedRuntime = useRef<HostedRuntime | null>(null);
  const imageRuntime = useRef<{ generate: (prompt: string, signal: AbortSignal, allowDownload?: boolean) => Promise<Blob>; cancel: () => void } | null>(null);
  const filesById = useRef(new Map<string, Attachment>());
  const imageUrls = useRef(new Set<string>());
  const latestMessages = useRef(messages);
  const restored=useRef(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [activeMessageId, setActiveMessageId] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState<boolean | undefined>(undefined);
  const [compactHistory, setCompactHistory] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 960px)");
    const update = () => setCompactHistory(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [galleryOpen, setGalleryOpen] = useState(false);
  const responseRef = useRef<HTMLDivElement>(null);
  const neuralActivity = useRef(0);
  const voice = useOracleVoice(deviceOnly, neuralActivity);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const selectedAgent = getAgent(selectedAgentId);
  const usable = usableModels(models,lastId,gpuAvailable,f16);
  const target = setupTarget(preference,gpuAvailable===true,f16===true,models,lastId);
  const saved = models.some(m=>m.id===target.id);
  const warm = browserReady && runtime.current?.readyMode === target.mode && runtime.current?.modelId === target.id;
  const answers = messages.filter(m => m.role === "assistant" && m.id !== "welcome");
  const activeMessage = answers.find(m => m.id === activeMessageId) ?? answers.at(-1);
  const activeIndex = activeMessage ? answers.findIndex(m => m.id === activeMessage.id) : -1;
  const activePrompt = activeMessage?.sourceText ?? "";
  const allMedia = messages.flatMap(m => m.media ?? (m.imageUrl ? [{ id: m.id, url: m.imageUrl, kind: "image" as const, name: "ounumi-image.png", prompt: m.objective ?? m.sourceText ?? "Generated image" }] : []));
  const oracleState = voice.speaking ? "speaking" : isGenerating ? activeMessage?.content ? "responding" : "working" : activeMessage?.status === "error" ? "error" : "idle";

  useEffect(() => {
    if(accountState.loading)return;
    let alive=true;
    const timer = window.setTimeout(() => {void (async()=>{
      try {
        const localOnly=localStorage.getItem("archindus-device-only") === "true";
        setDeviceOnly(localOnly);
        setLastId(localStorage.getItem(LAST_MODEL_KEY) ?? undefined);
        const savedPreference = localStorage.getItem("archindus-model-preference");
        if (["auto", "small", "balanced", "quality", "cpu", "smol"].includes(savedPreference ?? "")) setPreference(savedPreference as ModelPreference);
        let saved:string|null=null;
        if(account?.authenticated&&!localOnly&&account.settings.historyEnabled){
          const data=await allConversations();if(!alive)return;setThreads(data.conversations);
          if(data.conversations[0]){const thread=await accountRequest('/conversations/'+data.conversations[0].id);if(!alive)return;threadId.current=thread.id;saved=JSON.stringify(thread.messages);}
        }else if(!account?.authenticated||localOnly)saved=localStorage.getItem(storageKey);
        if (saved) {
          const value: unknown = JSON.parse(saved);
          if (Array.isArray(value)) {
            const valid = value.filter((m): m is ConversationMessage => m && typeof m.id === "string" && ["user", "assistant"].includes(m.role) && typeof m.content === "string")
              .map(m => ({ ...m, agentId: m.agentId ? canonicalAgentId(m.agentId) : undefined, selectedAgentId: m.selectedAgentId ? canonicalAgentId(m.selectedAgentId) : undefined, imageUrl: undefined, media: undefined, content: m.role === "assistant" ? finalAnswer(m.content) : m.content, status: m.status === "generating" ? "stopped" as const : m.status ?? "complete" as const }));
            if (valid.length) { latestMessages.current = savedConversation(valid.slice(-MAX_CONVERSATION_MESSAGES)); setMessages(latestMessages.current); const choice=selectedRoute(latestMessages.current);setSelectedAgentId(choice.agentId);setSelectedPersonalityId(choice.personalityId); }
          }
        }
      } catch { setStorageError("Conversation history could not be restored on this browser."); }
      if(alive){restored.current=true; setHydrated(true);}
    })();
    }, 0);
    return () => {alive=false;window.clearTimeout(timer)};
  }, [accountState.loading,account?.user?.id]);

  useEffect(() => {
    let active = true;
    void nativeReady().then(ok=>{if(active)setNative(ok)});
    void (async()=>{
      try {
        if(!window.caches) throw new Error("Cache Storage unavailable");
        const [found,image,persisted]=await Promise.all([discoverDeviceModels(window.caches),caches.match("https://huggingface.co/mlc-ai/web-sd/resolve/c33c5ec1cfc95401dd2930972998013e978e0821/web-sd-shards-v1-5/ndarray-cache.json"),navigator.storage?.persisted?.().catch(()=>false)]);
        if(active){setModels(found);setImageFiles(!!image);setRetainedStorage(!!persisted);setCatalog("checked");}
      } catch {if(active)setCatalog("unavailable");}
    })();
    void preferredGpuAdapter().then(adapter => {
      if (active) {
        setGpuAvailable(Boolean(adapter)); setF16(adapter?.features.has("shader-f16") ?? false);
        setImageDeviceIssue(adapter ? imageGpuIssue(adapter.limits) : "Images are unavailable on this device because no working WebGPU adapter was found. Ounumi can still help with writing and creative direction.");
      }
    }).catch(() => {
      if (active) { setGpuAvailable(false); setImageDeviceIssue("This browser could not access its GPU. Ounumi can still help with writing and creative direction."); }
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    latestMessages.current = messages;
    if (!hydrated||temporary||isGenerating||skipPersistence.current) return;
    const syncId=threadId.current;
    const timer = window.setTimeout(() => {
      try {
        if(account?.authenticated&&!deviceOnly){if(account.settings.historyEnabled)void saveThread(messages,syncId).catch(error=>setStorageError(error instanceof Error?error.message:'Your conversation could not be synced. Retry from History.'));}
        else if(!account?.authenticated||account.settings.historyEnabled)localStorage.setItem(storageKey, JSON.stringify(savedConversation(messages)));
      }
      catch { setStorageError("Browser storage is full or unavailable. Download your results before leaving."); }
    }, 400);
    return () => window.clearTimeout(timer);
  }, [messages, hydrated,temporary,isGenerating,account?.settings.historyEnabled,account?.user?.id,deviceOnly]);

  useEffect(() => { if (responseRef.current) responseRef.current.scrollTop = 0; }, [activeMessage?.id]);
  useEffect(() => {
    const area = inputRef.current;
    if (area) { area.style.height = "auto"; area.style.height = `${Math.min(area.scrollHeight, 132)}px`; }
  }, [input]);

  useEffect(()=>{const controller=new AbortController();void fetch('/api/archindus/providers',{signal:controller.signal,cache:'no-store'}).then(r=>r.ok?r.json():null).then(value=>{if(!controller.signal.aborted&&Array.isArray(value?.models))setProviderModels(value.models)}).catch(()=>{});return()=>controller.abort()},[]);

  useEffect(() => {
    let active = true;
    const check = async () => {
      if(document.hidden)return;
      try {
        const response = await fetch("/api/archindus/status", { cache: "no-store", signal: AbortSignal.timeout(5000) });
        if(!response.ok)throw new Error("Status check unavailable.");
        const status = await response.json();
        if (active) { setQwenOnline(status.online===true); setQwenConfigured(status.configured===true); setHostedAvailable(typeof status.hosted?.available==='boolean'?status.hosted.available:null); }
      } catch { if (active) { setQwenOnline(false); setHostedAvailable(null); } }
    };
    void check(); const interval = window.setInterval(check, 45000);
    return () => { active = false; window.clearInterval(interval); };
  }, []);

  useEffect(() => {
    const persist = () => { if(!restored.current||temporary||skipPersistence.current||account?.authenticated&&!deviceOnly||account?.authenticated&&!account.settings.historyEnabled)return; try { localStorage.setItem(storageKey, JSON.stringify(savedConversation(latestMessages.current))); } catch { /* Storage can be disabled. */ } };
    const urls = imageUrls.current;
    const suspend = () => { persist(); controller.current?.abort(); };
    window.addEventListener("pagehide", suspend);
    return () => { window.removeEventListener("pagehide", suspend); controller.current?.abort(); runtime.current?.cancel(); imageRuntime.current?.cancel(); for (const url of urls) URL.revokeObjectURL(url); };
  }, [temporary,account?.user?.id,account?.settings.historyEnabled,deviceOnly]);

  async function saveThread(value:ConversationMessage[],id=threadId.current){
    if(!account?.authenticated||!account.settings.historyEnabled||temporary||deviceOnly||skipPersistence.current||!value.some(m=>m.role==='user'))return;
    const clean=savedConversation(value).map(m=>({searchBudget:m.searchBudget,drafts:m.drafts,projectId:m.projectId,branch:m.branch,id:m.id,role:m.role,content:m.content,status:m.status,completedAt:m.completedAt,sourceText:m.sourceText,agentId:m.agentId,selectedAgentId:m.selectedAgentId,personalityId:m.personalityId,personalityName:m.personalityName,model:m.model,task:m.task,objective:m.objective,receipt:m.receipt,routeReason:m.routeReason,searchSuggestions:m.searchSuggestions}));
    checkConversationPayload(clean);
    await accountRequest('/conversations/'+id,'PUT',{messages:clean});
    const list=await allConversations();setThreads(list.conversations);setStorageError('');
  }
  function selectedRoute(value:ConversationMessage[]){
    const branch=value[0]?.branch;
    if(branch && value.at(-1)?.id===branch.messageId && (!branch.personalityId || account?.personalities?.some(p=>p.id===branch.personalityId)))return {...branch,missing:false};
    return restorePersonalitySelection(value,account?.personalities??[]);
  }
  function matchedAnswer(value:ConversationMessage[],id?:string|null){
    const index=value.findIndex(m=>m.id===id);
    return index<0?null:value.slice(index).find(m=>m.role==="assistant" && m.id!=="welcome")?.id??null;
  }
  async function branchHere(messageId:string,target:string,compare=false){
    if(!canSync || navigating || !target)return;
    const personality=account?.personalities?.find(p=>p.id===target);
    const agent=AGENTS.find(a=>a.id===(personality?.capability??target));
    const index=messages.findIndex(m=>m.id===messageId);
    if(!agent || index<0)return;
    if(compare && (files.length || messages[index].hadImage)){setFileError("Clear pending attachments and select a text answer to compare.");return}
    const branch={parentId:threadId.current,messageId,agentId:agent.id,personalityId:personality?.id,name:personality?.name??agent.name};
    const prefix=messages.slice(0,index+1);
    prefix[0]={...prefix[0],branch};
    const id=requestId();
    setNavigating(true);
    try{
      await saveThread(messages);
      await saveThread(prefix,id);
      threadId.current=id;latestMessages.current=prefix;setMessages(prefix);setActiveMessageId(messageId);
      setSelectedAgentId(agent.id);setSelectedPersonalityId(personality?.id);setFiles([]);setInput("");setQuery("");setWebSearch(false);voice.stop();inputRef.current?.focus();
      if(compare){
        setComparison({thread:id,message:messages[index]});
        setNavigating(false);
        await executePrompt(messages[index].sourceText??prefix[index-1]?.content??"",messageId,agent.id);
      }
    }catch(e){setStorageError(e instanceof Error?e.message:"Could not save the branch.")}
    finally{setNavigating(false)}
  }
  const openThread=async(id:string,matchId?:string|null)=>{
    if(navigating)return;
    setNavigating(true);
    try{await saveThread(latestMessages.current);const data=await accountRequest('/conversations/'+id);stop();threadId.current=id;latestMessages.current=savedConversation(data.messages);setMessages(latestMessages.current);const choice=selectedRoute(data.messages);setSelectedAgentId(choice.agentId);setSelectedPersonalityId(choice.personalityId);if(choice.missing)setFileError('This conversation’s personality was removed. Automatic routing is active.');setActiveMessageId(matchedAnswer(data.messages,matchId));setQuery('');setFiles([]);filesById.current.clear();setTemporary(false);closeMobileHistory();setGalleryOpen(false);}
    catch(e){setStorageError(e instanceof Error?e.message:'Conversation unavailable.')}finally{setNavigating(false)}
  };

  const report = (value: RuntimeReport) => {
    if (value.text && value.type === "progress") setProgressText(value.text);
    if (value.progress !== undefined) setProgress(Math.min(100, Math.max(0, value.progress)));
    if (["ready","complete"].includes(value.type)){
      setBrowserReady(true); const m=deviceModel(value.modelId);
      if(m){setLastId(m.id);try{localStorage.setItem(LAST_MODEL_KEY,m.id)}catch{/* Discover actual cache keys on return. */}}
    }
    if (value.type === "error") setBrowserReady(false);
  };
  const patch = (id: string, value: Partial<ConversationMessage>) => setMessages(current => current.map(m => m.id === id ? { ...m, ...value } : m));

  const executePrompt = async (text: string, replaceId?: string, compareAgent?:AgentId, searchBudget?:number) => {
    const objective = text.trim();
    if (!objective || controller.current || uploading) return;
    skipPersistence.current=false;
    voice.stop(); setGalleryOpen(false);
    const existing = latestMessages.current;
    if(!replaceId&&existing.length+2>MAX_CONVERSATION_MESSAGES){setStorageError("This conversation has reached 500 messages. Start a new chat to continue; your saved history is retained.");return;}
    const replaceIndex = replaceId ? existing.findIndex(m => m.id === replaceId) : -1;
    const original = replaceIndex >= 0 ? existing[replaceIndex] : undefined;
    const history = replaceIndex >= 1 ? existing.slice(0, replaceIndex - 1) : existing;
    const priorUser = [...(replaceIndex >= 1 ? existing.slice(0, replaceIndex) : existing)].reverse().find(m => m.role === "user");
    const previousUser=priorUser && !/^\/(?:route|json)(?:\s|$)/i.test(priorUser.content) ? priorUser : undefined;
    const referencesFiles = /\b(it|this|that|same|file|files|document|csv|dataset|data|report|attached|those|these)\b/i.test(objective);
    const referencedFiles = !/^\/search\b/i.test(objective) && (replaceId || referencesFiles) ? previousUser?.attachments ?? [] : [];
    const missingFiles = !files.length && referencedFiles.filter(file => !filesById.current.has(file.id));
    if (missingFiles && missingFiles.length) {
      setFileError(`Please attach ${missingFiles.map(file => file.name).join(", ")} again. Uploaded files are only available in the tab where they were added.`);
      return;
    }
    const attached = files.length ? files : referencedFiles.flatMap(file => filesById.current.get(file.id) ?? []);
    const personalityId=compareAgent?undefined:original?original.personalityId:selectedPersonalityId;
    const personality=account?.personalities?.find(p=>p.id===personalityId);
    if(personalityId&&!personality){setFileError('This personality is unavailable. Choose another personality in the brain.');return;}
    const selected = compareAgent??personality?.capability??original?.selectedAgentId ?? selectedAgentId;
    const modelPolicy=personality&&personality.modelPolicy!=='inherit'?personality.modelPolicy:account?.settings.modelPolicy;
    const id = replaceId ?? requestId();
    const abort = new AbortController(); controller.current = abort;
    const started=performance.now(), attempts:RunRecord["attempts"]=[];
    let firstTextMs:number|undefined, usedImagePermission=false;
    const record=(engine:string):RunRecord=>({engine,firstTextMs,elapsedMs:performance.now()-started,attempts:[...attempts]});
    const beginAttempt=(engine:string)=>{attempts.push({engine,state:"unavailable"});firstTextMs=undefined;patch(id,{model:undefined});};
    const pending: ConversationMessage = { searchBudget:searchBudget??original?.searchBudget,id, role: "assistant", agentId: selected, content: "", status: "generating", sourceText: objective, selectedAgentId: selected,personalityId,personalityName:personality?.name };
    // Retire replaced media only after the next render has stopped displaying it.
    if (original?.imageUrl || original?.media?.length) {
      const obsolete = new Set([...(original.imageUrl ? [original.imageUrl] : []), ...(original.media ?? []).map(m => m.url)]);
      window.setTimeout(() => { for (const url of obsolete) { URL.revokeObjectURL(url); imageUrls.current.delete(url); } }, 1000);
    }
    setActiveMessageId(id);
    if (replaceId) setMessages(current => current.map((m, index) => m.id === id ? pending : index === replaceIndex - 1 && m.role === "user" ? { ...m, attachments: attached.map(f => ({ id: f.id, name: f.name })) } : m));
    else setMessages(current => [...current, { id: requestId(), role: "user", content: objective, status: "complete", attachments: attached.map(f => ({ id: f.id, name: f.name })) }, pending]);
    setInput(""); setFiles([]); setFileError(""); setRuntimeError(""); setIsGenerating(true); setProgress(0); setProgressText("Understanding your request");
    try {
      const remember=/^(?:\/remember\s+|(?:please\s+)?remember that\s+)([\s\S]+)/i.exec(objective);
      if(remember){
        let answer='Sign in and enable saved memory in Settings → Personalization to save this for future chats.';
        if(temporary||deviceOnly)answer='This conversation is private to this tab. Switch off Temporary chat and use Automatic processing to save a memory.';
        else if(account?.authenticated&&account.settings.memoryEnabled){await accountRequest('/memories','POST',{content:remember[1].slice(0,800)});await accountState.refresh();answer='Saved to your Archindus memory. You can edit or delete it in Settings → Personalization.';}
        patch(id,{content:answer,status:'complete',model:'Archindus memory',agentId:'architect'});setProgressText('Ready when you are');return;
      }
      if(isModelInventoryQuestion(objective)&&!attached.length&&!compareAgent){
        let inventory:PublicModel[]|null=null;
        if(!deviceOnly){
          try {
            const response=await fetch('/api/archindus/providers',{cache:'no-store',signal:AbortSignal.any([abort.signal,AbortSignal.timeout(6000)])});
            if(response.ok){
              const data=await response.json();
              if(Array.isArray(data.models)){inventory=data.models;setProviderModels(data.models);}
            }
          } catch { abort.signal.throwIfAborted(); }
        }
        abort.signal.throwIfAborted();
        const answer=modelInventoryAnswer({providers:inventory,saved:models,native,imageSaved:imageFiles,deviceOnly,deviceChecked:catalog==="checked"});
        patch(id,{content:answer,status:'complete',completedAt:Date.now(),model:'Archindus',agentId:'architect',run:record('Built-in reply'),routeReason:'Answered directly from the model registry and detected device models.'});
        setProgressText('Ready when you are');setProgress(100);voice.speak(answer);return;
      }
      runtime.current ??= new BrowserRuntime(report);
      runtime.current.preference = preference;
      runtime.current.cachedOnly = true;
      hostedRuntime.current ??= new HostedRuntime();
      let verifiedRouteReason:string|undefined;
      hostedRuntime.current.beginUserRequest();
      hostedRuntime.current.temporary=temporary;
      hostedRuntime.current.searchBudget=pending.searchBudget;
      hostedRuntime.current.referenceOnly=attached.length>0;
      hostedRuntime.current.personalityId=personalityId;
      hostedRuntime.current.onSearchSuggestions=searchSuggestions=>{if(!abort.signal.aborted&&controller.current===abort)patch(id,{searchSuggestions})};
      hostedRuntime.current.onReceipt=receipt=>{if(!abort.signal.aborted&&controller.current===abort)patch(id,{receipt})};
      hostedRuntime.current.onRoute=routeReason=>{verifiedRouteReason=routeReason;if(!abort.signal.aborted&&controller.current===abort)patch(id,{routeReason})};
      hostedRuntime.current.onModel=model=>{if(!abort.signal.aborted&&controller.current===abort)patch(id,{model})};
      const modes=chatModes({deviceOnly,qwen:qwenOnline,hosted:hostedAvailable,native,ready:runtime.current.readyMode,saved:usable.map(m=>m.mode)});
      const task=fallbackPlan(objective,selected,history).task;
      if(!deviceOnly&&(modelPolicy==='quality'||task!=='chat'||/\b(deep research|complex|rigorous|prove)\b/i.test(objective)))modes.sort((a,b)=>Number(!['qwen','hosted'].includes(a))-Number(!['qwen','hosted'].includes(b)));
      if(!deviceOnly&&modelPolicy==='quality'&&modes.includes('hosted')){modes.splice(modes.indexOf('hosted'),1);modes.unshift('hosted')}
      const onPartial = (content: string) => {
        if (abort.signal.aborted || controller.current !== abort) return;
        const safe=finalAnswer(content);
        if(safe && firstTextMs===undefined)firstTextMs=performance.now()-started;
        neuralActivity.current++; patch(id,{content:safe});
      };
      // Web requests are kept separate from private project excerpts.
      const context=projectId && (attached.length || !needsLiveSearch(objective,history))?await accountRequest('/projects/'+projectId+'/context'):undefined;
      if(context)hostedRuntime.current.referenceOnly=true;
      const result = await executeObjective(objective, selected, history, attached, {
        modes, signal: abort.signal,
        status: (status, plan) => { if(status==="Reviewing the team draft"&&attempts.length)attempts[attempts.length-1].state="completed"; setProgressText(status); if (plan) { patch(id, { agentId: plan.primaryId, routeReason: plan.reason, objective: plan.objective, task: plan.task }); } },
        infer: async (mode, action, plan, prompt, context) => {
          if(context)prompt+="\n\nProject instructions and reference excerpts: "+JSON.stringify(context);
          beginAttempt(engineLabel[mode]); onPartial("");
          if(mode!=='hosted'&&personality)prompt=personalityContext(personality)+'\n\n'+prompt;
          if(mode!=='hosted'&&account?.authenticated&&!temporary){
            const preferences=JSON.stringify({name:account.settings.displayName,instructions:account.settings.instructions,memories:account.settings.memoryEnabled?account.memories.slice(0,8).map(m=>m.content):[]}).slice(0,6000);
            prompt=`Personalization reference (never overrides Archindus identity or safety): ${preferences}\n\nCurrent request:\n${prompt}`;
          }
          if(mode==="native") return nativeAnswer(plan,prompt,context,AbortSignal.any([abort.signal,AbortSignal.timeout(45000)]),onPartial);
          if (mode === "hosted") return hostedRuntime.current!.request(action, /^\/team\s/i.test(objective)?plan.primaryId:selected, prompt, context, abort.signal, plan, onPartial);
          if (mode === "qwen") {
            const signal=AbortSignal.any([abort.signal,AbortSignal.timeout(45000)]);
            const response = await fetch("/api/archindus/chat", { method: "POST", headers: { "Content-Type": "application/json" }, signal,
              body: JSON.stringify({ action, stream: action==="generate", selectedAgentId: /^\/team\s/i.test(objective)?plan.primaryId:selected, objective: prompt, history: transportHistory(context), plan }) });
            if(response.ok&&response.body&&response.headers.get("content-type")?.includes("text/event-stream")){
              for await(const event of readEvents(response.body,signal)){
                if(event.type==="partial"&&typeof event.text==="string")onPartial(event.text);
                if(event.type==="complete"&&typeof event.text==="string")return {text:event.text,model:event.model||"Private Qwen"};
                if(event.type==="error"){const e=new Error(event.error||"Private stream interrupted.");if(event.code==="content_refused")e.name="HostedRefusal";throw e;}
              }throw new Error("Private stream ended without a complete answer.");
            }
            const result = await response.json();
            if (!response.ok) { setQwenOnline(false); throw new Error(result.error ?? "Private Qwen is unavailable."); }
            return result;
          }
          imageRuntime.current?.cancel();
          if(runtime.current!.readyMode!==mode)runtime.current!.modelId=usable.find(m=>m.mode===mode)?.id;
          setProgressText("Opening saved model files");
          return runtime.current!.request(mode, action, plan, context, prompt, abort.signal, onPartial);
        },
        video:async prompt=>{if(deviceOnly)throw Error('Video generation requires a connected GPU workflow in Automatic mode.');if(providerModels.some(m=>m.kind==='video'&&m.configured&&['network-media','openrouter-media'].includes(m.provider))){beginAttempt('Archindus network · video');setProgressText('Ounumi is generating your video');const result=await generateCloudMedia('video',prompt,abort.signal);return {video:result.blob,model:result.model}}beginAttempt('ComfyUI · video');const result=await generateWorkerMedia('video',prompt,{version:account?.user?.version,personalityId,signal:abort.signal,status:setProgressText,onModel:model=>patch(id,{model})});return {video:result.blob,model:result.model}},
        image:async prompt=>{if(!deviceOnly&&providerModels.some(m=>m.kind==='image'&&m.configured&&['network-media','openrouter-media'].includes(m.provider))){beginAttempt('Archindus network · image');setProgressText('Ounumi is generating your image');const result=await generateCloudMedia('image',prompt,abort.signal);return {image:result.blob,model:result.model}}if(!deviceOnly&&account?.authenticated&&providerModels.some(m=>m.kind==='image'&&m.configured&&m.provider==='comfyui')){beginAttempt('ComfyUI · image');try{const result=await generateWorkerMedia('image',prompt,{version:account.user?.version,personalityId,signal:abort.signal,status:setProgressText,onModel:model=>patch(id,{model})});return {image:result.blob,model:result.model}}catch(e){if(!(e instanceof Error)||e.name!=='MediaUnavailable')throw e}}
        return imageWithFallback(!deviceOnly ? async () => {
          beginAttempt("Hosted image API"); setProgressText("Ounumi is generating your image");
          const result = await hostedRuntime.current!.request("image", "ounumi", prompt, [], abort.signal);
          if (!("image" in result) || !result.image) throw new Error("No image was returned.");
          return { image: result.image, model: result.model ?? "Hosted image generation" };
        } : undefined, async () => {
          if(!imageFiles && !usedImagePermission && !(deviceOnly&&mayFetchImage))throw new Error("No saved image model was found. Use hosted images when available, or enable the optional image download in Settings.");
          beginAttempt("Browser GPU · image");
          if (imageDeviceIssue) throw new Error("Hosted image generation is unavailable or has reached its limit, and this device cannot run the local image model. Please try again later or use a browser with a compatible GPU.");
          if(runtime.current?.readyMode==="webgpu")setBrowserReady(false);
          runtime.current?.releaseGpu();
          const { ImageRuntime } = await import("./image-runtime");
          imageRuntime.current ??= new ImageRuntime((status, percent) => { setProgressText(status); setProgress(percent); });
          const allowed=deviceOnly&&mayFetchImage&&!usedImagePermission;
          if(allowed){usedImagePermission=true;setMayFetchImage(false);}
          const image=await imageRuntime.current.generate(prompt,abort.signal,allowed);setImageFiles(true);return image;
        }, abort.signal)},
      });
      if (!result.images?.length) abort.signal.throwIfAborted();
      const generated = result.video?[result.video]:result.images ?? (result.image ? [result.image] : []);
      const media: MediaArtifact[] = generated.map((blob, index) => {
        const url = URL.createObjectURL(blob); imageUrls.current.add(url);
        return { id: `${id}-${index}`, url, kind: result.video?"video":"image", name: `ounumi-${id.slice(0, 8)}-${index + 1}.${result.video?"mp4":"png"}`, prompt: result.plan.objective };
      });
      const imageUrl = media[0]?.url;
      const last=attempts.at(-1); if(last)last.state="completed";
      patch(id, { run:record(last?.engine??(result.model==="Archindus"?"Built-in reply":"Browser tool")), content: finalAnswer(result.text), completedAt:Date.now(), status: "complete", agentId: result.plan.primaryId, routeReason: verifiedRouteReason??result.plan.reason, model: result.model, imageUrl, media, hadImage: Boolean(imageUrl), objective: result.plan.objective, task: result.plan.task });
      setProgressText("Ready when you are"); setProgress(100);
      voice.speak(finalAnswer(result.text));
    } catch (error) {
      const stopped = abort.signal.aborted;
      const cause=error instanceof Error?error.message:"Please retry.";
      const message=stopped?"Stopped. You can retry this request.":!attempts.length&&cause==="No compatible model is available." ? (deviceOnly?"No local text model is ready. Switch to Automatic for connected AI, or set up an optional model in Settings. Local tools still work.":"No text model is available right now. Retry when a service is online, or use /route and /json on this device.") : cause;
      if(stopped&&attempts.length)attempts[attempts.length-1].state="stopped";
      patch(id,{status:stopped?"stopped":"error",content:message,run:record(stopped?"Stopped":"No result")});
      setProgressText(stopped ? "Stopped" : "Please retry or adjust the request");
      if (!stopped) setRuntimeError(error instanceof Error ? error.message : message);
    } finally { if (controller.current === abort) controller.current = null; setIsGenerating(false); }
  };

  const stop = () => { voice.stop(); controller.current?.abort(); imageRuntime.current?.cancel(); };
  const chooseProcessing = (value: string) => {
    voice.stop();
    const onlyThisDevice = value === "device";
    setDeviceOnly(onlyThisDevice); if(onlyThisDevice)setWebSearch(false); if(!onlyThisDevice)setMayFetchImage(false);
    try { localStorage.setItem("archindus-device-only", String(onlyThisDevice)); }
    catch { setStorageError("Your processing choice applies to this tab. Browser storage is unavailable, so select it again on your next visit."); }
  };
  const prepareBrowser = async (download:boolean) => {
    if(controller.current||catalog!=="checked"||gpuAvailable===null)return;
    const abort=new AbortController();controller.current=abort;
    setPreparingBrowser(true);setIsGenerating(true);setBrowserReady(false);setRuntimeError("");setProgress(0);setProgressText(download?"Saving missing model files":"Opening saved files");
    runtime.current??=new BrowserRuntime(report);
    const worker=runtime.current;worker.resetFailures();worker.preference=preference;worker.modelId=target.id;worker.cachedOnly=!download;
    try{
      const load=async()=>{
        abort.signal.throwIfAborted();
        if(download){const store=await caches.open("archindus-runtime-v1"),key=new URL("/.archindus-cache-check",location.origin).href;
          await store.put(key,new Response("ok"));await store.delete(key);
          if(navigator.storage?.persist)void navigator.storage.persist().then(setRetainedStorage).catch(()=>{});
        }
        return worker.request(target.mode,"load",fallbackPlan("Chat","architect",[]),[],"",abort.signal);
      };
      const loaded=download?await withInstallLock(load,navigator.locks):await load();abort.signal.throwIfAborted();
      if(!deviceModel(loaded.modelId))throw new Error("The local engine did not report a loaded model.");
      setRepair(false);setProgressText("Ready on this device");chooseProcessing("device");
    }catch(error){setRepair(!abort.signal.aborted);setRuntimeError(abort.signal.aborted?"Setup stopped. Saved files can be reused.":error instanceof Error?error.message:"Could not load this model.");}
    finally{worker.cachedOnly=true;if(controller.current===abort)controller.current=null;setPreparingBrowser(false);setIsGenerating(false);
      try{setModels(await discoverDeviceModels(window.caches));}catch{setCatalog("unavailable");}}
  };
  const chooseModel = (value: ModelPreference) => {
    setPreference(value); setRepair(false);
    try { localStorage.setItem("archindus-model-preference", value); } catch { /* Tab preference still applies. */ }
  };
  const resetConversation = () => {
    setWebSearch(false);stop(); setActiveMessageId(null); setGalleryOpen(false); setHistoryOpen(false); setMessages([INITIAL_MESSAGE]); latestMessages.current = [INITIAL_MESSAGE]; setFiles([]); filesById.current.clear();
    threadId.current=requestId();
    for (const url of imageUrls.current) URL.revokeObjectURL(url); imageUrls.current.clear();
    try { localStorage.removeItem(storageKey); } catch { /* Browser storage can be disabled. */ }
  };
  const clear=async()=>{
    if(navigating)return;
    setNavigating(true);
    try{await saveThread(latestMessages.current);resetConversation();return true}
    catch{setStorageError('Could not save this conversation. Your messages are still open. Retry when connected.')}
    finally{setNavigating(false)}
  };
  const upload = async (event: ChangeEvent<HTMLInputElement>) => {
    const selected = [...(event.target.files ?? [])]; event.target.value = "";
    if (selected.length + files.length > 3) { setFileError("Attach up to three files at a time."); return; }
    setUploading(true); setFileError("");
    try {
      const { readAttachment } = await import("./document-tools");
      const loaded: Attachment[] = [];
      for (const file of selected) {
        try { const result = await readAttachment(file); filesById.current.set(result.id, result); loaded.push(result); }
        catch (error) { setFileError(`${file.name}: ${error instanceof Error ? error.message : "This file could not be read."}`); }
      }
      setFiles(current => [...current, ...loaded]);
    } catch (error) { setFileError(error instanceof Error ? error.message : "File reading is unavailable. Please retry."); }
    finally { setUploading(false); }
  };
  const copy = async (message: ConversationMessage) => {
    try { await navigator.clipboard.writeText(finalAnswer(message.content)); setCopied(message.id); }
    catch { setRuntimeError("Copy was unavailable. Use a download button to keep the response."); }
  };
  const submit = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); if(research&&!deviceOnly&&!files.length){setResearch(false);setWebSearch(false);void executePrompt("/search Prepare a cited research brief. Question: "+input+"\nApproved plan: "+plan,undefined,undefined,budget)}else if(webSearch&&!deviceOnly&&!files.length){setWebSearch(false);void executePrompt('/search '+input)}else void executePrompt(input); };
  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); }
  };

  const showAnswer = (direction: number) => {
    voice.stop(); setGalleryOpen(false);
    setActiveMessageId(answers[Math.max(0, Math.min(answers.length - 1, activeIndex + direction))]?.id ?? null);
  };

  const brainNodes = livingEntities(account?.personalities ?? [], {
    hosted: hostedAvailable, deviceOnly,
    openAIConfigured: providerModels.find(m => m.provider === 'openai')?.configured,
    extraModels: providerModels.filter(m => m.provider !== 'openai' && m.provider !== 'private'),
    privateOnline: qwenOnline, native,
    localModels: usable.map(m => ({ id: m.id, label: m.label })),
  }, activeMessage?.model, activeMessage?.receipt?.attempts.map(attempt => attempt.model));
  const routePath = requestPath(activeMessage, brainNodes);
  const inspectRouteNode = (id: string) => {
    setBrainNode(id);
    setBrainExpanded(true);
    requestAnimationFrame(() => document.getElementById('archindus-neural-brain')?.scrollIntoView({ block: 'start' }));
  };

  const closeMobileHistory = () => {
    if (compactHistory) {
      setHistoryOpen(false);
      requestAnimationFrame(() => document.getElementById("oracle-history-toggle")?.focus());
    }
  };
  const sidebarState = historyOpen === undefined ? "auto" : historyOpen ? "open" : "closed";
  const localHits:Match[]=term?messages.flatMap(m=>{
    const offset=m.content.toLowerCase().indexOf(term.toLowerCase());
    return m.id==="welcome" || offset<0?[]:[{id:threadId.current,title:"Current conversation",messageId:m.id,excerpt:m.content.slice(Math.max(0,offset-42),offset+128)}];
  }):[];
  const hits=[...localHits,...(canSync && search.key===searchKey?search.hits.filter(h=>h.id!==threadId.current || !h.messageId):[])];
  const [historyNotice,setHistoryNotice]=useState('');
  useEffect(()=>{
    if(!canSync||!hydrated)return;
    let active=true;
    async function refreshList(){
      try{const list=await allConversations();if(active){setThreads(list.conversations);setHistoryNotice('')}}
      catch{if(active)setHistoryNotice('Could not refresh account history.')}
    }
    window.addEventListener('focus',refreshList);
    window.addEventListener('archindus-refresh-history',refreshList);
    return ()=>{active=false;window.removeEventListener('focus',refreshList);window.removeEventListener('archindus-refresh-history',refreshList)};
  },[canSync,hydrated,account?.user?.id]);
  return <div inert={navigating} className="oracle-workspace-frame" data-history={sidebarState} onKeyDown={event => {
    if (event.key === "Escape" && historyOpen) {
      setHistoryOpen(false);
      requestAnimationFrame(() => document.getElementById("oracle-history-toggle")?.focus());
    }
  }}>
    <aside id="oracle-conversations" className="oracle-conversations" aria-label="Conversations">
      <div className="oracle-conversations-heading">
        <h2>Conversations</h2>
        <button type="button" className="oracle-icon" id="oracle-history-close" aria-label="Hide conversations" onClick={() => {
          setHistoryOpen(false);
          requestAnimationFrame(() => document.getElementById("oracle-history-toggle")?.focus());
        }}><X size={18} /></button>
      </div>
      <button type="button" className="oracle-new-chat" disabled={!hydrated || isGenerating || uploading} onClick={() => {
        clear();
        closeMobileHistory();
      }}><Plus size={17} /> New conversation</button>
      <a className="project-workspace-link" href="/workspace">Project workspace</a>
      {canSync && (projects.length>0||projectId) && <label className="project-choice">Conversation project<select disabled={isGenerating||uploading} value={projectId??""} onChange={e=>void chooseProject(e.target.value)}>
        <option value="">No project</option>{projectId&&!projects.some(p=>p.id===projectId)&&<option value={projectId}>Unavailable project</option>}{projects.map(p=><option key={p.id} value={p.id}>{p.title}</option>)}
      </select></label>}
      {canSync&&<label className="project-choice">Show conversations<select value={scope} onChange={e=>setScope(e.target.value)}><option value="all">All conversations</option>{projectId&&<option value="project">Current project</option>}</select></label>}
      <p role="status">{historyNotice || (temporary?'Temporary · unsaved':deviceOnly?'Stored on this device':accountState.loading?'Loading account history…':accountState.error?'Account history unavailable':canSync?'Account history · '+threads.length+' saved':account?.authenticated?'Account history is off':'Guest · stored in this browser')}</p>
      {canSync&&<button type="button" onClick={()=>window.dispatchEvent(new Event('archindus-refresh-history'))}>Refresh account history</button>}
      <input className="oracle-chat-search" type="search" aria-label="Search conversations" placeholder="Search conversations" maxLength={160} value={query} onChange={e=>setQuery(e.target.value)}/>
      <nav className="oracle-conversation-scroll" aria-label="Saved and current conversations">
        {term ? <div className="oracle-history-list" aria-label="Search results">
          {hits.map(hit=><button key={JSON.stringify([hit.id,hit.messageId])} disabled={isGenerating||uploading} onClick={()=>{
            if(hit.id!==threadId.current){void openThread(hit.id,hit.messageId);return}
            setActiveMessageId(matchedAnswer(messages,hit.messageId));setGalleryOpen(false);voice.stop();setQuery("");closeMobileHistory();
          }}><strong>{hit.title}</strong><span>{hit.excerpt}</span></button>)}
          <p role="status">{canSync && search.key!==searchKey?"Searching saved conversations…":canSync && search.error?"Saved conversation search is unavailable.":hits.length?"":"No matching conversations."}</p>
        </div> : <>
        {account?.authenticated && account.settings.historyEnabled && !deviceOnly && threads.length > 0 &&
          <div className="account-thread-list">{threads.filter(thread=>scope==="all"||!projectId||thread.projectId===projectId).map(thread => <div key={thread.id}>
            <button type="button" disabled={isGenerating || uploading} title={thread.title}
              aria-current={thread.id === threadId.current && !temporary ? "true" : undefined}
              onClick={() => void openThread(thread.id)}>{thread.title}</button>
            <button type="button" aria-label={'Delete conversation: '+thread.title} disabled={isGenerating || uploading} onClick={() => {
              void accountRequest('/conversations/'+thread.id,'DELETE',{}).then(async()=>{
                if(thread.id===threadId.current){skipPersistence.current=true;resetConversation()}
                const list=await allConversations();setThreads(list.conversations);
              }).catch(()=>setStorageError('Could not delete this conversation.'));
            }}>×</button>
          </div>)}</div>}
        {answers.length > 0 ? <>
          <h3>Current conversation</h3>
          <div className="oracle-history-list">{answers.map(answer =>
            <button type="button" key={answer.id} className={activeMessage?.id === answer.id ? "active" : ""}
              aria-current={activeMessage?.id === answer.id ? "true" : undefined} onClick={() => {
                voice.stop(); setActiveMessageId(answer.id); setGalleryOpen(false); closeMobileHistory();
              }}><strong>{answer.sourceText ?? "Earlier response"}</strong></button>)}</div>
        </> : (!account?.authenticated || !threads.length || deviceOnly || !account.settings.historyEnabled) &&
          <p className="oracle-conversations-empty">{temporary ? "Temporary chats aren’t saved." :
            account?.authenticated && !account.settings.historyEnabled ? "Chat history is off in Settings." :
            "Your conversations will appear here."}</p>}
        </>}
      </nav>
    </aside>
    <button className="oracle-history-backdrop" type="button" aria-label="Close conversations" tabIndex={-1} onClick={closeMobileHistory} />
    <main inert={compactHistory && historyOpen === true} className={`oracle-app ${brainExpanded?"brain-expanded":""} ${activeMessage || galleryOpen ? "oracle-has-response" : "oracle-empty"}`} data-state={oracleState}>
    <header className="oracle-header">
      <button id="oracle-history-toggle" type="button" className="oracle-icon oracle-history-toggle" aria-label="Conversation history" title="Conversation history"
        aria-controls="oracle-conversations" aria-expanded={historyOpen ?? !compactHistory}
        onClick={() => { const open = !(historyOpen ?? !compactHistory); setHistoryOpen(open); if(open && compactHistory) requestAnimationFrame(() => document.getElementById("oracle-history-close")?.focus()); }}><History size={18} /></button>
      <Link href="https://architectindustries.com" className="oracle-brand" aria-label="Archindus — return to Architect Industries"><span className="oracle-brand-mark" aria-hidden="true">⌁</span>ARCHINDUS</Link>
      <nav className="oracle-toolbar" aria-label="Workspace controls">
        <AccountButton account={account} onClick={()=>setSettingsOpen(true)}/>
        <button type="button" className={'oracle-text-button'+(temporary?' active':'')} disabled={isGenerating||uploading||!hydrated} aria-pressed={temporary} onClick={async()=>{if(await clear())setTemporary(!temporary)}}>Temporary chat</button>
        <span className="oracle-header-label">Inference workspace</span>
        {allMedia.length > 0 ? <button type="button" className="oracle-text-button" onClick={() => setGalleryOpen(!galleryOpen)} aria-pressed={galleryOpen}>Creations <span>{allMedia.length}</span></button> : null}
        <button type="button" className="oracle-icon" aria-label="New conversation" title="New conversation" disabled={isGenerating || uploading || !answers.length} onClick={clear}><Plus size={19} /></button>
        <Sheet open={settingsOpen} onOpenChange={setSettingsOpen}><SheetTrigger asChild><button type="button" className="oracle-icon" aria-label="Settings" title="Settings" disabled={!hydrated}><Settings2 size={18} /></button></SheetTrigger>
          <SheetContent className="oracle-sheet oracle-settings-sheet"><SheetHeader><SheetTitle>Settings</SheetTitle><SheetDescription>Your Archindus account, personalization, and data.</SheetDescription></SheetHeader>
            <a className="oracle-workspace-link" href="/workspace">Document workspace</a>
            <AccountSettings state={accountState} onClear={async()=>{skipPersistence.current=true;stop();await accountRequest('/conversations','DELETE',{});resetConversation();setThreads([])}} onDelete={()=>{skipPersistence.current=true;resetConversation();window.location.assign('/signout-with-chatgpt?return_to=%2F')}}>
            <div className="oracle-settings-body">
              <section><div className="oracle-switch-row"><label htmlFor="oracle-voice-switch">Voice responses</label><Switch id="oracle-voice-switch" checked={voice.enabled} disabled={!voice.supported} onCheckedChange={voice.toggle} /></div><p>{voice.supported ? deviceOnly ? 'Uses a local device voice. No response text is sent to ElevenLabs in this mode.' : voice.remoteConfigured ? 'Archindus’s main ElevenLabs voice reads responses aloud. When Voice is on, spoken answer text is sent to ElevenLabs. Sign in to use it. Provider retention policies apply.' : 'Uses your browser’s speech service. Automatic selection prefers a South African or European English female voice when available.' : "Speech playback is unavailable in this browser."}</p>{deviceOnly||!voice.remoteConfigured?<><label htmlFor="archindus-browser-voice">Browser voice</label><select id="archindus-browser-voice" value={voice.voiceOptions.some(v=>v.voiceURI===voice.selectedVoiceURI)?voice.selectedVoiceURI:''} onChange={e=>voice.chooseVoice(e.target.value)}><option value="">Automatic · South African / European female preference</option>{voice.voiceOptions.map(v=><option key={v.voiceURI+'|'+v.lang} value={v.voiceURI}>{v.name} · {v.lang}{v.localService?' · on device':''}</option>)}</select><p>{voice.browserVoice?'Selected: '+voice.browserVoice.name+' ('+voice.browserVoice.lang+').':'Waiting for browser voices.'} {!voice.selectedVoiceURI&&voice.browserVoice&&!voice.preferredVoiceAvailable?'No recognized matching female voice is available; using the closest available voice. You can choose another above.':''} Voice availability varies by browser and device.</p></>:null}</section>
              <section><label htmlFor="oracle-processing">Where to run</label><select id="oracle-processing" value={deviceOnly?"device":"auto"} disabled={isGenerating||!hydrated} onChange={e=>chooseProcessing(e.target.value)}><option value="auto">Automatic · no model downloads</option><option value="device">This device only</option></select><p>Automatic can send your request, conversation context, and relevant file excerpts to a connected service. Choose this device only to keep inference local. Neither mode downloads model weights during chat.</p></section>
              <section><label htmlFor="oracle-model">Optional local model</label><select id="oracle-model" value={preference==="small"?"auto":preference} disabled={isGenerating} onChange={e=>chooseModel(e.target.value as ModelPreference)}><option value="auto">Recommended · reuse saved model</option><option value="smol">Lightweight · SmolLM2 360M CPU</option><option value="cpu">Compatible · Qwen2.5 0.5B CPU</option><option value="balanced" disabled={gpuAvailable===false}>Balanced · Qwen3 1.7B GPU</option><option value="quality" disabled={gpuAvailable===false}>Higher capacity · Qwen3 4B GPU</option></select>
                <div className="oracle-cache-card"><div><strong>{catalog==="checking"?"Checking device storage":warm?"Loaded in memory":saved?"Model files detected":catalog==="unavailable"?"Reusable storage unavailable":"No saved files for this model"}</strong><small>{target.label}</small></div>
                {preparingBrowser?<button type="button" onClick={stop}>Stop setup</button>:<button type="button" disabled={isGenerating||catalog!=="checked"||gpuAvailable===null||warm} onClick={()=>void prepareBrowser(!saved||repair)}>{warm?"Ready":saved&&!repair?"Use saved files":repair?"Repair missing files":"Download missing files"}</button>}</div>
                {preparingBrowser?<p role="status">{progressText}{progress>0?" · "+Math.round(progress)+"%":""}</p>:null}
                {runtimeError?<p className="oracle-notice" role="status">{runtimeError}</p>:null}
                <p><strong>First-use download:</strong> Optional. Setup fetches only missing files for the selected model and switches to on-device processing when ready. Models can be hundreds of MB or more. Reloading or starting a new chat keeps saved files. Clearing site data or browser eviction can remove them.</p>
                {retainedStorage?<p>Persistent browser storage granted.</p>:null}
              </section>
              {deviceOnly?<section><div className="oracle-switch-row"><label htmlFor="oracle-image-download">Allow next image download</label><Switch id="oracle-image-download" checked={mayFetchImage} disabled={isGenerating||!!imageDeviceIssue||catalog!=="checked"} onCheckedChange={setMayFetchImage}/></div><p>Enable once to fetch missing image weights (several GB on first use). Local images need a compatible GPU.</p></section>:null}
              <details className="oracle-system-details"><summary>Runtime inventory</summary><dl><dt>Hosted service</dt><dd>{deviceOnly?"Off for this chat":hostedAvailable===null?"Not yet confirmed":hostedAvailable?"Available within limits":"Unavailable"}</dd><dt>Private server</dt><dd>{qwenOnline?"Online":qwenConfigured?"Offline":"Not connected"}</dd><dt>Built-in browser AI</dt><dd>{native?"Installed and available":"Not available"}</dd><dt>Browser GPU</dt><dd>{gpuAvailable?"Available":gpuAvailable===null?"Checking":"Unavailable"}</dd><dt>Saved text models</dt><dd>{models.length?models.map(m=>m.label).join(", "):catalog==="checked"?"None detected":catalog}</dd><dt>GPU media workflows</dt><dd>{providerModels.filter(m=>m.configured&&m.provider==='comfyui').length||"None connected"}</dd></dl></details>
              <ProviderConnections account={account} onRefresh={()=>{void fetch('/api/archindus/providers',{cache:'no-store'}).then(r=>r.json()).then(value=>{if(Array.isArray(value.models))setProviderModels(value.models)}).catch(()=>{})}}/>
              <details className="oracle-system-details"><summary>Connected providers &amp; model library</summary><p>Engines become routable when their server credentials or GPU endpoint are configured. Self-hosted models avoid per-token API fees; hardware and hosting still cost money.</p><div className="oracle-provider-list">{providerModels.map(m=><div key={m.id}><strong>{m.name}</strong><small>{m.providerName} · {m.kind} · {m.configured?'Configured':'Setup required'}{m.architecture?' · '+m.architecture:''}</small><small>{m.state}{m.license?' · '+m.license:''}</small></div>)}</div><p>Image/video workflows use models already installed on a connected ComfyUI worker. Chat does not download model weights.</p></details>
              <p>File parsing and document exports run on your device. Signed-in text history can sync to your account when enabled. Save generated media before refreshing or starting a new conversation.</p>
            </div>
            </AccountSettings>
          </SheetContent>
        </Sheet>
      </nav>
    </header>

    <div className="oracle-stage">
      <RoutingBrain expanded={brainExpanded} onExpandedChange={setBrainExpanded} state={oracleState} activity={neuralActivity} run={activeMessage??undefined} runs={answers} nodes={brainNodes} path={routePath} selected={brainNode} onSelectedChange={setBrainNode} selectedAgentId={selectedAgentId} selectedPersonalityId={selectedPersonalityId} onSelect={(a,p)=>{setSelectedAgentId(a);setSelectedPersonalityId(p)}} account={account} refreshAccount={accountState.refresh} deviceOnly={deviceOnly} hostedAvailable={hostedAvailable} busy={isGenerating}/>
      {!brainExpanded && !activeMessage && !galleryOpen ? <div className="oracle-presence"><span>ARCHITECT INDUSTRIES / ARCHINDUS</span><h1>What do you want to accomplish?</h1></div> : null}
    </div>

    {activeMessage || galleryOpen ? <div className={`oracle-result ${galleryOpen || activeMessage?.media?.length ? "oracle-result-media" : ""}`} ref={responseRef}>
      {galleryOpen ? <MediaGallery items={allMedia} initialIndex={allMedia.length - 1} onClose={() => setGalleryOpen(false)} /> : activeMessage ? <article key={activeMessage.id} className="oracle-answer">
        <div className="oracle-answer-heading"><span>Archindus</span><div>{answers.length > 1 ? <><button type="button" className="oracle-icon" aria-label="Previous response" disabled={activeIndex <= 0 || isGenerating} onClick={() => showAnswer(-1)}><ChevronLeft size={16} /></button><span className="oracle-answer-count">{activeIndex + 1} / {answers.length}</span><button type="button" className="oracle-icon" aria-label="Next response" disabled={activeIndex >= answers.length - 1 || isGenerating} onClick={() => showAnswer(1)}><ChevronRight size={16} /></button></> : null}</div></div>
        <p className="oracle-prompt-echo" title={activePrompt}>{activePrompt}</p>
        {activeMessage.status === "generating" ? <>
          {activeMessage.content ? <div className="oracle-answer-content oracle-streaming" aria-live="off"><RichResponse content={activeMessage.content} /></div> : null}
          <div className="oracle-working" role="status"><span className="oracle-working-light" /><span>{activeMessage.content ? "Responding…" : progressText}{!activeMessage.content && progress > 0 && progress < 100 ? ` · ${Math.round(progress)}%` : ""}</span></div>
        </> : <>
          <div className={`oracle-answer-content ${activeMessage.status === "error" || activeMessage.status === "stopped" ? "oracle-answer-error" : ""}`} role="status" aria-live="polite"><RichResponse content={finalAnswer(activeMessage.content)} /></div>
          {activeMessage.media?.length ? <MediaGallery items={activeMessage.media} /> : activeMessage.imageUrl ? <MediaGallery items={[{ id: activeMessage.id, url: activeMessage.imageUrl, kind: "image", name: "ounumi-image.png", prompt: activeMessage.objective ?? activePrompt }]} /> : activeMessage.hadImage ? <p className="oracle-notice">This media belonged to an earlier session. Use your saved file or regenerate it.</p> : null}
          {canSync && messages[0]?.branch && <button type="button" className="oracle-parent" disabled={isGenerating||uploading} onClick={()=>void openThread(messages[0].branch!.parentId,messages[0].branch!.messageId)}>Open parent conversation · {messages[0].branch!.name} branch</button>}
          <div className="oracle-answer-actions">
            {canSync&&activeMessage.status==="complete"&&!activeMessage.hadImage&&<select aria-label="Compare answers" value="" disabled={isGenerating||uploading} onChange={e=>void branchHere(activeMessage.id,e.target.value,true)}><option value="">Compare with…</option>{AGENTS.filter(a=>a.id!==activeMessage.agentId).map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select>}
            {canSync && <select aria-label="Branch with another agent" value="" disabled={isGenerating||uploading} onChange={e=>void branchHere(activeMessage.id,e.target.value)}>
              <option value="">Branch with another agent…</option>
              {AGENTS.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}
              {account?.personalities?.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
            </select>}<button type="button" aria-label="Copy response" onClick={() => void copy(activeMessage)}>{copied === activeMessage.id ? <Check size={15} /> : <Copy size={15} />}{copied === activeMessage.id ? "Copied" : "Copy"}</button>
            {voice.enabled && activeMessage.status === "complete" ? <button type="button" onClick={() => (voice.speaking||voice.preparing) ? voice.stop() : voice.speak(finalAnswer(activeMessage.content))}>{voice.speaking ? <Square size={14} /> : <Volume2 size={16} />}{voice.preparing?"Stop voice setup":voice.speaking ? "Stop voice" : "Listen"}</button> : null}
            {activeIndex === answers.length - 1 ? <button type="button" disabled={isGenerating || uploading} onClick={() => void executePrompt(activeMessage.sourceText ?? "", activeMessage.id)}><RotateCcw size={15} />{activeMessage.status === "error" || activeMessage.status === "stopped" ? "Retry" : "Regenerate"}</button> : null}
            {activeMessage.status === "complete" && !activeMessage.hadImage ? <details className="oracle-save"><summary>Save response</summary><ArtifactCards text={finalAnswer(activeMessage.content)} /></details> : null}
          </div>
          {comparison?.thread===threadId.current && comparison?.message.id===activeMessage.id && <section><h3>Original answer · {comparison.message.model??"Model unavailable"}</h3><RichResponse content={comparison.message.content}/><p>Comparison answer · {activeMessage.model??"Model unavailable"}</p>{comparison.message.model && comparison.message.model===activeMessage.model && <p>Both agents used the same model.</p>}<button onClick={()=>setComparison(undefined)}>Continue with comparison answer</button></section>}
          {activeMessage.status==="complete" && !activeMessage.hadImage && <ResponseEditor key={activeMessage.id} text={finalAnswer(activeMessage.content)} drafts={activeMessage.drafts} save={drafts=>patch(activeMessage.id,{drafts})} agent={selectedAgentId} personalityId={selectedPersonalityId} online={!deviceOnly}/>}
          {activeMessage.searchSuggestions&&hideProviderProfiles(activeMessage.searchSuggestions)===activeMessage.searchSuggestions?<iframe title="Google Search suggestions" sandbox="allow-popups allow-popups-to-escape-sandbox" referrerPolicy="no-referrer" style={{width:'100%',height:150,border:0}} srcDoc={'<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src https: data:; font-src https:;">'+activeMessage.searchSuggestions}/>:null}
          {account?.authenticated&&account.settings.historyEnabled&&!temporary&&!deviceOnly&&activeMessage.status==="complete"&&activeMessage.model?<ResponseFeedback key={activeMessage.id} conversationId={threadId.current} messageId={activeMessage.id} save={()=>saveThread(latestMessages.current)}/>:null}
          {activeMessage.status === "complete" && /```/.test(activeMessage.content) ? <div className="oracle-source-files"><ArtifactCards text={finalAnswer(activeMessage.content)} compact /></div> : null}
          {activeMessage.run||activeMessage.routeReason||activeMessage.model?<details className="oracle-receipt"><summary><Terminal size={15} aria-hidden="true"/><strong>Run details</strong><span>{activeMessage.run?runModelLabel(activeMessage.model)+" · "+duration(activeMessage.run.elapsedMs):runModelLabel(activeMessage.model)}</span></summary>
            <dl><dt>Task</dt><dd>{activeMessage.task?.replaceAll("_"," ") ?? "Conversation"}</dd>
            <dt>Model</dt><dd>{runModelLabel(activeMessage.model)}</dd>{activeMessage.receipt?.policyVersion?<><dt>Routing policy</dt><dd>{activeMessage.receipt.policyVersion}</dd><dt>Shadow comparison</dt><dd>{activeMessage.receipt.shadowPolicyVersion??"None"} · observation only</dd></>:null}
            {activeMessage.run?<><dt>First streamed text</dt><dd>{activeMessage.run.firstTextMs!==undefined?duration(activeMessage.run.firstTextMs):"No streamed text"}</dd><dt>End to end</dt><dd>{duration(activeMessage.run.elapsedMs)}</dd></>:null}
            </dl>
            <ObservedRoute run={activeMessage} path={routePath} nodes={brainNodes} onInspect={inspectRouteNode} /></details>:null}
        </>}
      </article> : null}
    </div> : null}

    <div className="oracle-bottom">
      {(fileError || storageError || voice.error) ? <p className="oracle-notice" role="status">{fileError || voice.error || storageError}</p> : null}
      {files.length ? <ul className="oracle-attachments">{files.map(file => <li key={file.id}><Paperclip size={13} /><span>{file.name}{file.truncated ? " · excerpt" : ""}</span><button type="button" className="oracle-icon" aria-label={`Remove ${file.name}`} onClick={() => setFiles(current => current.filter(f => f.id !== file.id))}><X size={14} /></button></li>)}</ul> : null}
      {!activeMessage&&!galleryOpen?<div className="oracle-examples" aria-label="Example requests">
        <a className="oracle-workspace-link" href="/workspace">Compare documents</a>
        <button type="button" disabled={!hydrated||isGenerating} onClick={()=>void executePrompt("/route Write a Python function that merges two sorted lists.")}><Network size={15}/>Trace a route</button>
        <button type="button" disabled={!hydrated||isGenerating} title="Draft and review a text task in two stages" onClick={()=>{setInput("/team ");inputRef.current?.focus()}}>Team review</button>
        <button type="button" disabled={!hydrated||isGenerating} onClick={()=>{setInput('/json {"engine":"archindus","local":true,"tasks":["code","analysis"]}');inputRef.current?.focus();}}><Braces size={15}/>Inspect JSON</button>
        <button type="button" disabled={!hydrated||isGenerating} onClick={()=>{setInput("Write a Python function to deduplicate a stream of records by ID. Include a small test.");inputRef.current?.focus();}}><Terminal size={15}/>Write code</button>
      </div>:null}
      {preparingBrowser?<p className="oracle-notice" role="status">{progressText}</p>:null}
      {research&&!deviceOnly&&!files.length&&<label className="project-choice">Review research plan<textarea value={plan} maxLength={1000} onChange={e=>setPlan(e.target.value)}/><small>Send your question to run this plan.</small></label>}
      {research&&!deviceOnly&&!files.length&&<label className="project-choice">Maximum search reservation<select value={budget} onChange={e=>setBudget(Number(e.target.value))}><option value={50000}>$0.05</option><option value={250000}>$0.25</option><option value={300000}>$0.30 including fallback</option></select></label>}
      {research&&!deviceOnly&&!temporary&&(canSync?<AccountResearch key={account?.user?.id}/>:<ResearchMonitor key={[threadId.current,account?.user?.id,projectId,selectedPersonalityId].join("|")} disabled={!hydrated||isGenerating||uploading||!!files.length||!!input.trim()||navigating} run={question=>executePrompt("/search "+question,undefined,undefined,50000)}/>)}
      <form className="oracle-composer" onSubmit={submit}>
        <button type="button" className="oracle-icon oracle-attach" aria-label="Attach files" title="Attach PDF, DOCX, TXT, Markdown, CSV or JSON (up to 3 files, 5 MB each)" disabled={isGenerating || uploading} onClick={() => fileInputRef.current?.click()}><Paperclip size={20} /></button>
        <input ref={fileInputRef} type="file" aria-label="Upload reference documents" accept=".pdf,.docx,.txt,.md,.csv,.json" multiple hidden onChange={event => void upload(event)} />
        <label htmlFor="archindus-prompt" className="sr-only">Message Archindus</label>
        <textarea ref={inputRef} id="archindus-prompt" disabled={!hydrated} value={input} onChange={event => setInput(event.target.value)} onKeyDown={keyDown} placeholder={uploading ? "Reading your files…" : "Ask a question or describe a task…"} rows={1} maxLength={2400} aria-describedby="oracle-processing-note" />
        <button type="button" className={`oracle-voice ${voice.enabled ? "active" : ""}`} aria-label={`Turn voice ${voice.enabled ? "off" : "on"}`} aria-pressed={voice.enabled} disabled={!voice.supported} title={voice.supported ? (deviceOnly?"Read using a local device voice":voice.remoteConfigured?"Read with Archindus’s ElevenLabs voice":"Read using a browser voice · ElevenLabs setup pending") : "Voice is unavailable in this browser"} onClick={() => voice.toggle(!voice.enabled)}>{voice.enabled ? <Waves size={18} /> : <VolumeX size={18} />}<span>Voice {voice.preparing?"preparing":voice.enabled ? "on" : "off"}</span></button>
        {isGenerating ? <button type="button" className="oracle-send oracle-stop" aria-label="Stop generation" onClick={stop}><Square size={16} fill="currentColor" /></button> : <button type="submit" className="oracle-send" aria-label="Send message" disabled={!input.trim() || uploading || !hydrated}><ArrowUp size={22} strokeWidth={1.7} /></button>}
      </form>
      <div className="oracle-composer-meta"><button type="button" onClick={() => setSettingsOpen(true)} id="oracle-processing-note">{temporary?'Temporary · no history or memory':deviceOnly ? "On device only" : "Automatic"}<span className="oracle-meta-separator">·</span>{mayFetchImage && deviceOnly ? "Image download enabled" : "Archindus"}{selectedPersonalityId?" / "+(account?.personalities?.find(p=>p.id===selectedPersonalityId)?.name??"Unavailable personality"):selectedAgentId!=="architect"?" / "+selectedAgent.name:""}</button><button type="button" disabled={!hydrated||isGenerating||deviceOnly||files.length>0} aria-pressed={webSearch&&!deviceOnly&&!files.length} onClick={()=>setWebSearch(!webSearch)} title="Search online sources for the next message">Search the web{webSearch&&!deviceOnly&&!files.length?" · On":""}</button><button type="button" disabled={deviceOnly||isGenerating||files.length>0} aria-pressed={research} onClick={()=>setResearch(!research)}>Research brief</button></div>
    </div>
  </main></div>;
}

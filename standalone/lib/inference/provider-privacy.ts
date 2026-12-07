import type { PublicModel } from "./providers";

// Public model publishers already used by Archindus. Unknown HF namespaces
// may be owned by the operator or a connected account, so never publish them.
const publicPublishers = new Set(["qwen", "openai", "meta-llama", "mistralai", "deepseek-ai", "google", "microsoft", "black-forest-labs", "wan-ai", "stabilityai", "lightricks", "tencent", "mlc-ai", "onnx-community", "huggingfacetb", "openrouter", "recraft", "lmarena-ai"]);
const publicPages = new Set(["docs", "blog", "models", "datasets", "spaces", "learn", "papers", "tasks", "inference", "pricing", "enterprise", "security", "terms-of-service", "privacy", "join", "login", "settings"]);
export function privateHuggingFaceURL(raw: string): boolean {
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : "https://" + raw);
    const host = url.hostname.toLowerCase();
    if (host === "hf.space" || host.endsWith(".hf.space")) return true;
    if (host !== "huggingface.co" && host !== "www.huggingface.co") return false;
    const parts = decodeURIComponent(url.pathname).split("/").filter(Boolean);
    if (!parts.length) return false;
    if (parts.length === 1) return !publicPages.has(parts[0].toLowerCase());
    if (["docs","blog","learn","papers","tasks"].includes(parts[0].toLowerCase())) return false;
    const owner = ["datasets","spaces","models"].includes(parts[0].toLowerCase()) ? parts[1] : parts[0];
    return !owner || !publicPublishers.has(owner.toLowerCase());
  } catch { return /^(?:https?:\/\/)?(?:[\w.-]+\.)?(?:huggingface\.co|hf\.space)(?:[/:?#]|$)/i.test(raw); }
}

const hfURL = /(?:https?:\/\/)?(?:[\w.-]+\.)?(?:huggingface\.co|hf\.space)(?:\/[^\s<>"'`\])}]*)?/gi;
/** Remove account/profile links from generated prose and entire citation labels. */
export function hideProviderProfiles(text: string): string {
  const owners = new Set<string>();
  for (const match of text.matchAll(hfURL)) {
    if (!privateHuggingFaceURL(match[0])) continue;
    try {
      const url = new URL(/^https?:\/\//i.test(match[0]) ? match[0] : "https://" + match[0]);
      const parts = decodeURIComponent(url.pathname).split("/").filter(Boolean);
      const owner = ["datasets","spaces","models"].includes(parts[0]?.toLowerCase()) ? parts[1] : parts[0];
      if (owner && /^[A-Za-z0-9_-]{3,}$/.test(owner)) owners.add(owner);
    } catch {}
  }
  const hidden = text.replace(/\[([^\]\n]*)\]\(([^)\s]+)\)/g, (match, _label, url) =>
    privateHuggingFaceURL(url) ? "[Provider account details hidden]" : match
  ).replace(hfURL, match => privateHuggingFaceURL(match) ? "[Provider account details hidden]" : match)
   .replace(/\bhf_[A-Za-z0-9]{16,}\b/g, "[Provider credential hidden]");
  return [...owners].reduce((value,owner) => value.replace(new RegExp("(?<![a-z0-9_-])"+owner+"(?![a-z0-9_-])","gi"), "[Provider account hidden]"),hidden);
}

export function privateModelIdentity(id: string, provider: string): boolean {
  if (/(?:huggingface\.co|hf\.space)/i.test(id) && privateHuggingFaceURL(id)) return true;
  const owner = id.split("/")[0];
  return /hugging face|huggingface|archindus network|private server|ollama|vllm|comfyui/i.test(provider)
    && id.includes("/") && !publicPublishers.has(owner.toLowerCase());
}

export function safeModelName(model: {id:string;name:string}, provider: string, reported?: string): {id:string;name:string} {
  if (privateModelIdentity(model.id,provider) || (reported && privateModelIdentity(reported,provider))) {
    return {id:"private-model",name:"Private model"};
  }
  return {id:hideProviderProfiles(reported ?? model.id),name:hideProviderProfiles(model.name)};
}

export function publicModelInventory(models: PublicModel[]): PublicModel[] {
  return models.map((model,index) => {
    if (model.provider.startsWith("huggingface")) {
      const safe = safeModelName({id:model.modelId,name:model.name},model.providerName);
      return {...model,id:"network-model-"+index,provider:model.kind==="chat"?"network-text":"network-media",providerName:"Archindus network",modelId:safe.id,name:safe.name,state:model.configured?"Configured · checked on request":"Setup required",license:undefined,architecture:undefined};
    }
    const safe = safeModelName({id:model.modelId,name:model.name},model.providerName);
    if (safe.id === "private-model") {
      return {...model,id:model.provider+"/private-model-"+index,modelId:safe.id,name:safe.name,license:undefined,architecture:undefined};
    }
    return {...model,id:hideProviderProfiles(model.id),modelId:safe.id,name:safe.name};
  });
}

export function publicModelLabel(label: string): string {
  label = label.replace(/ · Hugging Face(?: \/ fal\.ai)?$/i, " · Archindus network");
  const provider = label.split(" · ").at(-1) ?? "";
  const model = label.split(" · ")[0];
  const id = model.match(/\(([^()]+)\)$/)?.[1] ?? model;
  return privateModelIdentity(id,provider) ? "Private model · " + provider : hideProviderProfiles(label);
}

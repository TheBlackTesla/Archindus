import {publicModelInventory} from "../../../../lib/inference/provider-privacy";
import {cloudMediaInventory} from '../../../../lib/inference/cloud-media';
import {withEmailAuth} from '../../../../lib/email-auth';
import {env} from 'cloudflare:workers';
import {environmentForRequest} from '../../../../lib/inference/user-environment';
import {MODEL_CATALOG} from '../../../../lib/inference/models';
import {IMAGE_MODEL,FALLBACK_IMAGE_MODEL} from '../../../../lib/inference/hosted';
import {providerConfiguration,discoverLocalModels} from '../../../../lib/inference/providers';
import {comfyConfiguration,mediaInventory,OPEN_MEDIA_CATALOG} from '../../../../lib/inference/comfy';
async function handle(request:Request){const {values}=await environmentForRequest(request);const config=providerConfiguration(values),media=mediaInventory(comfyConfiguration(values));
 const groq=config.providers.find(p=>p.id==='groq');
 if(groq){const available=await discoverLocalModels(groq,fetch,request.signal);for(const item of config.inventory.filter(m=>m.provider==='groq'))item.state=available.some(m=>m.id===item.modelId)?item.state+' · listed by Groq':'Configured · not listed or discovery unavailable';}
 const openAIConfigured=!!values.OPENAI_API_KEY&&values.ARCHINDUS_HOSTED_ENABLED==='true';
 const imageModels=[IMAGE_MODEL,FALLBACK_IMAGE_MODEL].map(modelId=>({id:'openai/'+modelId,provider:'openai',providerName:'OpenAI',name:modelId,modelId,kind:'image' as const,configured:openAIConfigured,state:openAIConfigured?'Configured · availability checked on request':'Setup required'}));
 const privateModel=process.env.ARCHINDUS_QWEN_MODEL?.trim()||'Qwen/Qwen3.8-27B';
 const privateConfigured=!!process.env.ARCHINDUS_QWEN_ENDPOINT?.trim();
 return Response.json({models:publicModelInventory([...imageModels,...cloudMediaInventory(values),...MODEL_CATALOG.map(m=>({id:'openai/'+m.id,provider:'openai',providerName:'OpenAI',name:m.name,modelId:m.id,kind:'chat' as const,configured:!!values.OPENAI_API_KEY&&values.ARCHINDUS_HOSTED_ENABLED==='true',state:values.OPENAI_API_KEY?'Credential configured · availability checked on request':'Setup required',input:m.input,output:m.output})),...config.inventory,{id:'private/qwen',provider:'private',providerName:'Private server',name:privateModel,modelId:privateModel,kind:'chat' as const,configured:privateConfigured,state:privateConfigured?'Configured · availability checked on request':'Setup required'},...media,...OPEN_MEDIA_CATALOG.filter(m=>!media.some(w=>w.modelId===m.modelId))]),issues:config.issues,notes:'Configured does not mean live-verified. Self-hosted API fees exclude hardware, power and hosting costs.'},{headers:{'Cache-Control':'no-store'}})}

export const GET=(request:Request)=>withEmailAuth(request,env as unknown as Record<string,unknown>,()=>handle(request));

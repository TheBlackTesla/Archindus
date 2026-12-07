import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const root=new URL('../',import.meta.url).pathname;
await build({entryPoints:[root+'app/archindus/model-inventory.ts'],bundle:true,platform:'node',format:'esm',outfile:root+'outputs/model-inventory.mjs',logLevel:'silent'});
const {isModelInventoryQuestion,modelInventoryAnswer}=await import('../outputs/model-inventory.mjs');
test('recognizes questions about Archindus model count and list',()=>{
 for(const query of ['How many AI models live within you?','How many models are in Archindus?','Which models are available?','List all your AI models','/models'])assert.ok(isModelInventoryQuestion(query),query);
 for(const query of ['How many models of cars are there?','Which models should I train?','Explain how many models live within Archindus in a fictional story'])assert.ok(!isModelInventoryQuestion(query),query);
});
test('counts registered configured models, excludes dynamic pools, deduplicates browser variants and preserves unknown state',()=>{
 const model=(id,kind,configured)=>({id,modelId:id,name:id,providerName:'Provider',kind,configured});
 const options={providers:[model('a','chat',true),model('b','image',true),model('c','video',false),model('openrouter/free','chat',true)],saved:[{label:'Qwen3 4B · GPU'},{label:'Qwen3 4B · GPU'}],native:false,imageSaved:false,deviceOnly:false,deviceChecked:true};
 const answer=modelInventoryAnswer(options);
 assert.match(answer,/\*\*2 configured connected model entries\*\*/);
 assert.match(answer,/\*\*3 listed connected model entries\*\*/);
 assert.match(answer,/\*\*1\*\* detected on this device/);
 assert.match(modelInventoryAnswer({...options,providers:null}),/network-wide count is currently unknown/);
 assert.match(modelInventoryAnswer({...options,deviceOnly:true}),/connected models are excluded/);
});

import type { PublicModel } from "../../lib/inference/providers";
import type { DeviceModel } from "./device-models";

export function isModelInventoryQuestion(text: string): boolean {
  const question = text.trim().replace(/^(?:hey archindus[,! ]*|please\s+|can you tell me\s+|tell me\s+)/i, "");
  return /^(?:how many\b[^?\n]{0,120}\bmodels?\b|(?:what|which)\s+(?:\w+\s+){0,3}models?\b|list\s+(?:(?:all|the|your|available|connected|configured|ai)\s+)*models?\b|\/models\s*$)/i.test(question)
    && !/\b(?:train|build|create|compare|recommend|should|would|exist in the world|models? (?:of|for) (?!archindus|your network|this system))\b/i.test(question);
}

export function modelInventoryAnswer(options: {
  providers: PublicModel[] | null;
  saved: DeviceModel[];
  native: boolean;
  imageSaved: boolean;
  deviceOnly: boolean;
  deviceChecked: boolean;
}): string {
  const { providers, saved, native, imageSaved, deviceOnly, deviceChecked } = options;
  // Quantization and execution-provider variants of the same browser model count once.
  const local = new Set(saved.map(model => model.label.replace(/ · (?:GPU|CPU)$/, "")));
  if (native) local.add("Built-in browser AI (identity not exposed)");
  if (imageSaved) local.add("Stable Diffusion 1.5");
  const catalog = new Map((providers ?? []).filter(model => model.modelId !== "openrouter/free").map(model => [model.id, model]));
  const configured = [...catalog.values()].filter(model => model.configured);
  const text = configured.filter(model => model.kind === "chat").length;
  const image = configured.filter(model => model.kind === "image").length;
  const video = configured.filter(model => model.kind === "video").length;
  const localDetails = local.size ? [...local].join(", ") : "None detected";
  const localStatus = `**${local.size}** detected on this device${deviceChecked ? "" : " (device scan incomplete)"} — ${localDetails}.`;
  if (deviceOnly) return `Archindus has ${localStatus}\n\nDevice-only mode is on, so connected models are excluded. Saved files may still need to be loaded or repaired.`;
  if (!providers) return `I couldn't retrieve the connected model registry right now. Archindus has ${localStatus}\n\nThe network-wide count is currently unknown. Try again shortly.`;
  return `Archindus has **${configured.length} configured connected model entries** in its network and **${catalog.size} listed connected model entries** in its library.\n\n- Text and reasoning: ${text}\n- Image generation: ${image}\n- Video generation: ${video}\n- On-device: ${localStatus}\n\n${configured.length ? "Configured models: " + configured.map(model => model.name + " (" + model.providerName + ")").join(", ") + ".\n\n" : ""}Each connected entry represents a model at a specific provider or runtime. Configuration does not guarantee current availability. Dynamic provider pools, personalities, empty neural nodes and local tools are excluded.`;
}

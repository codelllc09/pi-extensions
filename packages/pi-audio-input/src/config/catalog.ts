/** Public speech endpoints. IDs match Pi when the same provider has a speech API. */
export interface Limits {
	maxAudioSeconds?: number;
	maxAudioBytes?: number;
}

interface Profile extends Limits {
	name: string;
	model?: string;
	url?: string;
	api?: "multipart" | "token-plan" | "gateway" | "chat" | "workers";
}

const qwenPlan = {
	api: "token-plan", model: "qwen-audio-3.0-asr-flash", maxAudioSeconds: 300,
	url: "https://token-plan.maas.qwencloudapi.com/api/v1/services/aigc/multimodal-generation/generation",
} as const;
const qwenPlanCN = {
	...qwenPlan,
	url: "https://token-plan.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation",
};
const glm = {
	api: "multipart", model: "glm-asr-2512", maxAudioSeconds: 30, maxAudioBytes: 25_000_000,
	url: "https://open.bigmodel.cn/api/paas/v4/audio/transcriptions",
} as const;
const minimax = {
	api: "multipart", model: "asr-1.0", maxAudioSeconds: 500, maxAudioBytes: 50_000_000,
} as const;

const xiaomi = { api: "chat", model: "mimo-v2.5-asr", maxAudioBytes: 7_499_982 } as const;

// File limits count the full WAV. Strict upper bounds exclude the last byte or sample.
export const catalog = {
	azure: { name: "Azure Speech", maxAudioSeconds: 18000, maxAudioBytes: 499_999_999 },
	google: { name: "Google Cloud Speech-to-Text", maxAudioBytes: 44 + 60 * 32000 - 2 },
	deepseek: {
		name: "DeepSeek ASR", api: "multipart", url: "https://api.deepseek.com/v1/tools/asr",
		maxAudioSeconds: 120, maxAudioBytes: 8 * 1024 * 1024,
	},
	"minimax-cn": { ...minimax, name: "MiniMax CN", url: "https://api.minimax.cn/v1/speech_to_text" },
	minimax: { ...minimax, name: "MiniMax International", url: "https://api.minimax.io/v1/speech_to_text" },
	"zai-coding-cn": { ...glm, name: "GLM CN" },
	zai: { ...glm, name: "Z.AI", url: "https://api.z.ai/api/paas/v4/audio/transcriptions" },
	"qwen-token-plan-cn": { ...qwenPlanCN, name: "Qwen Team CN" },
	"qwen-token-plan-individual-cn": { ...qwenPlanCN, name: "Qwen Individual CN" },
	"qwen-token-plan": { ...qwenPlan, name: "Qwen Team" },
	"qwen-token-plan-individual": { ...qwenPlan, name: "Qwen Individual" },
	openai: {
		name: "OpenAI", api: "multipart", model: "gpt-transcribe",
		url: "https://api.openai.com/v1/audio/transcriptions", maxAudioBytes: 25_000_000,
	},
	groq: {
		name: "Groq", api: "multipart", model: "whisper-large-v3-turbo",
		url: "https://api.groq.com/openai/v1/audio/transcriptions", maxAudioBytes: 25_000_000,
	},
	mistral: {
		name: "Mistral", api: "multipart", model: "voxtral-mini-transcribe-3",
		url: "https://api.mistral.ai/v1/audio/transcriptions", maxAudioSeconds: 3600, maxAudioBytes: 500_000_000,
	},
	together: {
		name: "Together", api: "multipart", model: "openai/whisper-large-v3",
		url: "https://api.together.ai/v1/audio/transcriptions", maxAudioSeconds: 14400, maxAudioBytes: 80_000_000 - 4096,
	},
	openrouter: {
		name: "OpenRouter", api: "multipart", model: "openai/whisper-1",
		url: "https://openrouter.ai/api/v1/audio/transcriptions", maxAudioBytes: 25_000_000,
	},
	xai: {
		name: "xAI", api: "multipart", model: "grok-voice-transcribe-2.0",
		url: "https://api.grok.com/v1/stt", maxAudioBytes: 500_000_000,
	},
	huggingface: {
		name: "Hugging Face", api: "multipart", model: "openai/whisper-large-v3",
		url: "https://router.huggingface.co/v1/audio/transcriptions",
	},
	opencode: {
		name: "OpenCode", api: "multipart", model: "gpt-transcribe",
		url: "https://opencode.ai/inference/openai/v1/audio/transcriptions", maxAudioBytes: 25_000_000,
	},
	"ant-ling": {
		name: "Ant Ling", api: "multipart", model: "Ming-3.0-asr-tiny",
		url: "https://api.ant-ling.com/v1/audio/transcriptions", maxAudioSeconds: 30, maxAudioBytes: 10_000_000,
	},
	"vercel-ai-gateway": {
		name: "Vercel AI Gateway", api: "gateway", model: "openai/gpt-transcribe",
		url: "https://ai-gateway.vercel.sh/v4/ai/transcription-model", maxAudioBytes: 25_000_000,
	},
	xiaomi: { ...xiaomi, name: "Xiaomi MiMo", url: "https://api.xiaomimimo.com/v1/chat/completions" },
	"xiaomi-token-plan-cn": { ...xiaomi, name: "MiMo CN", url: "https://token-plan-cn.xiaomimimo.com/v1/chat/completions" },
	"xiaomi-token-plan-ams": { ...xiaomi, name: "MiMo AMS", url: "https://token-plan-ams.xiaomimimo.com/v1/chat/completions" },
	"xiaomi-token-plan-sgp": { ...xiaomi, name: "MiMo SGP", url: "https://token-plan-sgp.xiaomimimo.com/v1/chat/completions" },
	"cloudflare-workers-ai": {
		name: "Cloudflare Workers AI", api: "workers", model: "@cf/openai/whisper-large-v3-turbo",
		url: "https://api.cloudflare.com/client/v4/accounts",
	},
	// These APIs use credentials independent of Pi's chat providers.
	qwen: { name: "Qwen", model: "qwen3-asr-flash", maxAudioSeconds: 300, maxAudioBytes: 10_000_000 },
	doubao: { name: "Doubao Speech", maxAudioSeconds: 7200, maxAudioBytes: 99_999_999 },
	xfyun: { name: "iFlytek Dictation V2.0", maxAudioSeconds: 60 },
	tencent: { name: "Tencent Cloud ASR", maxAudioSeconds: 60 },
	baidu: { name: "Baidu Speech", maxAudioSeconds: 60 },
	stepfun: {
		name: "StepFun", api: "multipart", model: "stepaudio-2.5-asr",
		url: "https://api.stepfun.com/v1/audio/transcriptions", maxAudioBytes: 99_999_999,
	},
} satisfies Record<string, Profile>;

export type Provider = keyof typeof catalog;

export function profile(id: Provider): Profile {
	return catalog[id];
}

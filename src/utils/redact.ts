const SENSITIVE_ENV_KEYS = [
  "AI_GATEWAY_API_KEY",
  "VERCEL_OIDC_TOKEN",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "XAI_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "GEMINI_API_KEY",
  "OPENROUTER_API_KEY",
];

const TOKEN_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{12,}\b/g,
  /\bsk-ant-[A-Za-z0-9_-]{12,}\b/g,
  /\bsk-or-v1-[A-Za-z0-9_-]{12,}\b/g,
  /\bvck_[A-Za-z0-9_-]{12,}\b/g,
  /\bxai-[A-Za-z0-9_-]{12,}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  /Bearer\s+[A-Za-z0-9._-]{16,}/gi,
];

export function redactSecrets(
  input: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  let output = input;

  for (const key of SENSITIVE_ENV_KEYS) {
    const val = env[key];
    if (val && val.length >= 8) {
      output = output.split(val).join(`[REDACTED:${key}]`);
    }
  }

  for (const pattern of TOKEN_PATTERNS) {
    output = output.replace(pattern, "[REDACTED]");
  }

  return output;
}

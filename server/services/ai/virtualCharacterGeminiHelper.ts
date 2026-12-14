import { env } from '../../config/env.ts';
import type { IUser } from '../../models/User.ts';
import {
  classifyGeminiError,
  generateWithGemini,
  sanitizeGeminiApiKey,
} from './geminiProvider.ts';

function sleepWithJitter(baseMs: number): Promise<void> {
  const jitter = Math.floor(Math.random() * 250);
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, baseMs + jitter)));
}

export async function generateGeminiForCharacter(params: {
  character: Pick<IUser, 'virtualConfig'>;
  systemInstruction: string;
  userPrompt: string;
  responseSchema?: unknown;
  structured?: boolean;
  temperature?: number;
  maxRounds?: number;
}): Promise<string> {
  const charKey = sanitizeGeminiApiKey(params.character.virtualConfig?.apiKey || '');
  const keysToTry = [
    charKey,
    sanitizeGeminiApiKey(env.gemini.primaryApiKey || ''),
    sanitizeGeminiApiKey(env.gemini.secondaryApiKey || ''),
  ].filter((k, idx, arr) => Boolean(k) && arr.indexOf(k) === idx);

  if (keysToTry.length === 0) {
    throw new Error('No Gemini API key configured for virtual character.');
  }

  const configuredSecondary =
    env.gemini.secondaryModel && env.gemini.secondaryModel !== 'gemini-3.1-flash-lite'
      ? env.gemini.secondaryModel
      : 'gemini-3.5-flash-lite';

  const modelsToTry = [
    env.gemini.primaryModel || 'gemini-4-hydrogen',
    configuredSecondary,
    'gemini-3.5-flash-lite',
  ].filter((m, idx, arr) => Boolean(m) && arr.indexOf(m) === idx);

  const badKeys = new Set<string>();
  const unavailableModels = new Set<string>();
  const allBackoffs = [0, 900, 2200];
  const rounds = Math.max(1, Math.min(allBackoffs.length, params.maxRounds ?? 3));
  let useStructured = Boolean(params.structured && params.responseSchema);
  let lastError: unknown = null;

  for (let round = 0; round < rounds; round++) {
    if (allBackoffs[round] > 0) {
      await sleepWithJitter(allBackoffs[round]);
    }

    let madeAttemptInRound = false;
    for (const apiKey of keysToTry) {
      if (badKeys.has(apiKey)) continue;
      for (const model of modelsToTry) {
        if (unavailableModels.has(model)) continue;
        madeAttemptInRound = true;
        try {
          const res = await generateWithGemini({
            apiKey,
            model,
            systemInstruction: params.systemInstruction,
            userPrompt: params.userPrompt,
            timeoutMs: env.gemini.requestTimeoutMs,
            thinkingLevel: 'LOW',
            ...(typeof params.temperature === 'number'
              ? { temperature: params.temperature }
              : {}),
            ...(useStructured
              ? {
                  responseMimeType: 'application/json',
                  responseSchema: params.responseSchema,
                }
              : {}),
          });
          if (res.text?.trim()) return res.text.trim();
        } catch (err) {
          lastError = err;
          const classified = classifyGeminiError(err);
          if (classified.category === 'invalid_input') {
            if (useStructured) {
              useStructured = false;
              continue;
            }
            throw err;
          }
          if (classified.category === 'auth_or_config') {
            badKeys.add(apiKey);
            break;
          }
          if (classified.category === 'model_unavailable') {
            unavailableModels.add(model);
          }
        }
      }
    }

    if (!madeAttemptInRound) break;
  }

  throw lastError instanceof Error
    ? lastError
    : new Error('Virtual character Gemini generation failed.');
}

/** T-807 - where each provider lists its models. Provider hosts live only in this folder. */
import type { AiProvider } from '../types';

export const LIST_ENDPOINT: Readonly<Record<AiProvider, { url: string; headers: (key: string) => Record<string, string>; field: 'data' | 'models' }>> = {
  anthropic: { url: 'https://api.anthropic.com/v1/models?limit=1000', headers: (k) => ({ 'x-api-key': k, 'anthropic-version': '2023-06-01' }), field: 'data' },
  google: { url: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', headers: (k) => ({ 'x-goog-api-key': k }), field: 'models' },
  openai: { url: 'https://api.openai.com/v1/models', headers: (k) => ({ authorization: `Bearer ${k}` }), field: 'data' },
};

// DeepSeek provider adapter.
//
// DeepSeek exposes an OpenAI-compatible Chat Completions API, so we reuse the
// shared `streamOpenAI` implementation pointed at DeepSeek's base URL. Models:
//   - deepseek-chat     (DeepSeek-V3, supports tool calling)
//   - deepseek-reasoner (DeepSeek-R1)
// Auth is a Bearer API key, same as OpenAI. Get one at https://platform.deepseek.com.

import type { ChatRequest, ProviderAdapter, StreamDelta } from '@/src/core/types';
import { streamOpenAI } from './openai';

const DEFAULT_BASE_URL = 'https://api.deepseek.com';

function stream(req: ChatRequest): AsyncIterable<StreamDelta> {
  return streamOpenAI(req, req.baseURL || DEFAULT_BASE_URL);
}

export const deepseekAdapter: ProviderAdapter = {
  id: 'deepseek',
  label: 'DeepSeek',
  defaultModel: 'deepseek-chat',
  stream,
};

// OpenAI-compatible provider adapter (LM Studio, Ollama, Together, vLLM, ...).
//
// Reuses the OpenAI streaming/translation core verbatim; the only difference is
// that a base URL is expected (falling back to the OpenAI default).

import type { ChatRequest, ProviderAdapter, StreamDelta } from '@/src/core/types';
import { streamOpenAI } from './openai';

const DEFAULT_BASE_URL = 'https://api.openai.com/v1';

function stream(req: ChatRequest): AsyncIterable<StreamDelta> {
  return streamOpenAI(req, req.baseURL || DEFAULT_BASE_URL);
}

export const openaiCompatibleAdapter: ProviderAdapter = {
  id: 'openai-compatible',
  label: 'OpenAI-compatible',
  defaultModel: '',
  stream,
};

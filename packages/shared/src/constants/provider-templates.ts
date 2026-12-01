import type { ProviderConfig } from '../schemas/provider.js';

export const PROVIDER_TEMPLATES = [
  { name: 'OpenAI', type: 'openai_compatible', base_url: 'https://api.openai.com/v1', default_model: 'gpt-4o' },
  { name: 'DeepSeek', type: 'openai_compatible', base_url: 'https://api.deepseek.com/v1', default_model: 'deepseek-chat' },
  { name: 'OpenRouter', type: 'openai_compatible', base_url: 'https://openrouter.ai/api/v1', default_model: 'deepseek/deepseek-chat' },
  { name: 'SiliconFlow', type: 'openai_compatible', base_url: 'https://api.siliconflow.cn/v1', default_model: 'deepseek-ai/DeepSeek-V3' },
  { name: 'Anthropic Claude', type: 'anthropic', base_url: 'https://api.anthropic.com', default_model: 'claude-sonnet-4-5' },
  { name: 'Google Gemini', type: 'gemini', base_url: 'https://generativelanguage.googleapis.com', default_model: 'gemini-2.5-flash' },
  { name: 'Ollama', type: 'openai_compatible', base_url: 'http://localhost:11434/v1', default_model: 'llama3.2' },
] as const satisfies readonly Pick<ProviderConfig, 'name' | 'type' | 'base_url' | 'default_model'>[];

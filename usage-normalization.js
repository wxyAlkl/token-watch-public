// Provider input counters have different meanings. Keep protocol semantics here,
// before storing the four disjoint accounting buckets.
function normalizeUsage(payload, protocol = 'auto') {
  const usage = payload?.usage || payload?.response?.usage || payload?.message?.usage || payload || {};
  const number = (...values) => {
    const value = values.find(value => value !== undefined && value !== null && value !== '');
    return Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0;
  };
  const prompt = usage.prompt_tokens_details || usage.promptTokensDetails || {};
  const input = usage.input_tokens_details || usage.inputTokensDetails || {};
  const cacheReadTokens = number(usage.cached_input_tokens, usage.cache_read_input_tokens, usage.cache_read_tokens,
    usage.cached_tokens, prompt.cached_tokens, prompt.cachedTokens, input.cached_tokens, input.cachedTokens);
  const cacheWriteTokens = number(usage.cache_write_input_tokens, usage.cache_creation_input_tokens,
    usage.cache_creation_tokens, usage.cache_write_tokens, prompt.cache_creation_tokens, prompt.cacheCreationTokens);
  const anthropic = protocol === 'claude' || (protocol === 'auto'
    && (usage.cache_read_input_tokens !== undefined || usage.cache_creation_input_tokens !== undefined));
  const includesCache = protocol === 'codex' || (!anthropic && (
    prompt.cached_tokens !== undefined || prompt.cachedTokens !== undefined
    || input.cached_tokens !== undefined || input.cachedTokens !== undefined));
  let inputTokens = Math.max(0, number(usage.prompt_tokens, usage.input_tokens, usage.inputTokens) - (includesCache ? cacheReadTokens : 0));
  const outputTokens = number(usage.completion_tokens, usage.output_tokens, usage.outputTokens);
  const components = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
  const rawTotal = number(usage.total_tokens, usage.totalTokens);
  const breakdownEstimated = components === 0 && rawTotal > 0;
  // Preserve a total-only response using the same explicit legacy estimate as
  // imported old logs. Never persist a nonzero total alongside four zero buckets.
  if (breakdownEstimated) inputTokens = rawTotal;
  return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens,
    totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens, breakdownEstimated };
}

module.exports = { normalizeUsage };

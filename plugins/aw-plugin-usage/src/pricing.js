// 价表:按序首个命中生效;provider 省略 = 任意;model 精确或 "*"。
export function matchPrice(pricing, provider, model) {
  if (!Array.isArray(pricing) || provider === undefined || model === undefined) return undefined;
  for (const price of pricing) {
    if (price === null || typeof price !== "object") continue;
    if (price.provider !== undefined && price.provider !== provider) continue;
    if (price.model !== "*" && price.model !== model) continue;
    return price;
  }
  return undefined;
}

export function priceOf(pricing, entry) {
  return matchPrice(pricing, entry.provider, entry.model);
}

const TOKENS_PER_PRICE_UNIT = 1_000_000;

// 单价单位 USD / 1M tokens;reasoningTokens 是 output 子集,不另计。
export function costOf(price, entry) {
  return (
    entry.inputTokens * price.input +
    entry.outputTokens * price.output +
    entry.cacheReadTokens * price.cacheRead +
    entry.cacheWriteTokens * price.cacheWrite
  ) / TOKENS_PER_PRICE_UNIT;
}

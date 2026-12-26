// 首个命中的规则生效:tool 为 "*" 匹配全部工具,其余按工具名精确匹配;无命中用 defaultDecision。
export function decide(policy, toolName) {
  const rules = policy.rules ?? [];
  for (let index = 0; index < rules.length; index += 1) {
    const rule = rules[index];
    if (rule.tool === "*" || rule.tool === toolName) {
      return { verdict: rule.decision, rule: rule.tool, ruleIndex: index, reason: rule.reason };
    }
  }
  return { verdict: policy.defaultDecision, rule: undefined, ruleIndex: null, reason: undefined };
}

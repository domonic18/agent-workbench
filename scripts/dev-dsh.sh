#!/bin/sh
# 本地装载回路:用独立 DSH_HOME 建 aw-smoke profile,把插件以 link: 挂进去,
# 再跑两次不启动宿主的冒烟(--dump-config 看行、--dump-config-schema 导模块)。
# 不碰本机 ~/.dsh,也不碰 desktop profile(它由桌面端独占管理)。
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
PROFILE=aw-smoke
PLUGIN=aw-plugin-hello
DSH_HOME=${DSH_SMOKE_HOME:-$ROOT/.dsh-smoke}
export DSH_HOME
export DSH_TELEMETRY_DISABLED=1

if ! command -v dsh >/dev/null 2>&1; then
  echo "未找到 dsh:先装宿主 npm install -g @deepseek-ai/dsh@0.3.0-rc.4" >&2
  exit 1
fi

# profile 自带 pnpm-workspace.yaml(packages: [.]),在它里面 add 必须显式 -w,
# 否则 pnpm 以 ERR_PNPM_ADDING_TO_ROOT 拒跑。
dsh plugin --profile "$PROFILE" add -w "link:$ROOT/plugins/$PLUGIN"

if ! dsh --profile "$PROFILE" --dump-config | grep -qF "$PLUGIN"; then
  echo "装载冒烟失败:--dump-config 里没有 $PLUGIN" >&2
  exit 1
fi

# --dump-config-schema 会真的 import 插件模块(能验出 peer 解析与模块本身是否可用),
# 但它自身在有 transform 回调时恒以 1 退出,所以只看它给出的条目状态:
# status=error 表示模块导入失败,absent/schema/partial 都算通过。
dsh --profile "$PROFILE" --dump-config-schema | PLUGIN="$PLUGIN" node -e '
  let raw = "";
  process.stdin.on("data", (chunk) => { raw += chunk; });
  process.stdin.on("end", () => {
    const entries = JSON.parse(raw)["x-cordis"].entries;
    const entry = entries.find((candidate) => candidate.name === process.env.PLUGIN);
    if (entry === undefined) {
      console.error(`装载冒烟失败:--dump-config-schema 里没有 ${process.env.PLUGIN}`);
      process.exit(1);
    }
    if (entry.status === "error") {
      console.error(`装载冒烟失败:${process.env.PLUGIN} 模块导入失败`);
      process.exit(1);
    }
  });
'

echo "ok    $PLUGIN 已装载进 profile $PROFILE($DSH_HOME)"

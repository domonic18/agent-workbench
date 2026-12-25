# aw-plugin-hello

骨架插件：注册一个 `aw_hello` 工具，用来验证 DSH 装载链路是否打通。它没有业务能力，能力插件从它复制起步。

兼容 DSH 插件 API（`apiVersion: v1alpha1`，钉 `dsh 0.3.0-rc.4`）。

## 装载

```sh
sh scripts/dev-dsh.sh
```

脚本用独立的 `DSH_HOME` 建 `aw-smoke` profile，把本目录以 `link:` 挂进去，再跑 `--dump-config` 与 `--dump-config-schema` 冒烟，不碰你本机的 `~/.dsh`。

## 目录

| 路径 | 作用 |
| --- | --- |
| `package.json` | 宿主实际读取的清单：`dsh.bundle.patch` 声明 bundle 层、`exports` 暴露入口与 locale、`engines.dsh` 钉宿主版本 |
| `dsh-plugin.json` | 社区清单（`manifestVersion: 0.15`），launcher 不读，与 `package.json` 双写 |
| `cordis.patch.yml` | bundle 层补丁：插入自己的 Loader 行，行名 = 包名 |
| `index.js` / `src/index.js` | 插件模块：导出 `name` / `inject` / `apply` |
| `src/dsh-compat.js` | 唯一直接调用 DSH API 的文件；宿主 API 变化只改这里 |
| `locale/{en,zh}.json` | 展示名与描述 |

## 约束

- 包名以 `aw-plugin-` 开头，不含上游商标词，图标不用其 logo。
- 直接调用 DSH API 的代码只允许出现在 `src/dsh-compat.*`，业务代码不散落调用。
- 宿主版本升级单独提 PR，升级后必须重跑装载冒烟。

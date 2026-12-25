# 自建中继（账号 + 设备注册 + 加密中继）

最小自部署服务，直接用上游 [`liguobao/ds-harness-remote`](https://github.com/liguobao/ds-harness-remote)（MIT）的 `apps/server` 公开镜像，不 vendor 源码。本目录只做部署脚手架：账号登录、设备注册/撤销与 E2E 中继转发；能力全部留在 DSH 客户端插件里。

## 快速开始

```sh
cp relay/.env.example relay/.env   # 改掉账号、密码(≥12 位)与 DSH_SERVER_PUBLIC_URL
make relay-up                      # docker compose -f relay/compose.yaml up -d
curl http://127.0.0.1:8080/healthz # {"status":"ok"}
make relay-logs                    # 跟随日志
make relay-down                    # 停止,保留数据卷
```

重置数据（清空账号与已注册设备）：

```sh
docker compose -f relay/compose.yaml down -v
```

## 变量

| 变量 | 说明 |
|---|---|
| `DSH_SERVER_ACCOUNT` | 必填，唯一账号（邮箱形式） |
| `DSH_SERVER_PASSWORD` | 必填，至少 12 位 |
| `DSH_SERVER_PUBLIC_URL` | 必填，与浏览器实际访问的 origin（scheme、主机、端口）完全一致，不一致会被拒 |
| `RELAY_BIND_HOST` / `RELAY_PORT` | 宿主机绑定的地址与端口，默认 `127.0.0.1:8080`；只影响 compose `ports` |
| `DSH_SERVER_TRUSTED_PROXY_IPS` | 生产走 HTTPS 反代时填反代在容器网络里看到的源 IP（只接受裸 IP，不支持 CIDR） |
| `DSH_SERVER_LOG_LEVEL` | `debug` / `info` / `warn` / `error` / `silent` |
| `DSH_SERVER_DEVICE_PAIRING_ENABLED` / `DSH_SERVER_P2P_ENABLED` | 设备扫码配对（默认开）与独立 P2P 路由（默认关） |
| `DSH_SERVER_STUN_URLS` / `DSH_SERVER_TURN_*` | 可选 WebRTC；留空即纯中继转发 |

`relay/compose.yaml` 只按白名单把上述变量传进容器。**不要把 `DSH_SERVER_HOST` 写进容器**：镜像默认监听 `0.0.0.0:8080`，写成 `127.0.0.1` 会让容器端口映射不可达；宿主侧绑定用 `RELAY_BIND_HOST`。

## 接入 DSH 客户端

1. 在要接入的 DSH profile 里装插件（与镜像同为 `0.6.12`）：

   ```sh
   dsh plugin --profile <profile> add -w ds-harness-remote@0.6.12
   ```

2. 用 overlay 把插件指向本中继：复制 [dsh-remote.patch.yml](./dsh-remote.patch.yml)，把 `role` 改成 `host`（被连接的主机）或 `client`（去连主机的第二台设备），`serverUrl` 改成 `DSH_SERVER_PUBLIC_URL` 的同值（本机回环可用 `http://127.0.0.1:<RELAY_PORT>`；其它地址只接受 HTTPS，明文 HTTP 需另在插件 config 配 `httpServerAllowlist`）。
3. 启动时带上 overlay，例如：

   ```sh
   dsh web --patch /path/to/dsh-remote.patch.yml --port 18472 --no-open
   ```

   overlay 按 `id` 覆盖插件行的整段 `config`，改其它字段时要重述 `enabled` / `role` / `serverUrl`。
4. 打开 DSH 界面点 **Remote** →「账号密码」tab，用 `DSH_SERVER_ACCOUNT` / `DSH_SERVER_PASSWORD` 登录。自建 Server 无 OAuth，登录表单自动显示账号密码。
5. host 机器登录后即出站连上中继上线；第二台设备同账号登录后会在主机列表看到它并连接（全部经中继转发的端到端加密连接）。

`desktop` profile 由 DSH 桌面端独占管理；本地或服务器上用 `web` profile 验证即可，走的是同一插件与同一协议。

## 设备管理

- 在浏览器打开 `<DSH_SERVER_PUBLIC_URL>/app/hosts`（或 Remote 面板里的「管理设备」）查看在线状态、重命名、撤销设备。
- 撤销后该设备的 access/refresh token 立即失效，且同一 `deviceId` 不能再用原密钥或新密钥重新登记。
- 账号 token 无 refresh 接口，过期需重新登录；设备 token 常驻并在后台 refresh。

## 生产部署

- 默认只绑 `127.0.0.1`。对外须在前面放 HTTPS 反向代理（TLS 终止）：必须转发 WebSocket Upgrade、空闲超时 > 75s；反代要覆写 `X-Forwarded-For` 并把其源 IP 填进 `DSH_SERVER_TRUSTED_PROXY_IPS`；后端不要直接暴露公网。
- `DSH_SERVER_PUBLIC_URL` 与浏览器实际 origin 一致（含 scheme 与端口）；浏览器 origin 校验发生在静态资源之前，不一致会 403 白屏。
- 数据是单进程状态文件，落在命名卷 `relay-data` 的 `/data/state.json`（compose 项目名 `aw-relay`，卷名 `aw-relay_relay-data`）。

### 备份与升级

```sh
make relay-down
docker run --rm -v aw-relay_relay-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/relay-data-$(date +%F).tgz -C /data .
make relay-up
```

升级镜像时同步改 `relay/compose.yaml` 的镜像 tag 与客户端插件版本（当前统一钉 `0.6.12`），停服 → 备份数据卷 → `make relay-up` → `make relay-smoke`；不兼容时回滚 tag 并恢复卷。

## 冒烟与限制

- `make relay-smoke`：临时 compose 项目名、随机空闲端口、随机口令与独立数据卷，跑「登录 → 注册 host/client → 同账号可见 → presence → 撤销后 token 失效」，结束后自动清理；不碰 `relay/.env` 与本机已跑项目。CI 有独立 job `relay-smoke`。
- 最小 Server 限制：单账号、无 OAuth、无完整 Web 会话 UI；账号密码写在 `relay/.env`，该文件不入库。

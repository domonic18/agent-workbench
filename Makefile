.DEFAULT_GOAL := help
# 本分支是 DSH 插件框架:没有服务端、没有镜像、没有迁移。生产栈仍在 main 上跑,
# 这里只保留一个备份入口(生产部署目录自带 docker/ 与 .env)。
DEPLOY_PATH ?=
COMPOSE_PROD = docker compose -p agent-workbench --env-file $(DEPLOY_PATH)/.env -f $(DEPLOY_PATH)/docker/docker-compose.prod.yml

.PHONY: help install typecheck lint test manifest smoke check backup relay-up relay-down relay-logs relay-smoke

help: ## 列出所有可用目标
	@grep -E '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-12s\033[0m %s\n", $$1, $$2}'

install: ## 安装依赖(pnpm install)
	pnpm install

typecheck: ## 类型检查(scripts 与配置)
	pnpm run typecheck

lint: ## ESLint
	pnpm run lint

test: ## 单元测试(Vitest;不连数据库)
	pnpm run test

manifest: ## 插件双清单守卫
	pnpm run manifest

smoke: ## DSH 装载冒烟(隔离 DSH_HOME,不动 ~/.dsh)
	pnpm run smoke

check: typecheck lint test manifest smoke ## 质量闸门:类型 + lint + 测试 + 清单守卫 + 装载冒烟(不需 Docker/PG)

relay-up: ## 启动自建中继(relay/.env 须先准备好)
	docker compose -f relay/compose.yaml up -d

relay-down: ## 停止自建中继(保留数据卷)
	docker compose -f relay/compose.yaml down --remove-orphans

relay-logs: ## 跟随自建中继日志
	docker compose -f relay/compose.yaml logs -f --tail=100 server

relay-smoke: ## 自建中继隔离冒烟(临时项目/端口/口令/卷;需要 Docker)
	sh scripts/relay-smoke.sh

backup: ## 备份生产 PostgreSQL(须给 DEPLOY_PATH;生产栈在 main)
	@if [ -z "$(DEPLOY_PATH)" ]; then echo "ERROR: 需要 DEPLOY_PATH=<部署目录>" >&2; exit 1; fi
	BACKUP_DIR="$(DEPLOY_PATH)/workspace/backups" COMPOSE="$(COMPOSE_PROD)" ./scripts/backup.sh

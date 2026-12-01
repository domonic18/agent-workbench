/**
 * 镜像附件的落盘与取回。
 *
 * aw-node 推来的资源字节（base64）写到 workspace 下的附件目录，
 * 控制台经 `GET /api/sessions/:key/attachments/:id` 代理给前端。
 * 目录名用流键的哈希——流键里有冒号，不能直接当目录名；
 * 附件 id 当文件名用，只允许安全字符，防路径穿越。
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface AttachmentFile {
  bytes: Buffer;
  /** 落盘时记录的 MIME（meta 旁车）；缺省时调用方回退 octet-stream */
  mime?: string;
  name?: string;
}

export interface AttachmentStore {
  /** 落盘；返回文件大小。字节缺失（超大附件只带元数据）返回 undefined */
  save(input: {
    streamKey: string;
    messageId: string;
    bytes?: string | undefined;
    mime?: string | undefined;
    name?: string | undefined;
  }): number | undefined;
  /** 读回字节与元信息；不存在返回 undefined */
  read(streamKey: string, messageId: string): AttachmentFile | undefined;
}

/** 附件 id 直接当文件名：路径分隔符与点段一律拒收 */
function safeId(messageId: string): boolean {
  return /^[A-Za-z0-9_-]{1,128}$/.test(messageId);
}

export function createAttachmentStore(dir: string): AttachmentStore {
  function scopeDir(streamKey: string): string {
    const scope = createHash("sha1").update(streamKey).digest("hex").slice(0, 16);
    return join(dir, scope);
  }

  function writeMeta(target: string, meta: { mime?: string; name?: string }): void {
    if (meta.mime === undefined && meta.name === undefined) {
      return;
    }
    writeFileSync(
      `${target}.json`,
      JSON.stringify({
        ...(meta.mime === undefined ? {} : { mime: meta.mime }),
        ...(meta.name === undefined ? {} : { name: meta.name }),
      }),
      { mode: 0o600 },
    );
  }

  return {
    save(input) {
      if (!safeId(input.messageId)) {
        return undefined;
      }
      if (input.bytes === undefined || input.bytes === "") {
        return undefined;
      }
      const target = join(scopeDir(input.streamKey), input.messageId);
      if (existsSync(target)) {
        return readFileSync(target).byteLength;
      }
      mkdirSync(scopeDir(input.streamKey), { recursive: true, mode: 0o700 });
      writeFileSync(target, Buffer.from(input.bytes, "base64"), { mode: 0o600 });
      writeMeta(target, {
        ...(input.mime === undefined ? {} : { mime: input.mime }),
        ...(input.name === undefined ? {} : { name: input.name }),
      });
      return readFileSync(target).byteLength;
    },
    read(streamKey, messageId) {
      if (!safeId(messageId)) {
        return undefined;
      }
      const target = join(scopeDir(streamKey), messageId);
      if (!existsSync(target)) {
        return undefined;
      }
      const bytes = readFileSync(target);
      if (!existsSync(`${target}.json`)) {
        return { bytes };
      }
      const meta = JSON.parse(readFileSync(`${target}.json`, "utf8")) as { mime?: string; name?: string };
      return {
        bytes,
        ...(meta.mime === undefined ? {} : { mime: meta.mime }),
        ...(meta.name === undefined ? {} : { name: meta.name }),
      };
    },
  };
}

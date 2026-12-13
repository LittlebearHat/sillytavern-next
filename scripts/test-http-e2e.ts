/**
 * 端到端 HTTP API + SSR 页面验收脚本（使用真实类脑/酒馆测试资产走完完整 Next.js 路由）
 *
 * 用法：先启动服务（如 PORT=3123 npm run start），再运行：
 *   npx tsx scripts/test-http-e2e.ts http://127.0.0.1:3123
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const BASE = process.argv[2] || "http://127.0.0.1:3123";
const FIXTURE_DIR = path.join(process.cwd(), "scripts", "fixtures", "odysseia");

class CookieJar {
  private cookies = new Map<string, string>();
  update(res: Response) {
    const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const line of raw) {
      const pair = line.split(";")[0];
      const idx = pair.indexOf("=");
      if (idx > 0) {
        this.cookies.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim());
      }
    }
  }
  header() {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }
}

async function main() {
  const jar = new CookieJar();
  const authedFetch = async (urlPath: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    const cookie = jar.header();
    if (cookie) headers.set("cookie", cookie);
    const res = await fetch(`${BASE}${urlPath}`, { ...init, headers, redirect: "manual" });
    jar.update(res);
    return res;
  };

  console.log(`\n=== HTTP E2E 生态联调验证 (${BASE}) ===\n`);

  // 1. NextAuth Credentials 登录（admin/admin）
  const csrfRes = await authedFetch("/api/auth/csrf");
  assert.equal(csrfRes.status, 200, "GET /api/auth/csrf failed");
  const { csrfToken } = (await csrfRes.json()) as { csrfToken: string };
  assert.ok(csrfToken);

  const formBody = new URLSearchParams({
    csrfToken,
    handle: "admin",
    password: "admin",
    callbackUrl: `${BASE}/`,
  });
  const loginRes = await authedFetch("/api/auth/callback/credentials", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: formBody.toString(),
  });
  assert.ok(loginRes.status === 302 || loginRes.status === 200, `Login status ${loginRes.status}`);

  const sessionRes = await authedFetch("/api/auth/session");
  const session = (await sessionRes.json()) as { user?: { id?: string } };
  assert.ok(session?.user?.id, "登录态获取失败（请确认存在默认 admin/admin 账号）");
  console.log("  ✅ 1. NextAuth 会话认证成功");

  // 2. 验证所有新旧核心页面返回 200 SSR HTML
  for (const pagePath of ["/", "/presets", "/regex", "/extensions", "/characters", "/world-info"]) {
    const r = await authedFetch(pagePath);
    assert.equal(r.status, 200, `Page ${pagePath} expected 200, got ${r.status}`);
  }
  console.log("  ✅ 2. 核心与新增页面 (/, /presets, /regex, /extensions, /characters, /world-info) 全部 HTTP 200");

  // 清理之前意外残留的同名测试记录（如果有），并保证 finally 必清理
  const createdIds: {
    extId?: string;
    chatId?: string;
    charId?: string;
    wiId?: string;
    presetId?: string;
    qrId?: string;
  } = {};

  try {
  // 3. 上传类脑 V3 .charx 角色卡（自动挂载世界书 + 自动导入角色正则）
  const charxBuf = fs.readFileSync(path.join(FIXTURE_DIR, "aria-odysseia-v3.charx"));
  const charForm = new FormData();
  charForm.append("file", new Blob([charxBuf]), "aria-odysseia-v3.charx");
  const charImportRes = await authedFetch("/api/characters/import", { method: "POST", body: charForm });
  assert.equal(charImportRes.status, 201, `Character .charx import failed: ${charImportRes.status}`);
  const importedChar = (await charImportRes.json()) as {
    id: string;
    name: string;
    worldInfoBookId: string | null;
    importedWorldInfoId: string | null;
    importedRegexCount: number;
  };
  createdIds.charId = importedChar.id;
  createdIds.wiId = importedChar.importedWorldInfoId ?? undefined;
  assert.equal(importedChar.name, "艾莉亚·星穹");
  assert.ok(importedChar.importedWorldInfoId, "应自动导入并绑定角色内嵌世界书");
  assert.equal(importedChar.importedRegexCount, 3, "应自动导入 3 条角色正则脚本");
  console.log("  ✅ 3. POST /api/characters/import (.charx) 自动挂载世界书 & 导入 3 条正则脚本");

  // 4. 导入类脑 Chat Completion 预设 JSON
  const presetJson = JSON.parse(
    fs.readFileSync(path.join(FIXTURE_DIR, "odysseia-chat-preset.json"), "utf-8"),
  );
  const presetImportRes = await authedFetch("/api/presets/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ data: presetJson, fileName: "odysseia-chat-preset" }),
  });
  assert.equal(presetImportRes.status, 200, `Preset import failed: ${presetImportRes.status}`);
  const presetImported = (await presetImportRes.json()) as { id: string; imported: Array<{ apiType: string }> };
  createdIds.presetId = presetImported.id;
  assert.equal(presetImported.imported[0]?.apiType, "openai");
  console.log("  ✅ 4. POST /api/presets/import 成功识别并导入类脑 Chat Completion 预设 JSON");

  // 5. 导入 SillyTavern Quick Replies v2 JSON
  const qrJson = JSON.parse(
    fs.readFileSync(path.join(FIXTURE_DIR, "odysseia-quick-replies.json"), "utf-8"),
  );
  const qrImportRes = await authedFetch("/api/quick-replies/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ data: qrJson }),
  });
  assert.equal(qrImportRes.status, 201);
  const importedQr = (await qrImportRes.json()) as { id: string; entries: unknown[] };
  createdIds.qrId = importedQr.id;
  assert.equal(importedQr.entries.length, 2);
  console.log("  ✅ 5. POST /api/quick-replies/import 成功导入 ST Quick Replies v2");

  // 6. 导入 + 导出 SillyTavern .jsonl 聊天记录 & 验证 /api/chat inspectOnly 完整组装
  const sampleJsonl = [
    JSON.stringify({
      user_name: "旅人",
      character_name: "艾莉亚·星穹",
      create_date: new Date().toISOString(),
      chat_metadata: { note_prompt: "保持悬疑氛围", note_depth: 2, variables: { stat_data: { affection: 88 } } },
    }),
    JSON.stringify({
      name: "艾莉亚·星穹",
      is_user: false,
      is_system: false,
      mes: "<think>内部思考</think>老回复<status>旧状态</status>",
      swipes: ["<think>内部思考</think>老回复<status>旧状态</status>", "备选开场白"],
      swipe_id: 0,
    }),
    JSON.stringify({ name: "System", is_user: false, is_system: true, mes: "此条隐藏不应进Prompt" }),
    JSON.stringify({ name: "旅人", is_user: true, is_system: false, mes: "拔剑吧！青霜剑！" }),
  ].join("\n");

  const chatImportRes = await authedFetch("/api/chats/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonl: sampleJsonl, characterId: importedChar.id, title: "E2E测试对话" }),
  });
  assert.equal(chatImportRes.status, 201);
  const { chat: importedChat } = (await chatImportRes.json()) as { chat: { id: string; messages: Array<{ id: string; role: string; name: string; content: string; isUser: boolean; isSystem?: boolean }> } };
  createdIds.chatId = importedChat.id;
  assert.equal(importedChat.messages.length, 3);

  const exportRes = await authedFetch(`/api/chats/${importedChat.id}/export?format=jsonl`);
  assert.equal(exportRes.status, 200);
  const exportedText = await exportRes.text();
  assert.equal(exportedText.trim().split("\n").length, 4); // 1 header + 3 messages
  console.log("  ✅ 6. POST /api/chats/import & GET /api/chats/[id]/export (.jsonl) 双向无损闭环");

  // 7. POST /api/chat inspectOnly=true 端到端 Prompt 组装验证
  const inspectRes = await authedFetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chatId: importedChat.id,
      characterId: importedChar.id,
      presetId: presetImported.id,
      provider: "openai",
      model: "gpt-4o",
      messages: importedChat.messages,
      worldInfo: {
        characterBookId: importedChar.worldInfoBookId,
        settings: { world_info_recursive: true, world_info_max_recursion_steps: 3, world_info_depth: 4 },
      },
      inspectOnly: true,
    }),
  });
  assert.equal(inspectRes.status, 200, `Inspect failed: ${inspectRes.status}`);
  const inspected = (await inspectRes.json()) as {
    messages: Array<{ role: string; content: string }>;
    activatedWorldInfo: Array<{ comment: string }>;
    sampling: { temperature: number };
  };
  const joined = inspected.messages.map((m) => m.content).join("\n");
  assert.ok(!joined.includes("此条隐藏不应进Prompt"), "隐藏消息不得出现在最终 Prompt");
  assert.ok(joined.includes("当前好感度=88"), "角色 depth_prompt + MVU 嵌套变量未生效");
  assert.ok(joined.includes("保持悬疑氛围"), "Author's Note 未注入");
  assert.ok(joined.includes("战斗判定规则"), "世界书 Outlet 未注入到预设槽位");
  assert.ok(inspected.activatedWorldInfo.length >= 4, "应命中常量/青霜剑/递归星陨诀/Outlet/角色描述词条");
  assert.equal(inspected.sampling.temperature, 0.92, "采样温度应来自导入的类脑预设");
  console.log(
    `  ✅ 7. POST /api/chat (inspectOnly) 全链路组装通过（命中 ${inspected.activatedWorldInfo.length} 条世界书, temp=${inspected.sampling.temperature}）`,
  );

  // 8. 上传安装第三方 ST 兼容插件 .zip + 访问重写后的 ES Module + 验证 /api/st-shim/script.js + 卸载
  const pluginBuf = fs.readFileSync(path.join(FIXTURE_DIR, "odysseia-demo-plugin.zip"));
  const extForm = new FormData();
  extForm.append("file", new Blob([pluginBuf]), "odysseia-demo-plugin.zip");
  const extInstallRes = await authedFetch("/api/extensions/install", { method: "POST", body: extForm });
  assert.equal(extInstallRes.status, 201, `Extension install failed: ${extInstallRes.status}`);
  const installedExt = (await extInstallRes.json()) as { id: string; installPath: string; displayName: string };
  createdIds.extId = installedExt.id;

  const jsFileRes = await authedFetch(`/api/extensions/files/${installedExt.installPath}/index.js`);
  assert.equal(jsFileRes.status, 200);
  const servedJs = await jsFileRes.text();
  assert.ok(servedJs.includes('from "/api/st-shim/script.js"'));
  assert.ok(servedJs.includes('from "/api/st-shim/slash-commands.js"'));

  const shimRes = await authedFetch("/api/st-shim/script.js");
  assert.equal(shimRes.status, 200);
  const shimCode = await shimRes.text();
  assert.ok(shimCode.includes("export const eventSource"));
  console.log("  ✅ 8. POST /api/extensions/install (.zip) + ES Module 托管重写 + /api/st-shim/script.js 全部通过");

  console.log("\n🚀 全部 8 项端到端 HTTP + SSR 验收测试通过（测试数据已自动清理）！\n");
  } finally {
    if (createdIds.extId) await authedFetch(`/api/extensions/${createdIds.extId}`, { method: "DELETE" }).catch(() => {});
    if (createdIds.chatId) await authedFetch(`/api/chats/${createdIds.chatId}`, { method: "DELETE" }).catch(() => {});
    if (createdIds.charId) await authedFetch(`/api/characters/${createdIds.charId}`, { method: "DELETE" }).catch(() => {});
    if (createdIds.wiId) await authedFetch(`/api/worldinfo/${createdIds.wiId}`, { method: "DELETE" }).catch(() => {});
    if (createdIds.presetId) await authedFetch(`/api/presets/${createdIds.presetId}`, { method: "DELETE" }).catch(() => {});
    if (createdIds.qrId) await authedFetch(`/api/quick-replies/${createdIds.qrId}`, { method: "DELETE" }).catch(() => {});
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

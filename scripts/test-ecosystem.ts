/**
 * SillyTavern & 类脑 (Odysseia) 全生态兼容性自动化测试套件
 *
 * 运行方式：npx tsx scripts/test-ecosystem.ts
 * 同时会在 scripts/fixtures/odysseia/ 生成一份完整的类脑/酒馆真实格式测试资产包，
 * 可直接在页面中手动上传体验（PNG 角色卡 / .charx / 破限预设 JSON / 正则包 / Quick Replies / .jsonl / 第三方插件 .zip）。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

import { replaceMacros, registerCustomMacro, unregisterCustomMacro } from "../src/lib/macros/engine";
import {
  applyRegexScripts,
  extractCharacterRegexScripts,
  REGEX_PLACEMENT,
} from "../src/lib/regex/engine";
import {
  isChatCompletionPreset,
  normalizeChatCompletionPreset,
} from "../src/lib/chat-completion/preset";
import { assembleChatCompletionPrompt } from "../src/lib/chat-completion/prompt-assembler";
import { getWorldInfoPrompt, createBuffer } from "../src/lib/worldinfo/engine";
import {
  writeCardToPng,
  extractCardFromPng,
  cardToInternal,
  parseCharacterCard,
} from "../src/lib/parsers/character-card-parser";
import { createZipBuffer, parseZipBuffer } from "../src/lib/parsers/zip-utils";
import {
  executeSlashScript,
  SlashCommandParser,
  ensureBuiltinSlashCommands,
  type SlashCommandContext,
} from "../src/lib/slash-commands/engine";
import { splitFrontendHtmlSegments } from "../src/components/chat/markdown/FrontendHtmlBlock";
import { rewriteSillyTavernImports } from "../src/app/api/extensions/files/[slug]/[...path]/route";
import { extensionService } from "../src/lib/services/extension-service";
import { worldInfoService } from "../src/lib/services/worldinfo-service";
import { regexService } from "../src/lib/services/regex-service";
import { quickReplyService, normalizeQuickReplySetJson } from "../src/lib/services/quick-reply-service";
import { characterService } from "../src/lib/services/character-service";
import { chatService } from "../src/lib/services/chat-service";
import { presetService } from "../src/lib/services/preset-service";
import { db } from "../src/lib/db";
import { users } from "../src/lib/db/schema";
import { eq } from "drizzle-orm";

const FIXTURE_DIR = path.join(process.cwd(), "scripts", "fixtures", "odysseia");
fs.mkdirSync(FIXTURE_DIR, { recursive: true });

/** 生成一个合法的最小 1x1 PNG Buffer（用于构造真实 PNG 角色卡） */
function createMinimalPng(): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const makeChunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, "ascii");
    const crcInput = Buffer.concat([typeBuf, data]);
    // CRC32
    let c = 0xffffffff;
    for (let i = 0; i < crcInput.length; i++) {
      c ^= crcInput[i];
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE((c ^ 0xffffffff) >>> 0, 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const rawScanline = Buffer.from([0, 88, 120, 240]);
  const idat = zlib.deflateSync(rawScanline);
  return Buffer.concat([sig, makeChunk("IHDR", ihdr), makeChunk("IDAT", idat), makeChunk("IEND", Buffer.alloc(0))]);
}

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  ✅ ${name}`);
  } catch (err) {
    console.error(`  ❌ ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

async function main() {
  console.log("\n=== SillyTavern Next · 类脑 (Odysseia) & 酒馆全生态兼容性测试 ===\n");

  // =========================================================================
  // 0. 构造全套真实类脑/酒馆测试资产并落盘到 scripts/fixtures/odysseia/
  // =========================================================================
  const odysseiaRegexScripts = [
    {
      id: "ody-strip-think-prompt",
      scriptName: "【类脑】移除旧思维链（Prompt-Only）",
      findRegex: "/<think>[\\s\\S]*?<\\/think>/gi",
      replaceString: "",
      trimStrings: [],
      placement: [REGEX_PLACEMENT.AI_OUTPUT],
      disabled: false,
      markdownOnly: false,
      promptOnly: true,
      runOnEdit: false,
      substituteRegex: 0,
      minDepth: 1,
      maxDepth: null,
    },
    {
      id: "ody-strip-old-status-prompt",
      scriptName: "【类脑】隐藏旧楼层状态栏省Token（Prompt-Only, minDepth=2）",
      findRegex: "/<status>[\\s\\S]*?<\\/status>/gi",
      replaceString: "",
      trimStrings: [],
      placement: [REGEX_PLACEMENT.AI_OUTPUT],
      disabled: false,
      markdownOnly: false,
      promptOnly: true,
      runOnEdit: false,
      substituteRegex: 0,
      minDepth: 2,
      maxDepth: null,
    },
    {
      id: "ody-render-status-card",
      scriptName: "【类脑】状态栏渲染为前端互动面板（Markdown-Only）",
      findRegex: "/<status>([\\s\\S]*?)<\\/status>/gi",
      replaceString: `<!DOCTYPE html><html><head><style>.card{border:1px solid var(--SmartThemeBorderColor);border-radius:10px;padding:12px;background:rgba(30,30,45,.75)}h4{margin:0 0 8px;color:var(--SmartThemeEmColor)}</style></head><body><div class="card"><h4>⚔️ 角色状态面板 ({{char}} · {{user}})</h4><pre>$1</pre><button onclick="TavernHelper.triggerSlash('/roll 1d20 | /echo 检定:{{pipe}}')">🎲 发起检定</button></div><script>window.addEventListener('load',()=>{if(window.TavernHelper){console.log('MVU Ready');}});</script></body></html>`,
      trimStrings: ["<status>", "</status>"],
      placement: [REGEX_PLACEMENT.AI_OUTPUT],
      disabled: false,
      markdownOnly: true,
      promptOnly: false,
      runOnEdit: false,
      substituteRegex: 0,
      minDepth: null,
      maxDepth: null,
    },
  ];

  const odysseiaCardV3 = {
    spec: "chara_card_v3",
    spec_version: "3.0",
    data: {
      name: "艾莉亚·星穹",
      description: "{{char}} 是星穹书院的剑术导师，手持青霜剑，外冷内热，常在古塔观星。",
      personality: "冷静、克制、重诺言、对 {{user}} 暗藏关心",
      scenario: "暮色降临，星穹古塔的钟声敲响，{{user}} 推开藏书阁木门。",
      first_mes:
        "星光洒在石阶上，艾莉亚收剑入鞘，抬眸看向 {{user}}。\n<status>\nHP: 100/100\n好感度: 45\n位置: 星穹古塔\n</status>",
      mes_example:
        "<START>\n{{user}}: 导师，今晚剑术课还继续吗？\n{{char}}: 拔剑吧，{{user}}，星轨不会等迟到的人。",
      creator_notes: "类脑社区风格测试卡：含 V3 character_book、多开场白、depth_prompt、内嵌前端正则。",
      system_prompt: "{{original}}\n保持古风奇幻细腻描写，严禁替 {{user}} 决定行动。",
      post_history_instructions: "每次回复末尾必须输出 <status>...</status> 状态块。",
      alternate_greetings: [
        "【开场白2·雨夜茶室】窗外细雨绵绵，艾莉亚将温茶推到 {{user}} 面前。",
        "【开场白3·演武场】演武场石板犹带霜气，艾莉亚剑尖微抬。",
      ],
      tags: ["类脑测试", "奇幻", "前端状态栏"],
      creator: "Odysseia-Test",
      character_version: "3.0.1",
      character_book: {
        name: "星穹秘境设定集",
        entries: [
          {
            id: 0,
            keys: [],
            secondary_keys: [],
            comment: "常量世界观",
            content: "【世界观】星穹界以星力驱动法器，古塔是七院之首。",
            constant: true,
            selective: true,
            insertion_order: 200,
            enabled: true,
            extensions: { position: 0, depth: 4, role: 0, probability: 100, useProbability: true },
          },
          {
            id: 1,
            keys: ["青霜剑"],
            secondary_keys: ["拔剑", "剑招"],
            comment: "青霜剑触发词条",
            content: "【法器·青霜剑】寒铁铸就，出鞘时必引动星陨诀。",
            constant: false,
            selective: true,
            insertion_order: 150,
            enabled: true,
            extensions: {
              position: 1,
              selectiveLogic: 0,
              probability: 100,
              useProbability: true,
              sticky: 2,
              cooldown: 1,
            },
          },
          {
            id: 2,
            keys: ["星陨诀"],
            secondary_keys: [],
            comment: "递归触发·星陨诀",
            content: "【秘技·星陨诀】借九天星辉斩落敌阵，消耗大量灵力。",
            constant: false,
            selective: false,
            insertion_order: 120,
            enabled: true,
            extensions: {
              position: 4,
              depth: 2,
              role: 0,
              delay_until_recursion: 1,
              probability: 100,
              useProbability: true,
            },
          },
          {
            id: 3,
            keys: ["战斗", "拔剑"],
            secondary_keys: [],
            comment: "Outlet 战斗规则",
            content: "【战斗判定规则】每次交锋按双方敏捷与星力结算，不得一击必杀。",
            constant: false,
            selective: false,
            insertion_order: 180,
            enabled: true,
            extensions: {
              position: 7,
              outlet_name: "combat_rules",
              probability: 100,
              useProbability: true,
            },
          },
          {
            id: 4,
            keys: ["古塔"],
            secondary_keys: [],
            comment: "匹配角色描述词条",
            content: "【地点·星穹古塔】高达九层，顶层封印着星图罗盘。",
            constant: false,
            selective: false,
            insertion_order: 110,
            enabled: true,
            extensions: {
              position: 0,
              match_character_description: true,
              probability: 100,
              useProbability: true,
            },
          },
        ],
      },
      extensions: {
        depth_prompt: {
          prompt: "【角色深度约束】当前好感度={{getvar::stat_data.affection}}，请据此调整语气。",
          depth: 1,
          role: "system",
        },
        regex_scripts: odysseiaRegexScripts,
      },
    },
  };

  // 写入 PNG / JSON / CHARX 测试资产
  const basePng = createMinimalPng();
  const cardPngBuf = writeCardToPng(basePng, JSON.stringify(odysseiaCardV3));
  fs.writeFileSync(path.join(FIXTURE_DIR, "aria-odysseia-v3.png"), cardPngBuf);
  fs.writeFileSync(
    path.join(FIXTURE_DIR, "aria-odysseia-v3.json"),
    JSON.stringify(odysseiaCardV3, null, 2),
  );
  const charxBuf = createZipBuffer([
    { name: "card.json", data: JSON.stringify(odysseiaCardV3, null, 2) },
    { name: "assets/icon/images/main.png", data: basePng },
    { name: "assets/emotions/happy.png", data: basePng },
  ]);
  fs.writeFileSync(path.join(FIXTURE_DIR, "aria-odysseia-v3.charx"), charxBuf);

  // 类脑风格 Chat Completion 预设 JSON（1:1 对齐真实 ST 预设结构）
  const odysseiaPresetJson = {
    name: "【类脑】星穹沉浸文风预设 v2",
    chat_completion_source: "claude",
    temperature: 0.92,
    top_p: 0.95,
    top_k: 40,
    frequency_penalty: 0.1,
    presence_penalty: 0.15,
    openai_max_context: 32768,
    openai_max_tokens: 4096,
    seed: -1,
    stream_openai: true,
    squash_system_messages: false,
    prompt_post_processing: "semi",
    assistant_prefill: "<think>\n让我先核对角色状态与当前好感度：",
    prompts: [
      {
        identifier: "main",
        name: "主提示词 (Main)",
        role: "system",
        system_prompt: true,
        content: "{{// 类脑预设注释，这段不该发给模型}}你是专业中文长篇奇幻小说作者。{{setvar::preset_loaded::yes}}",
      },
      { identifier: "worldInfoBefore", name: "世界书 (前)", role: "system", marker: true },
      { identifier: "personaDescription", name: "Persona", role: "system", marker: true },
      { identifier: "charDescription", name: "角色描述", role: "system", marker: true },
      { identifier: "charPersonality", name: "角色性格", role: "system", marker: true },
      { identifier: "scenario", name: "场景", role: "system", marker: true },
      { identifier: "worldInfoAfter", name: "世界书 (后)", role: "system", marker: true },
      { identifier: "dialogueExamples", name: "示例对话", role: "system", marker: true },
      {
        identifier: "ody_outlet_combat",
        name: "【类脑】战斗规则 Outlet 槽位",
        role: "system",
        content: "{{outlet::combat_rules}}",
        injection_position: 0,
      },
      { identifier: "chatHistory", name: "聊天历史", role: "system", marker: true },
      {
        identifier: "ody_depth_style",
        name: "【类脑】防复读深度提醒",
        role: "system",
        content: "【防复读】当前天气：{{pick::晴朗,微雨,星夜}}；严禁复述上一轮描写。",
        injection_position: 1,
        injection_depth: 1,
        injection_order: 90,
      },
      {
        identifier: "jailbreak",
        name: "后置指令",
        role: "system",
        system_prompt: true,
        content: "保持沉浸感。",
      },
    ],
    prompt_order: [
      {
        character_id: 100001,
        order: [
          { identifier: "main", enabled: true },
          { identifier: "worldInfoBefore", enabled: true },
          { identifier: "personaDescription", enabled: true },
          { identifier: "charDescription", enabled: true },
          { identifier: "charPersonality", enabled: true },
          { identifier: "scenario", enabled: true },
          { identifier: "worldInfoAfter", enabled: true },
          { identifier: "dialogueExamples", enabled: true },
          { identifier: "ody_outlet_combat", enabled: true },
          { identifier: "chatHistory", enabled: true },
          { identifier: "ody_depth_style", enabled: true },
          { identifier: "jailbreak", enabled: true },
        ],
      },
    ],
  };
  fs.writeFileSync(
    path.join(FIXTURE_DIR, "odysseia-chat-preset.json"),
    JSON.stringify(odysseiaPresetJson, null, 2),
  );
  fs.writeFileSync(
    path.join(FIXTURE_DIR, "odysseia-regex-pack.json"),
    JSON.stringify(odysseiaRegexScripts, null, 2),
  );

  // Quick Replies v2 测试资产
  const stQuickRepliesJson = {
    version: 2,
    name: "【类脑】跑团与状态栏快捷指令",
    qrList: [
      {
        id: 1,
        label: "⚔️ 技能检定",
        title: "掷 1d20 并写入变量",
        message: "/roll 1d20 | /setvar key=stat_data.last_check {{pipe}} | /echo 检定值: {{pipe}}",
      },
      {
        id: 2,
        label: "❤️ 增加好感",
        title: "好感度 +5",
        message: "/addvar key=stat_data.affection 5 | /echo 当前好感: {{pipe}}",
      },
    ],
  };
  fs.writeFileSync(
    path.join(FIXTURE_DIR, "odysseia-quick-replies.json"),
    JSON.stringify(stQuickRepliesJson, null, 2),
  );

  // 第三方 ST 兼容插件 .zip（带 GitHub 风格单层顶目录）
  const samplePluginJs = `
import { eventSource, event_types, chat, saveSettingsDebounced } from "../../../../script.js";
import { extension_settings, getContext } from "../../../extensions.js";
import { SlashCommandParser, SlashCommand } from "../../../slash-commands/SlashCommandParser.js";
import { callGenericPopup } from "../../../popup.js";

const EXT_NAME = "odysseia-demo-plugin";
extension_settings[EXT_NAME] = extension_settings[EXT_NAME] || { counter: 0 };

SlashCommandParser.addCommandObject(SlashCommand.fromProps({
  name: "odysseia_ping",
  helpString: "来自第三方 ST 插件的测试命令",
  callback: () => {
    extension_settings[EXT_NAME].counter += 1;
    saveSettingsDebounced();
    window.toastr?.success("第三方插件响应成功 #" + extension_settings[EXT_NAME].counter);
    return "pong:" + extension_settings[EXT_NAME].counter;
  },
}));

eventSource.on(event_types.MESSAGE_RECEIVED, () => {
  console.log("[odysseia-demo-plugin] message received, total:", chat.length);
});

if (typeof window !== "undefined" && window.$) {
  window.$("#extensions_settings").append('<div class="ody-plugin-box"><strong>类脑演示插件已加载</strong> (上下文角色: ' + (getContext().name2 || "无") + ')</div>');
}
export { callGenericPopup };
`;
  const pluginZipBuf = createZipBuffer([
    {
      name: "odysseia-demo-plugin-main/manifest.json",
      data: JSON.stringify(
        {
          display_name: "类脑演示扩展 (ST Compat)",
          name: "odysseia-demo-plugin",
          version: "1.2.0",
          author: "Odysseia Community",
          description: "验证 ST ES Module 导入自动重写、SlashCommandParser 注册、eventSource 与设置面板挂载。",
          js: "index.js",
          css: "style.css",
        },
        null,
        2,
      ),
    },
    { name: "odysseia-demo-plugin-main/index.js", data: samplePluginJs },
    {
      name: "odysseia-demo-plugin-main/style.css",
      data: ".ody-plugin-box { padding: 8px 12px; border-radius: 8px; border: 1px solid rgba(120,160,255,.35); background: rgba(60,90,180,.12); }",
    },
  ]);
  fs.writeFileSync(path.join(FIXTURE_DIR, "odysseia-demo-plugin.zip"), pluginZipBuf);

  // =========================================================================
  // 1. 宏引擎全功能测试
  // =========================================================================
  await test("1. 宏引擎：注释清除、MVU 嵌套变量、random 选项/范围、pick、roll、outlet、trim、自定义宏", () => {
    const chatVars: Record<string, unknown> = { stat_data: { hp: 80, affection: 50 } };
    const globalVars: Record<string, unknown> = {};
    registerCustomMacro("guild_rank", () => "S级星使");

    const rendered = replaceMacros(
      "{{// 隐藏注释不应出现}}你好 {{user}}，我是 {{char}}。HP={{getvar::stat_data.hp}}。" +
        "{{addvar::stat_data.hp::15}}治疗后={{getvar::stat_data.hp}}。" +
        "{{setglobalvar::world_era::星历302年}}纪元={{getglobalvar::world_era}}。" +
        "阵营={{random::黎明,黄昏,星穹}}，固定={{pick::甲,乙,丙}}，骰={{roll:2d6+1}}，" +
        "规则={{outlet::combat_rules}}，头衔={{guild_rank}}   {{trim}}   尾缀",
      {
        user: "旅人",
        char: "艾莉亚",
        chatVariables: chatVars,
        globalVariables: globalVars,
        outlets: { combat_rules: ["先攻判定"] },
        seed: "test-seed",
      },
    );

    assert.ok(!rendered.includes("隐藏注释"));
    assert.ok(rendered.includes("你好 旅人，我是 艾莉亚。HP=80。治疗后=95。"));
    assert.ok(rendered.includes("纪元=星历302年"));
    assert.ok(/阵营=(黎明|黄昏|星穹)/.test(rendered));
    assert.ok(rendered.includes("规则=先攻判定"));
    assert.ok(rendered.includes("头衔=S级星使尾缀"));
    assert.equal((chatVars.stat_data as Record<string, unknown>).hp, 95);
    unregisterCustomMacro("guild_rank");
  });

  // =========================================================================
  // 2. 正则引擎测试（展示阶段 vs 提示词阶段 + 深度过滤 + 前端卡片切分）
  // =========================================================================
  await test("2. Regex 引擎：markdownOnly / promptOnly / minDepth / trimStrings 与前端 HTML 卡片切分", () => {
    const scripts = extractCharacterRegexScripts(odysseiaCardV3.data.extensions);
    assert.equal(scripts.length, 3);

    const sampleAiReply =
      "<think>先检查状态栏格式</think>\n艾莉亚轻挥青霜剑，剑气如虹。\n<status>\nHP: 95/100\n好感度: 55\n</status>";

    // 展示阶段（depth=0）：应执行状态栏渲染，不执行 promptOnly 脚本
    const mdRes = applyRegexScripts(sampleAiReply, {
      scripts,
      placement: REGEX_PLACEMENT.AI_OUTPUT,
      isMarkdown: true,
      depth: 0,
      macros: { char: "艾莉亚", user: "旅人" },
    });
    assert.ok(mdRes.output.includes("<!DOCTYPE html>"));
    assert.ok(mdRes.output.includes("⚔️ 角色状态面板 (艾莉亚 · 旅人)"));
    assert.ok(mdRes.output.includes("TavernHelper.triggerSlash"));

    // 前端 HTML 卡片切分验证
    const segs = splitFrontendHtmlSegments(mdRes.output, true);
    assert.ok(segs.some((s) => s.type === "markdown" && s.content.includes("艾莉亚轻挥青霜剑")));
    assert.ok(segs.some((s) => s.type === "html" && s.content.includes("角色状态面板")));

    // 提示词阶段 depth=0（最新一条）：保留 <think> 与 <status>（因 minDepth 分别为 1 和 2）
    const pDepth0 = applyRegexScripts(sampleAiReply, {
      scripts,
      placement: REGEX_PLACEMENT.AI_OUTPUT,
      isPrompt: true,
      depth: 0,
    });
    assert.ok(pDepth0.output.includes("<think>"));
    assert.ok(pDepth0.output.includes("<status>"));

    // 提示词阶段 depth=1：清除 <think>，保留 <status>
    const pDepth1 = applyRegexScripts(sampleAiReply, {
      scripts,
      placement: REGEX_PLACEMENT.AI_OUTPUT,
      isPrompt: true,
      depth: 1,
    });
    assert.ok(!pDepth1.output.includes("<think>"));
    assert.ok(pDepth1.output.includes("<status>"));

    // 提示词阶段 depth=2：清除 <think> 且清除旧楼层 <status> 省 Token！
    const pDepth2 = applyRegexScripts(sampleAiReply, {
      scripts,
      placement: REGEX_PLACEMENT.AI_OUTPUT,
      isPrompt: true,
      depth: 2,
    });
    assert.ok(!pDepth2.output.includes("<think>"));
    assert.ok(!pDepth2.output.includes("<status>"));
    assert.ok(pDepth2.output.includes("艾莉亚轻挥青霜剑"));
  });

  // =========================================================================
  // 3. 世界书完整扫描引擎测试（递归 + Outlet + Sticky/Cooldown + 角色描述匹配）
  // =========================================================================
  await test("3. World Info 引擎：常量 + 选择逻辑 + 递归 + Outlet + 角色描述匹配 + 跨轮 Sticky/Cooldown", () => {
    const rawEntries = odysseiaCardV3.data.character_book.entries.map((r, i) => {
      const ext = r.extensions as Record<string, unknown>;
      return {
        uid: r.id ?? i,
        key: r.keys,
        keysecondary: r.secondary_keys,
        comment: r.comment,
        content: r.content,
        constant: r.constant,
        vectorized: false,
        selective: r.selective,
        selectiveLogic: (Number(ext.selectiveLogic ?? 0)) as 0 | 1 | 2 | 3,
        addMemo: false,
        order: r.insertion_order,
        position: (Number(ext.position ?? 0)) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7,
        disable: !r.enabled,
        ignoreBudget: false,
        excludeRecursion: false,
        preventRecursion: false,
        matchPersonaDescription: false,
        matchCharacterDescription: Boolean(ext.match_character_description),
        matchCharacterPersonality: false,
        matchCharacterDepthPrompt: false,
        matchScenario: false,
        matchCreatorNotes: false,
        delayUntilRecursion: Number(ext.delay_until_recursion ?? 0),
        probability: 100,
        useProbability: true,
        depth: Number(ext.depth ?? 4),
        outletName: String(ext.outlet_name ?? ""),
        group: "",
        groupOverride: false,
        groupWeight: 100,
        scanDepth: null,
        caseSensitive: null,
        matchWholeWords: null,
        useGroupScoring: null,
        automationId: "",
        role: (Number(ext.role ?? 0)) as 0 | 1 | 2,
        sticky: ext.sticky != null ? Number(ext.sticky) : null,
        cooldown: ext.cooldown != null ? Number(ext.cooldown) : null,
        delay: null,
      };
    });

    // 第 1 轮：提到「青霜剑」与「拔剑」→ 触发常量 + 青霜剑 + 递归星陨诀 + combat_rules Outlet + matchCharacterDescription 古塔
    const turn1 = getWorldInfoPrompt({
      chat: ["旅人: 请导师拔剑展示青霜剑的剑招！"],
      settings: { world_info_recursive: true, world_info_max_recursion_steps: 3, world_info_depth: 4 },
      sources: { character: rawEntries },
      buffer: createBuffer(),
      maxContext: 32768,
      matchContext: { characterDescription: odysseiaCardV3.data.description },
    });

    assert.ok(turn1.worldInfoBefore.includes("星穹界以星力驱动"));
    assert.ok(turn1.worldInfoBefore.includes("星穹古塔")); // matchCharacterDescription 命中
    assert.ok(turn1.worldInfoAfter.includes("青霜剑"));
    assert.ok(turn1.worldInfoDepth.some((d) => d.content.includes("星陨诀") && d.depth === 2)); // 递归命中
    assert.ok(turn1.outletEntries.combat_rules?.[0]?.includes("战斗判定规则")); // Outlet 命中
    assert.equal(turn1.buffer.sticky["character:1"], 2); // 青霜剑设置 sticky=2

    // 第 2 轮：对话不再提及「青霜剑」，但 sticky 仍然保持激活！
    const turn2 = getWorldInfoPrompt({
      chat: ["旅人: 今晚月色真美。"],
      settings: { world_info_recursive: false, world_info_depth: 2 },
      sources: { character: rawEntries },
      buffer: turn1.buffer,
      maxContext: 32768,
    });
    assert.ok(turn2.worldInfoAfter.includes("青霜剑"), "第 2 轮应通过 sticky 保持激活");
    assert.equal(turn2.buffer.sticky["character:1"], 1);

    // 第 3 轮：sticky 最后 1 轮后进入 cooldown
    const turn3 = getWorldInfoPrompt({
      chat: ["旅人: 继续赏月。"],
      settings: { world_info_recursive: false, world_info_depth: 2 },
      sources: { character: rawEntries },
      buffer: turn2.buffer,
      maxContext: 32768,
    });
    assert.ok(turn3.worldInfoAfter.includes("青霜剑"));
    assert.equal(turn3.buffer.cooldown["character:1"], 1);

    // 第 4 轮：即使再次提到「青霜剑+拔剑」，因处于 cooldown=1 应被抑制！
    const turn4 = getWorldInfoPrompt({
      chat: ["旅人: 再拔剑演示青霜剑！"],
      settings: { world_info_recursive: false, world_info_depth: 2 },
      sources: { character: rawEntries },
      buffer: turn3.buffer,
      maxContext: 32768,
    });
    assert.ok(!turn4.worldInfoAfter.includes("青霜剑"), "第 4 轮应处于 cooldown 抑制");
  });

  // =========================================================================
  // 4. Chat Completion Preset + Prompt Assembler 全链路组装测试
  // =========================================================================
  await test("4. Chat Completion Preset & Prompt Assembler：完整破限预设、隐藏消息过滤、Depth 注入、后处理、Prefill", () => {
    assert.equal(isChatCompletionPreset(odysseiaPresetJson), true);
    const preset = normalizeChatCompletionPreset(odysseiaPresetJson);
    const regexScripts = extractCharacterRegexScripts(odysseiaCardV3.data.extensions);

    const wi = {
      worldInfoString: "",
      worldInfoBefore: "【世界观】星穹界",
      worldInfoAfter: "【法器】青霜剑",
      anBefore: [],
      anAfter: [],
      worldInfoDepth: [{ depth: 2, role: 0, content: "【秘技】星陨诀", order: 120 }],
      emTop: [],
      emBottom: [],
      outletEntries: { combat_rules: ["【战斗判定规则】先攻结算"] },
      activatedEntries: [],
      buffer: createBuffer(),
    };

    const assembled = assembleChatCompletionPrompt({
      preset,
      character: {
        name: odysseiaCardV3.data.name,
        description: odysseiaCardV3.data.description,
        personality: odysseiaCardV3.data.personality,
        scenario: odysseiaCardV3.data.scenario,
        systemPrompt: odysseiaCardV3.data.system_prompt,
        postHistoryInstructions: odysseiaCardV3.data.post_history_instructions,
        exampleDialogue: odysseiaCardV3.data.mes_example,
        extensions: odysseiaCardV3.data.extensions,
      },
      persona: { name: "旅人", description: "来自异界的剑客", descriptionPosition: 0 },
      authorsNote: { prompt: "【作者注释】本回合气氛偏悬疑。", position: 1, depth: 2, role: 0 },
      worldInfo: wi,
      regexScripts,
      chatVariables: { stat_data: { affection: 77 } },
      history: [
        { role: "assistant", name: "艾莉亚·星穹", content: "<think>旧思考</think>旧回复<status>旧状态</status>" },
        { role: "system", name: "System", content: "隐藏系统日志不应发给模型", isSystem: true },
        { role: "user", name: "旅人", content: "第一句对话" },
        { role: "assistant", name: "艾莉亚·星穹", content: "<think>次新思考</think>次新回复<status>次新状态</status>" },
        { role: "user", name: "旅人", content: "拔剑！请赐教。" },
      ],
    });

    const fullText = assembled.messages.map((m) => `[${m.role}] ${m.content}`).join("\n---\n");

    // 1) 隐藏消息被完全过滤
    assert.ok(!fullText.includes("隐藏系统日志不应发给模型"), "isSystem 隐藏消息不应进入 prompt");
    // 2) 类脑预设注释被剥离，{{original}} 继承主提示词，{{setvar}} 写入变量
    assert.ok(!fullText.includes("类脑预设注释"));
    assert.ok(fullText.includes("专业中文长篇奇幻小说作者"));
    assert.ok(fullText.includes("古风奇幻细腻描写"));
    assert.equal(assembled.inspection.updatedChatVariables.preset_loaded, "yes");
    // 3) 角色全字段（描述/性格/场景/示例/depth_prompt/postHistory）+ Persona + Author's Note + Outlet 全部注入
    assert.ok(fullText.includes("来自异界的剑客"));
    assert.ok(fullText.includes("冷静、克制、重诺言"));
    assert.ok(fullText.includes("藏书阁木门"));
    assert.ok(fullText.includes("战斗判定规则"));
    assert.ok(fullText.includes("当前好感度=77"));
    assert.ok(fullText.includes("本回合气氛偏悬疑"));
    assert.ok(fullText.includes("防复读"));
    // 4) Prompt-only Regex 深度过滤生效：旧回复(depth=3)的 <think> 和 <status> 都被清空；次新回复(depth=1)的 <think> 被清空但 <status> 保留！
    assert.ok(!fullText.includes("旧思考"));
    assert.ok(!fullText.includes("旧状态"));
    assert.ok(!fullText.includes("次新思考"));
    assert.ok(fullText.includes("次新状态"));
    // 5) Assistant Prefill 位于最后一条
    const last = assembled.messages[assembled.messages.length - 1];
    assert.equal(last.role, "assistant");
    assert.ok(last.content.includes("让我先核对角色状态"));
    // 6) 采样参数来自预设
    assert.equal(assembled.sampling.temperature, 0.92);
    assert.equal(assembled.sampling.topK, 40);
    assert.equal(assembled.sampling.maxTokens, 4096);
  });

  // =========================================================================
  // 5. PNG V3 & .charx 解析测试
  // =========================================================================
  await test("5. 角色卡解析：TavernCard V3 PNG (ccv3) 与 .charx ZIP 资源包无损解析", () => {
    const parsedPng = extractCardFromPng(cardPngBuf);
    assert.ok(parsedPng);
    const internalPng = cardToInternal(parsedPng);
    assert.equal(internalPng.name, "艾莉亚·星穹");
    assert.equal(internalPng.alternateGreetings.length, 2);
    assert.ok(Array.isArray((internalPng.characterBook as { entries: unknown[] })?.entries));
    assert.equal(((internalPng.characterBook as { entries: unknown[] }).entries).length, 5);

    const zipEntries = parseZipBuffer(charxBuf);
    const cardEntry = zipEntries.find((e) => e.name === "card.json");
    assert.ok(cardEntry);
    const parsedCharx = parseCharacterCard(cardEntry.data.toString("utf-8"));
    assert.equal(parsedCharx.data.name, "艾莉亚·星穹");
    assert.ok(zipEntries.some((e) => e.name === "assets/emotions/happy.png"));
  });

  // =========================================================================
  // 6. STscript 管道 + Quick Replies + 插件动态命令注册测试
  // =========================================================================
  await test("6. STscript 管道执行：变量读写、嵌套 MVU 路径、/if 闭包、插件注册命令", async () => {
    ensureBuiltinSlashCommands();
    let chatVars: Record<string, unknown> = { stat_data: { hp: 100, affection: 40 } };
    let globalVars: Record<string, unknown> = {};
    const notices: string[] = [];

    const ctx: SlashCommandContext = {
      getChatVars: () => chatVars,
      setChatVars: (v) => { chatVars = v; },
      getGlobalVars: () => globalVars,
      setGlobalVars: (v) => { globalVars = v; },
      notify: (m) => notices.push(m),
      actions: {},
    };

    // 执行 Quick Reply 中的管道命令
    const qrNorm = normalizeQuickReplySetJson(stQuickRepliesJson);
    assert.equal(qrNorm.entries.length, 2);

    const r1 = await executeSlashScript(qrNorm.entries[1].message, ctx);
    assert.equal(r1.handled, true);
    assert.equal((chatVars.stat_data as Record<string, unknown>).affection, 45);
    assert.ok(notices.some((n) => n.includes("45")));

    // 复杂 /if + 管道测试
    const r2 = await executeSlashScript(
      "/getvar stat_data.affection | /if left={{pipe}} rule=gte right=45 {: /pass 解锁隐藏剧情 :}",
      ctx,
    );
    assert.equal(r2.pipe, "解锁隐藏剧情");

    // 动态注册插件命令
    SlashCommandParser.addCommandObject({
      name: "ext_custom_test",
      helpString: "插件自定义命令",
      source: "odysseia-demo-plugin",
      callback: (_n, u) => `plugin:${u}`,
    });
    const r3 = await executeSlashScript("/ext_custom_test hello_world", ctx);
    assert.equal(r3.pipe, "plugin:hello_world");
  });

  // =========================================================================
  // 7. 第三方 ST 插件 ZIP 安装 + Import Rewriter + DB 持久化 + 卸载全链路测试
  // =========================================================================
  await test("7. 第三方 ST 插件系统：ZIP 解压安装、ES Module 路径重写、启停与卸载清理", async () => {
    // 准备一个管理员用户用于 DB 级服务测试（复用现有 admin 或临时测试用户，测试完清理临时记录）
    let user = db.select().from(users).where(eq(users.handle, "admin")).get();
    if (!user) {
      user = db.select().from(users).limit(1).get();
    }
    assert.ok(user, "数据库中至少应存在一个用户（可先运行 npm run db:seed）");
    const userId = user.id;

    // 1) 安装第三方插件 ZIP
    const installed = await extensionService.installFromZip(
      userId,
      pluginZipBuf,
      "odysseia-demo-plugin.zip",
    );
    assert.equal(installed.name, "odysseia-demo-plugin");
    assert.equal(installed.displayName, "类脑演示扩展 (ST Compat)");
    assert.equal(installed.type, "st_compat");
    assert.equal(installed.enabled, true);

    // 2) 验证实际落盘文件存在且 ES Module import 重写 100% 生效
    const installedJsPath = path.join(
      process.cwd(),
      "data",
      "extensions",
      installed.installPath,
      "index.js",
    );
    assert.ok(fs.existsSync(installedJsPath), "插件 index.js 应成功解压到 data/extensions/");
    const rewritten = rewriteSillyTavernImports(fs.readFileSync(installedJsPath, "utf-8"));
    assert.ok(rewritten.includes('from "/api/st-shim/script.js"'));
    assert.ok(rewritten.includes('from "/api/st-shim/extensions.js"'));
    assert.ok(rewritten.includes('from "/api/st-shim/slash-commands.js"'));
    assert.ok(rewritten.includes('from "/api/st-shim/popup.js"'));
    assert.ok(!rewritten.includes("../../../../script.js"));

    // 3) 验证配置保存与启停
    const updated = await extensionService.update(installed.id, userId, {
      enabled: false,
      settings: { counter: 42 },
    });
    assert.equal(updated?.enabled, false);
    assert.equal(updated?.settings.counter, 42);

    // 4) 验证内置扩展自动初始化
    const allExts = await extensionService.getAll(userId);
    assert.ok(allExts.some((e) => e.name === "regex-engine" && e.type === "builtin"));
    assert.ok(allExts.some((e) => e.name === "tavern-helper" && e.type === "builtin"));

    // 5) 卸载清理（确保磁盘文件与 DB 记录全部清除）
    const removed = await extensionService.uninstall(installed.id, userId);
    assert.equal(removed, true);
    assert.ok(!fs.existsSync(path.dirname(installedJsPath)), "卸载后应删除插件目录");
  });

  // =========================================================================
  // 8. 数据库全链路集成测试（角色卡+世界书+正则+预设+QR+JSONL 读写并清理）
  // =========================================================================
  await test("8. DB 端到端集成：角色卡内嵌世界书/正则自动关联、Chat 预设持久化、Quick Replies 与 JSONL 聊天闭环", async () => {
    const user = db.select().from(users).limit(1).get();
    assert.ok(user);
    const userId = user.id;

    // 创建世界书 + 角色 + 角色正则 + 预设 + QR + 聊天
    const wiBook = await worldInfoService.importFromJson(
      userId,
      odysseiaCardV3.data.character_book,
      "__test_odysseia_wi__",
    );
    assert.equal(Object.keys(wiBook.entries).length, 5);

    const char = await characterService.create(userId, {
      ...cardToInternal(extractCardFromPng(cardPngBuf)!),
      name: "__test_aria__",
      worldInfoBookId: wiBook.id,
    });
    const importedRegex = await regexService.importMany(
      userId,
      odysseiaCardV3.data.extensions.regex_scripts,
      char.id,
    );
    assert.equal(importedRegex.length, 3);

    const preset = await presetService.create(userId, {
      name: "__test_odysseia_preset__",
      provider: "openai",
      apiType: "openai",
      settings: normalizeChatCompletionPreset(odysseiaPresetJson),
    });
    assert.equal(preset.apiType, "openai");

    const qrSet = await quickReplyService.create(userId, {
      ...normalizeQuickReplySetJson(stQuickRepliesJson),
      name: "__test_odysseia_qr__",
    });
    assert.equal(qrSet.entries.length, 2);

    const chat = await chatService.create(userId, {
      characterId: char.id,
      title: "__test_chat__",
      metadata: { variables: { stat_data: { hp: 100 } }, note_prompt: "测试注释", note_depth: 2 },
    });
    const m1 = await chatService.addMessage(chat.id, userId, {
      name: char.name,
      isUser: false,
      role: "assistant",
      content: "开场白 1",
    });
    assert.ok(m1);
    await chatService.updateMessage(m1.id, chat.id, userId, {
      swipes: ["开场白 1", "开场白 2"],
      swipeId: 1,
      content: "开场白 2",
      extra: { reasoning: "内心思考过程", token_count: 128 },
    });

    const loadedChat = await chatService.getById(chat.id, userId);
    assert.equal(loadedChat?.messages[0]?.swipes?.length, 2);
    assert.equal(loadedChat?.messages[0]?.extra?.reasoning, "内心思考过程");

    // 清理测试脏数据
    await chatService.delete(chat.id, userId);
    await characterService.delete(char.id, userId); // 级联删除绑定的角色正则
    await worldInfoService.delete(wiBook.id, userId);
    await presetService.delete(preset.id, userId);
    await quickReplyService.delete(qrSet.id, userId);

    const remainingCharRegex = await regexService.getAll(userId, char.id);
    assert.equal(remainingCharRegex.length, 0, "删除角色应级联清理该角色专属正则");
  });

  console.log(`\n🎉 全部 ${passed} 项生态兼容性测试执行完成！`);
  console.log(`📦 已生成可直接上传体验的类脑/酒馆测试资产目录：${FIXTURE_DIR}\n`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

import { NextRequest } from "next/server";
import { auth } from "@/lib/auth";
import { characterService } from "@/lib/services/character-service";
import { worldInfoService } from "@/lib/services/worldinfo-service";
import { regexService } from "@/lib/services/regex-service";
import {
  extractCardFromPng,
  cardToInternal,
  parseCharacterCard,
} from "@/lib/parsers/character-card-parser";
import { parseZipBuffer } from "@/lib/parsers/zip-utils";
import { extractCharacterRegexScripts } from "@/lib/regex/engine";

/**
 * POST /api/characters/import - 导入角色卡 (PNG / JSON / CHARX)
 *
 * 自动生态联动：
 * 1. 支持 TavernCard V1 / V2 / V3 PNG (chara/ccv3 chunk)、JSON、以及 CCv3 `.charx` ZIP 包
 * 2. 若角色卡内嵌 `character_book` 且包含词条，自动创建关联 World Info 并绑定 `worldInfoBookId`
 * 3. 若角色卡内嵌 `extensions.regex_scripts`，自动导入为该角色专属正则脚本
 */
export async function POST(req: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    const userId = (session.user as { id: string }).id;
    if (!userId) {
      return Response.json({ error: "User ID not found" }, { status: 401 });
    }

    const formData = await req.formData();
    const file = formData.get("file") as File | null;

    if (!file) {
      return Response.json({ error: "No file provided" }, { status: 400 });
    }

    const lowerName = file.name.toLowerCase();
    const buffer = Buffer.from(await file.arrayBuffer());
    let characterData: Record<string, unknown>;

    if (lowerName.endsWith(".png")) {
      const card = extractCardFromPng(buffer);
      if (!card) {
        return Response.json(
          { error: "No character data found in PNG" },
          { status: 400 },
        );
      }
      characterData = cardToInternal(card) as Record<string, unknown>;
      characterData.avatar = `data:image/png;base64,${buffer.toString("base64")}`;
    } else if (lowerName.endsWith(".charx") || lowerName.endsWith(".zip")) {
      // Character Card V3 .charx ZIP 资源包
      const entries = parseZipBuffer(buffer);
      const cardJsonEntry = entries.find((e) => e.name.toLowerCase() === "card.json");
      if (!cardJsonEntry) {
        return Response.json(
          { error: "Invalid .charx package: missing card.json" },
          { status: 400 },
        );
      }
      const card = parseCharacterCard(cardJsonEntry.data.toString("utf-8"));
      characterData = cardToInternal(card) as Record<string, unknown>;

      // 提取主头像（assets/icon/images/main.png 或任意 icon 图片）
      const iconEntry =
        entries.find((e) => /^assets\/icon\/images\/main\.(png|webp|jpe?g)$/i.test(e.name)) ??
        entries.find((e) => /^assets\/icon\/.+\.(png|webp|jpe?g)$/i.test(e.name)) ??
        entries.find((e) => /\.(png|webp|jpe?g)$/i.test(e.name));
      if (iconEntry) {
        const mime = iconEntry.name.toLowerCase().endsWith(".webp")
          ? "image/webp"
          : iconEntry.name.toLowerCase().endsWith(".jpg") || iconEntry.name.toLowerCase().endsWith(".jpeg")
            ? "image/jpeg"
            : "image/png";
        characterData.avatar = `data:${mime};base64,${iconEntry.data.toString("base64")}`;
      }

      // 将额外内嵌表情/资源清单记录到 extensions._charx_assets
      const assetFiles = entries
        .filter((e) => e.name !== "card.json")
        .map((e) => ({ name: e.name, size: e.data.length }));
      const extObj = (characterData.extensions as Record<string, unknown> | undefined) ?? {};
      characterData.extensions = { ...extObj, _charx_assets: assetFiles };
    } else if (lowerName.endsWith(".json")) {
      const json = buffer.toString("utf-8");
      const card = parseCharacterCard(json);
      characterData = cardToInternal(card) as Record<string, unknown>;
    } else {
      return Response.json(
        { error: "Unsupported file format. Use .png, .json, or .charx" },
        { status: 400 },
      );
    }

    const charName = (characterData.name as string) || file.name.replace(/\.[^.]+$/, "") || "Unknown";

    // 自动导入并绑定嵌入式 character_book 世界书
    let importedWorldInfoId: string | null = null;
    const rawBook = characterData.characterBook as { name?: string; entries?: unknown } | undefined;
    if (
      rawBook &&
      typeof rawBook === "object" &&
      ((Array.isArray(rawBook.entries) && rawBook.entries.length > 0) ||
        (rawBook.entries && typeof rawBook.entries === "object" && Object.keys(rawBook.entries).length > 0))
    ) {
      try {
        const bookName = (typeof rawBook.name === "string" && rawBook.name.trim()) || `${charName} - 世界书`;
        const wiBook = await worldInfoService.importFromJson(userId, rawBook, bookName);
        importedWorldInfoId = wiBook.id;
        characterData.worldInfoBookId = wiBook.id;
      } catch (e) {
        console.warn("[Character Import] Failed to auto-import embedded character_book:", e);
      }
    }

    // 创建角色
    const character = await characterService.create(userId, {
      ...characterData,
      name: charName,
    });

    // 自动导入角色卡内嵌的 extensions.regex_scripts（类脑卡状态栏/思维链清洗正则）
    let importedRegexCount = 0;
    const embeddedRegex = extractCharacterRegexScripts(character.extensions, character.id);
    if (embeddedRegex.length > 0) {
      try {
        const imported = await regexService.importMany(userId, embeddedRegex, character.id);
        importedRegexCount = imported.length;
      } catch (e) {
        console.warn("[Character Import] Failed to auto-import embedded regex_scripts:", e);
      }
    }

    return Response.json(
      {
        ...character,
        importedWorldInfoId,
        importedRegexCount,
      },
      { status: 201 },
    );
  } catch (error) {
    console.error("[Import Error]", error);
    const message = error instanceof Error ? error.message : "Import failed";
    return Response.json({ error: message }, { status: 500 });
  }
}

"use client";

import { useState, useEffect, useMemo } from "react";
import { useConnectionStore } from "@/lib/stores/connection-store";
import { normalizeBaseUrl, resolveEffectiveBaseUrl } from "@/lib/ai/connection-utils";
import type { ProviderRegistryEntry, ModelGroup } from "@/types/api-connections";

export function ModelSelector({
  provider,
  baseUrlOverride,
}: {
  provider: ProviderRegistryEntry;
  baseUrlOverride?: string;
}) {
  const { config, setSelectedModel, connectedModels } = useConnectionStore();
  const selectedModel = config.selectedModels[provider.id] || "";
  const [search, setSearch] = useState("");
  const [manualInput, setManualInput] = useState("");
  const [dynamicModels, setDynamicModels] = useState<{ id: string; name?: string }[]>([]);
  const [loading, setLoading] = useState(provider.models === "dynamic");

  const effectiveBaseUrl = useMemo(
    () =>
      normalizeBaseUrl(baseUrlOverride) ||
      resolveEffectiveBaseUrl(provider.id, config, undefined, provider.defaultBaseUrl),
    [baseUrlOverride, config, provider.defaultBaseUrl, provider.id],
  );

  useEffect(() => {
    if (provider.models !== "dynamic") return;
    let cancelled = false;
    const params = new URLSearchParams({ provider: provider.id });
    if (effectiveBaseUrl) params.set("baseUrl", effectiveBaseUrl);

    fetch(`/api/connections/models?${params.toString()}`)
      .then((r) => r.json())
      .then((data) => {
        if (!cancelled && Array.isArray(data.models)) {
          setDynamicModels(data.models);
        }
      })
      .catch(console.error)
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [provider.id, provider.models, effectiveBaseUrl]);

  const allModels = useMemo(() => {
    const remoteModels = connectedModels[provider.id];
    const list =
      remoteModels?.length
        ? remoteModels.map((id) => ({ id, name: id, group: "远程模型" }))
        : provider.models === "dynamic"
          ? dynamicModels.map((m) => ({ id: m.id, name: m.name || m.id, group: "可用模型" }))
          : (provider.models as ModelGroup[]).flatMap((group) =>
              group.models.map((m) => ({ id: m.id, name: m.name || m.id, group: group.label })),
            );

    // 若用户手动指定了列表外的模型 ID，保留在选项中以免下拉框显示为空
    if (selectedModel && !list.some((m) => m.id === selectedModel)) {
      return [{ id: selectedModel, name: `${selectedModel}（手动指定）`, group: "自定义" }, ...list];
    }
    return list;
  }, [provider, dynamicModels, connectedModels, selectedModel]);

  const filteredModels = useMemo(() => {
    if (!search) return allModels;
    const q = search.toLowerCase();
    return allModels.filter(
      (m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q),
    );
  }, [allModels, search]);

  const groupedModels = useMemo(() => {
    const groups: Record<string, typeof filteredModels> = {};
    for (const m of filteredModels) {
      if (!groups[m.group]) groups[m.group] = [];
      groups[m.group].push(m);
    }
    return groups;
  }, [filteredModels]);

  const handleApplyManualModel = () => {
    const trimmed = manualInput.trim();
    if (!trimmed) return;
    setSelectedModel(provider.id, trimmed);
    setManualInput("");
  };

  if (loading && allModels.length === 0) {
    return (
      <div className="space-y-1">
        <label className="text-xs text-muted-foreground">
          模型 <span className="opacity-60">(Model)</span>
        </label>
        <div className="text-xs text-muted-foreground py-2 animate-pulse">加载模型列表中…</div>
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      <label className="text-xs text-muted-foreground">
        模型 <span className="opacity-60">(Model)</span>
      </label>

      {allModels.length > 10 && (
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="🔍 搜索模型…"
          className="w-full bg-background border border-input rounded px-3 py-1 text-xs focus:border-primary focus:outline-none mb-1"
        />
      )}

      <select
        value={selectedModel}
        onChange={(e) => setSelectedModel(provider.id, e.target.value)}
        className="w-full bg-background border border-input rounded px-3 py-1.5 text-sm focus:border-primary focus:outline-none"
      >
        <option value="">选择模型…</option>
        {Object.entries(groupedModels).map(([group, models]) => (
          <optgroup key={group} label={group}>
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </optgroup>
        ))}
      </select>

      {/* 动态/自定义提供商允许手动输入模型 ID（适配未暴露 /models 或别名模型的服务端） */}
      {provider.models === "dynamic" && (
        <div className="flex gap-1.5 pt-0.5">
          <input
            type="text"
            value={manualInput}
            onChange={(e) => setManualInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleApplyManualModel();
              }
            }}
            placeholder="或手动输入模型 ID（例：qwen4）回车确认…"
            className="flex-1 bg-background border border-input rounded px-2.5 py-1 text-xs focus:border-primary focus:outline-none"
          />
          <button
            type="button"
            onClick={handleApplyManualModel}
            disabled={!manualInput.trim()}
            className="px-2.5 py-1 text-xs bg-secondary hover:bg-secondary/80 disabled:opacity-40 rounded border border-border transition-colors"
          >
            使用
          </button>
        </div>
      )}

      {allModels.length === 0 && !loading && (
        <p className="text-xs text-muted-foreground">
          {provider.models === "dynamic"
            ? "点击「连接」自动拉取远程模型列表，或上方直接手动输入模型 ID。"
            : "暂无可用模型"}
        </p>
      )}
    </div>
  );
}

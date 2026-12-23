import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Layers, Loader2, RefreshCw, Search, X } from "lucide-react";
import { api } from "../api";
import { modelVisibilityKey, useSettings } from "../settings";
import { useStore } from "../store";
import { useTeamStore } from "../teamstore";
import type { BackendInfo, ModelInfo } from "../types";

function fmtWin(n?: number): string {
  if (!n) return "";
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0) + "M";
  if (n >= 1000) return Math.round(n / 1000) + "K";
  return String(n);
}

const FALLBACK_PI_BACKEND: BackendInfo = {
  id: "pi",
  name: "Pi Coding Agent",
  shortName: "PI",
  kind: "pi",
  available: true,
  capabilities: {
    warmStandby: true,
    steer: true,
    followUp: true,
    thinkingLevels: true,
    slashCommands: true,
    images: true,
    diskHistory: true,
    modelPicker: true,
  },
};

export function ModelsSettingsTab() {
  const backends = useStore((s) => s.backends);
  const current = useStore((s) => s.current);
  const projects = useStore((s) => s.projects);
  const defaultBackend = useStore((s) => s.defaultBackend);
  const storeModels = useStore((s) => s.models);
  const storeModelsBackend = useStore((s) => s.modelsBackend);
  const toast = useStore((s) => s.toast);

  const hiddenModels = useSettings((s) => s.settings.hiddenModels);
  const setHiddenModelsForBackend = useSettings((s) => s.setHiddenModelsForBackend);

  const backendList = useMemo(
    () => (backends.length > 0 ? backends : [FALLBACK_PI_BACKEND]),
    [backends],
  );

  const initialBackend = useMemo(() => {
    const preferred = current?.backend || defaultBackend || "pi";
    return backendList.some((b) => b.id === preferred) ? preferred : backendList[0].id;
  }, [backendList, current?.backend, defaultBackend]);

  const [selectedBackend, setSelectedBackend] = useState<string>(initialBackend);
  const [cache, setCache] = useState<Record<string, ModelInfo[]>>(() =>
    storeModels.length > 0 && storeModelsBackend ? { [storeModelsBackend]: storeModels } : {},
  );
  const [loadingMap, setLoadingMap] = useState<Record<string, boolean>>({});
  const [errorMap, setErrorMap] = useState<Record<string, string>>({});
  const [query, setQuery] = useState("");
  const loadedRef = useRef<Set<string>>(
    new Set(storeModels.length > 0 && storeModelsBackend ? [storeModelsBackend] : []),
  );

  useEffect(() => {
    if (!backendList.some((b) => b.id === selectedBackend)) {
      setSelectedBackend(backendList[0].id);
    }
  }, [backendList, selectedBackend]);

  const cwdHint = current?.cwd || projects[0] || "";

  const fetchModels = useCallback(
    async (backendId: string, force = false) => {
      if (!force && loadedRef.current.has(backendId)) return;
      loadedRef.current.add(backendId);
      setLoadingMap((prev) => ({ ...prev, [backendId]: true }));
      setErrorMap((prev) => {
        if (!(backendId in prev)) return prev;
        const next = { ...prev };
        delete next[backendId];
        return next;
      });
      try {
        const res = await api<{ models?: ModelInfo[] }>(
          "/models?" + new URLSearchParams({ cwd: cwdHint, backend: backendId, refresh: String(force) }),
        );
        setCache((prev) => ({ ...prev, [backendId]: res.models || [] }));
        if (force) {
          const nextModels = res.models || [];
          if ((useStore.getState().current?.backend || "pi") === backendId) {
            useStore.setState({ models: nextModels, modelsBackend: backendId });
          }
          const teamModels = useTeamStore.getState().modelsByBackend;
          if (backendId in teamModels) {
            useTeamStore.setState({
              modelsByBackend: { ...teamModels, [backendId]: nextModels },
            });
          }
        }
      } catch (e) {
        loadedRef.current.delete(backendId);
        const msg = (e as Error).message || "加载失败";
        setErrorMap((prev) => ({ ...prev, [backendId]: msg }));
        toast("获取模型列表失败：" + msg, "error");
      } finally {
        setLoadingMap((prev) => ({ ...prev, [backendId]: false }));
      }
    },
    [cwdHint, toast],
  );

  useEffect(() => {
    void fetchModels(selectedBackend, false);
  }, [selectedBackend, fetchModels]);

  const models = cache[selectedBackend] || [];
  const loading = !!loadingMap[selectedBackend];
  const err = errorMap[selectedBackend];

  const hiddenList = hiddenModels[selectedBackend] || [];
  const hiddenSet = useMemo(() => new Set(hiddenList), [hiddenList]);

  const visibleCount = useMemo(
    () => models.reduce((acc, m) => acc + (hiddenSet.has(modelVisibilityKey(m.provider, m.id)) ? 0 : 1), 0),
    [models, hiddenSet],
  );

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const map = new Map<string, ModelInfo[]>();
    for (const m of models) {
      if (q) {
        const hay = `${m.provider} ${m.id} ${m.name || ""}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      if (!map.has(m.provider)) map.set(m.provider, []);
      map.get(m.provider)!.push(m);
    }
    return [...map];
  }, [models, query]);

  const filteredKeys = useMemo(
    () => groups.flatMap(([provider, arr]) => arr.map((m) => modelVisibilityKey(provider, m.id))),
    [groups],
  );

  const toggleModel = (key: string) => {
    const next = new Set(hiddenSet);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setHiddenModelsForBackend(selectedBackend, [...next]);
  };

  const setKeysVisible = (keys: string[], visible: boolean) => {
    const next = new Set(hiddenSet);
    for (const k of keys) {
      if (visible) next.delete(k);
      else next.add(k);
    }
    setHiddenModelsForBackend(selectedBackend, [...next]);
  };

  const selectedBackendInfo = backendList.find((b) => b.id === selectedBackend);

  return (
    <section className="settings-sec">
      <div className="settings-sec-title flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5">
          <Layers size={14} style={{ color: "var(--color-accent)" }} />
          <span>模型显示设置</span>
        </span>
        <button
          type="button"
          className="btn-ghost text-[12px] py-1 px-2"
          disabled={loading}
          onClick={() => void fetchModels(selectedBackend, true)}
        >
          <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
          <span>刷新列表</span>
        </button>
      </div>
      <div className="settings-sec-desc">
        勾选各 CLI 引擎中希望在对话模型选择器里展示的模型；取消勾选的模型会被隐藏（已在使用中的历史会话不受影响），改动实时生效。
      </div>

      {/* CLI 引擎切换标签 */}
      <div className="mv-backend-tabs" role="tablist" aria-label="选择 CLI 引擎">
        {backendList.map((b) => {
          const active = b.id === selectedBackend;
          const bHiddenCount = (hiddenModels[b.id] || []).length;
          const bModels = cache[b.id];
          const bVisibleCount = bModels
            ? bModels.filter((m) => !(hiddenModels[b.id] || []).includes(modelVisibilityKey(m.provider, m.id))).length
            : null;
          return (
            <button
              key={b.id}
              type="button"
              role="tab"
              aria-selected={active}
              className={"mv-backend-tab" + (active ? " on" : "")}
              onClick={() => {
                setSelectedBackend(b.id);
                setQuery("");
              }}
            >
              <span className="wb-tag">{b.shortName || b.id}</span>
              <span className="truncate">{b.name}</span>
              {bModels ? (
                <span className="mv-tab-count" title={`已展示 ${bVisibleCount} / 共 ${bModels.length} 个模型`}>
                  {bVisibleCount}/{bModels.length}
                </span>
              ) : bHiddenCount > 0 ? (
                <span className="mv-tab-count" title={`已隐藏 ${bHiddenCount} 个模型`}>
                  -{bHiddenCount}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {/* 搜索与批量操作栏 */}
      <div className="mv-toolbar">
        <div className="mv-search">
          <Search size={12} className="text-fg-3 shrink-0" />
          <input
            value={query}
            placeholder={`搜索 ${selectedBackendInfo?.name || selectedBackend} 的模型或提供商`}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button
              type="button"
              className="icon-btn"
              title="清除搜索"
              onClick={() => setQuery("")}
            >
              <X size={12} />
            </button>
          )}
        </div>
        <div className="mv-bulk-acts">
          <button
            type="button"
            className="btn-ghost text-[11.5px] py-1 px-2"
            disabled={loading || filteredKeys.length === 0}
            onClick={() => setKeysVisible(filteredKeys, true)}
          >
            {query.trim() ? "全选匹配" : "全选"}
          </button>
          <button
            type="button"
            className="btn-ghost text-[11.5px] py-1 px-2"
            disabled={loading || filteredKeys.length === 0}
            onClick={() => setKeysVisible(filteredKeys, false)}
          >
            {query.trim() ? "取消匹配" : "全不选"}
          </button>
        </div>
      </div>

      {/* 统计提示 */}
      {!loading && models.length > 0 && (
        <div className="mv-summary">
          <span>
            当前 CLI：<strong>{selectedBackendInfo?.name || selectedBackend}</strong>
          </span>
          <span>
            已展示 <strong>{visibleCount}</strong> / {models.length} 个模型
            {models.length - visibleCount > 0 ? `（已隐藏 ${models.length - visibleCount} 个）` : ""}
          </span>
        </div>
      )}

      {/* 模型列表 */}
      {loading && models.length === 0 ? (
        <div className="mv-empty">
          <Loader2 size={15} className="animate-spin inline mr-1.5" />
          <span>正在加载 {selectedBackendInfo?.name || selectedBackend} 的模型列表</span>
        </div>
      ) : err && models.length === 0 ? (
        <div className="mv-empty text-rose-400">
          加载失败：{err}
        </div>
      ) : models.length === 0 ? (
        <div className="mv-empty">
          暂未获取到该 CLI 的模型列表，请确认 CLI 已安装并可用，或点击右上角「刷新列表」。
        </div>
      ) : groups.length === 0 ? (
        <div className="mv-empty">没有匹配「{query}」的模型</div>
      ) : (
        <div className="mv-groups">
          {groups.map(([provider, arr]) => {
            const pKeys = arr.map((m) => modelVisibilityKey(provider, m.id));
            const pVisible = pKeys.filter((k) => !hiddenSet.has(k)).length;
            const allChecked = pVisible === pKeys.length;
            return (
              <div key={provider} className="mv-group-card">
                <div className="mv-group-head">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="mv-group-name truncate">{provider}</span>
                    <span className="mv-group-count">
                      {pVisible}/{arr.length}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="mv-group-toggle"
                    onClick={() => setKeysVisible(pKeys, !allChecked)}
                  >
                    {allChecked ? "取消本组" : "全选本组"}
                  </button>
                </div>
                <div className="mv-list">
                  {arr.map((m) => {
                    const k = modelVisibilityKey(provider, m.id);
                    const checked = !hiddenSet.has(k);
                    const win = fmtWin(m.contextWindow);
                    const showId = m.name && m.name !== m.id;
                    return (
                      <button
                        type="button"
                        key={k}
                        role="checkbox"
                        aria-checked={checked}
                        className={"mv-item" + (checked ? "" : " muted")}
                        title={`${provider}/${m.id}`}
                        onClick={() => toggleModel(k)}
                      >
                        <span className={"mv-checkbox" + (checked ? " on" : "")} aria-hidden>
                          {checked && <Check size={11} strokeWidth={2.8} />}
                        </span>
                        <span className="mv-item-main">
                          <span className="mv-item-name">{m.name || m.id}</span>
                          {showId && <span className="mv-item-id">{m.id}</span>}
                        </span>
                        {win && <span className="mv-item-tag">{win}</span>}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

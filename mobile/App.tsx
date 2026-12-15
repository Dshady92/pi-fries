import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Animated,
  Easing,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  Vibration,
  View,
} from "react-native";

/* ---------------- 类型 ---------------- */
type Session = {
  id: string;
  file: string;
  cwd: string;
  title?: string;
  name?: string;
  running?: boolean;
  updatedAt?: string;
};
type Msg = { role: string; content: any; usage?: any };
type Cfg = { base: string; token: string };
type UiReq = {
  id: string;
  file: string;
  src: string;
  cwd: string;
  method: string;
  title?: string;
  message?: string;
  options?: string[];
};
type BannerNotice = {
  text: string;
  kind: "approval" | "done";
  file?: string;
};

const DEFAULT_BASE = "http://127.0.0.1:7788";
const DIALOGS = new Set(["select", "confirm", "input", "editor"]);

/* ---------------- 工具 ---------------- */
const bslash = String.fromCharCode(92);
const toSlash = (p: string) => String(p || "").split(bslash).join("/");
const normCwd = (p: string) => toSlash(p).replace(/\/+$/, "").toLowerCase();
const lc = (s: string) => String(s || "").toLowerCase();
const stripAnsi = (s: string) => String(s || "").replace(/\x1b\[[0-9;]*m/g, "");

function textOf(content: any): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((c: any) => c && c.type === "text")
    .map((c: any) => c.text || "")
    .join("");
}

function toolCallsOf(content: any): any[] {
  if (!Array.isArray(content)) return [];
  return content.filter((c: any) => c && c.type === "toolCall");
}

function brief(s: Session) {
  return s.title || s.name || (s.id || "").slice(0, 8);
}

function projectOf(s: Session) {
  const p = toSlash(s.cwd || "");
  const parts = p.split("/").filter(Boolean);
  return parts[parts.length - 1] || p;
}

/* ---------------- 聊天动效 ---------------- */
function useReduceMotion() {
  const [reduced, setReduced] = useState(true);
  useEffect(() => {
    let pending = true;
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", (value) => {
      pending = false;
      setReduced(value);
    });
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      if (pending) setReduced(value);
    }, () => {});
    return () => {
      pending = false;
      subscription.remove();
    };
  }, []);
  return reduced;
}

function GenerationStatus({ reduced }: { reduced: boolean }) {
  const [phase] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (reduced) return;
    phase.setValue(0);
    const wave = Animated.loop(Animated.timing(phase, {
      toValue: 1400,
      duration: 1400,
      easing: Easing.linear,
      useNativeDriver: true,
      isInteraction: false,
    }));
    wave.start();
    return () => wave.stop();
  }, [phase, reduced]);

  return (
    <View style={s.status} accessibilityLiveRegion="polite">
      <View style={s.grid}>
        {Array.from({ length: 9 }, (_, i) => {
          const delay = 400 - (Math.floor(i / 3) + i % 3) * 100;
          const inputRange = [delay, delay + 350, delay + 700];
          const opacity = phase.interpolate({ inputRange, outputRange: [.35, 1, .35], extrapolate: "clamp" });
          const scale = phase.interpolate({ inputRange, outputRange: [.72, 1, .72], extrapolate: "clamp" });
          return <Animated.View key={i} style={[s.pixel, !reduced && { opacity, transform: [{ scale }] }]} />;
        })}
      </View>
      <Text style={s.statusText}>正在生成</Text>
    </View>
  );
}

function SendButton({ ready, onSend, reduced }: { ready: boolean; onSend: () => void; reduced: boolean }) {
  const [scale] = useState(() => new Animated.Value(ready ? 1 : .92));
  useEffect(() => {
    if (reduced) return;
    const spring = Animated.spring(scale, {
      toValue: ready ? 1 : .92,
      damping: 16,
      stiffness: 300,
      useNativeDriver: true,
    });
    spring.start();
    return () => spring.stop();
  }, [ready, reduced, scale]);

  return (
    <Pressable accessibilityRole="button" disabled={!ready} onPress={onSend}>
      {({ pressed }) => (
        <Animated.View style={[
          s.primary, s.send, { opacity: !ready ? .45 : pressed ? .75 : 1 },
          !reduced && { transform: [{ scale }] },
        ]}>
          <Text style={s.primaryText}>发送</Text>
        </Animated.View>
      )}
    </Pressable>
  );
}

/* ---------------- 主组件 ---------------- */
export default function App() {
  const reduced = useReduceMotion();
  const [cfg, setCfg] = useState<Cfg | null>(null);
  const [base, setBase] = useState(DEFAULT_BASE);
  const [token, setToken] = useState("");
  const [sessions, setSessions] = useState<Session[]>([]);
  const [cur, setCur] = useState<Session | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(false);
  const [uiReqs, setUiReqs] = useState<UiReq[]>([]);
  const [doneFiles, setDoneFiles] = useState<string[]>([]);
  const [banner, setBanner] = useState<BannerNotice | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const curFileRef = useRef<string>("");
  const curCwdRef = useRef<string>("");
  const sessionsRef = useRef<Session[]>([]);
  const streaming = useRef<{ text: string } | null>(null);
  const bannerTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  sessionsRef.current = sessions;
  curFileRef.current = cur ? lc(cur.file) : "";
  curCwdRef.current = cur ? cur.cwd : "";

  const showBanner = useCallback((notice: BannerNotice) => {
    setBanner(notice);
    if (bannerTimer.current) clearTimeout(bannerTimer.current);
    bannerTimer.current = setTimeout(() => setBanner(null), 5000);
  }, []);

  /* ---------- API ---------- */
  const api = useCallback(
    async (path: string, body?: any) => {
      if (!cfg) throw new Error("未配置");
      const res = await fetch(`${cfg.base}/api${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          "content-type": "application/json",
          "X-Pi-Desk-Token": cfg.token,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      let data: any = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = { raw: text };
      }
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      return data;
    },
    [cfg]
  );

  /* ---------- 会话列表 + 待处理事项 ---------- */
  const loadSessions = useCallback(async () => {
    setErr("");
    try {
      const [d, att] = await Promise.all([
        api("/sessions"),
        api("/attention").catch(() => ({ uiReqs: [] })),
      ]);
      setSessions(Array.isArray(d?.sessions) ? d.sessions : []);
      if (Array.isArray(att?.uiReqs)) {
        const hydrated: UiReq[] = att.uiReqs
          .filter((x: any) => x && x.id && x.file)
          .map((x: any) => ({
            id: String(x.id),
            file: lc(String(x.file)),
            src: String(x.file),
            cwd: String(x.cwd || ""),
            method: String(x.method || "confirm"),
            title: x.title ? String(x.title) : undefined,
            message: x.message ? String(x.message) : undefined,
            options: Array.isArray(x.options) ? x.options.map(String) : undefined,
          }));
        setUiReqs(hydrated);
      }
    } catch (e: any) {
      setErr(String(e.message || e));
    }
  }, [api]);

  useEffect(() => {
    if (cfg) {
      void loadSessions();
    }
  }, [cfg, loadSessions]);

  /* ---------- 打开会话 ---------- */
  const openSession = useCallback(
    async (sess: Session) => {
      const fl = lc(sess.file);
      setCur(sess);
      setMsgs([]);
      setLoading(true);
      setBusy(!!sess.running);
      setDoneFiles((prev) => prev.filter((x) => x !== fl));
      curFileRef.current = fl;
      curCwdRef.current = sess.cwd;
      try {
        const o = await api("/open", { file: sess.file });
        if (Array.isArray(o?.messages)) {
          setMsgs(o.messages);
          setBusy(!!o.running);
        } else {
          const m = await api("/messages", { cwd: sess.cwd, limit: 60 });
          setMsgs(Array.isArray(m?.messages) ? m.messages : []);
        }
      } catch (e: any) {
        setErr(String(e.message || e));
      } finally {
        setLoading(false);
      }
    },
    [api]
  );

  /* ---------- 手机端直接审批权限请求 ---------- */
  const answerUi = useCallback(
    async (req: UiReq, payload: Record<string, unknown>) => {
      setUiReqs((prev) => prev.filter((x) => x.id !== req.id));
      try {
        await api("/ui", {
          cwd: req.cwd,
          file: req.src,
          payload: { type: "extension_ui_response", id: req.id, ...payload },
        });
      } catch (e: any) {
        setErr("回复确认失败：" + String(e.message || e));
      }
    },
    [api]
  );

  /* ---------- 全局 WebSocket ---------- */
  useEffect(() => {
    if (!cfg) return;
    const url = cfg.base.replace(/^http/, "ws") + `/ws?token=${encodeURIComponent(cfg.token)}`;
    const ws = new WebSocket(url);
    wsRef.current = ws;
    ws.onmessage = (ev) => {
      let v: any = null;
      try {
        v = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (!v || !v.type) return;

      const evFile = v.file ? lc(String(v.file)) : "";

      // 1. 全局审批与注意力事件（任何会话都接收）
      if (v.type === "extension_ui_request" && DIALOGS.has(String(v.method || "")) && v.id) {
        const item: UiReq = {
          id: String(v.id),
          file: evFile,
          src: String(v.file || ""),
          cwd: String(v.cwd || ""),
          method: String(v.method),
          title: v.title ? String(v.title) : undefined,
          message: v.message ? String(v.message) : undefined,
          options: Array.isArray(v.options) ? v.options.map(String) : undefined,
        };
        setUiReqs((prev) => (prev.some((x) => x.id === item.id) ? prev : [...prev, item]));
        Vibration.vibrate([0, 120, 80, 120]);
        showBanner({
          kind: "approval",
          text: `等待你确认：${stripAnsi(item.title || item.method)}`,
          file: item.src,
        });
        return;
      }

      if (v.type === "extension_ui_resolved" && v.id) {
        setUiReqs((prev) => prev.filter((x) => x.id !== String(v.id)));
        return;
      }

      if (evFile && (v.type === "agent_start" || v.type === "agent_settled" || (v.type === "agent_end" && !v.willRetry))) {
        const isStart = v.type === "agent_start";
        setSessions((prev) => prev.map((x) => (lc(x.file) === evFile ? { ...x, running: isStart } : x)));
        if (!isStart) {
          setUiReqs((prev) => prev.filter((x) => x.file !== evFile));
          if (curFileRef.current !== evFile) {
            setDoneFiles((prev) => (prev.includes(evFile) ? prev : [evFile, ...prev]));
            const target = sessionsRef.current.find((x) => lc(x.file) === evFile);
            Vibration.vibrate(100);
            showBanner({
              kind: "done",
              text: `已完成：${target ? brief(target) : "后台会话"}`,
              file: target?.file || String(v.file || ""),
            });
          }
        }
      }

      // 2. 当前打开会话的流式对话事件
      const matchesCurrent =
        (evFile && curFileRef.current && evFile === curFileRef.current) ||
        (!evFile && v.cwd && curCwdRef.current && normCwd(v.cwd) === normCwd(curCwdRef.current));
      if (!matchesCurrent) return;

      switch (v.type) {
        case "agent_start":
          setBusy(true);
          break;
        case "message_start": {
          const m = v.message;
          if (m && m.role === "assistant") {
            streaming.current = { text: "" };
            setBusy(true);
            setMsgs((prev) => [...prev, { role: "assistant", content: [] }]);
          }
          break;
        }
        case "message_update":
        case "text_delta": {
          const d = v.delta || v.assistantMessageEvent?.delta || "";
          if (!d) break;
          streaming.current = { text: (streaming.current?.text || "") + d };
          setMsgs((prev) => {
            const copy = prev.slice();
            const last = copy[copy.length - 1];
            if (last && last.role === "assistant") {
              copy[copy.length - 1] = { role: "assistant", content: [{ type: "text", text: streaming.current!.text }] };
            }
            return copy;
          });
          break;
        }
        case "tool_execution_start": {
          const name = v.toolName || "tool";
          setMsgs((prev) => [...prev, { role: "tool", content: [{ type: "text", text: `▸ ${name}` }] }]);
          break;
        }
        case "tool_execution_end": {
          const name = v.toolName || "tool";
          const ms = v.durationMs;
          setMsgs((prev) => [
            ...prev,
            { role: "tool", content: [{ type: "text", text: `✓ ${name}${ms ? ` · ${Math.round(ms)}ms` : ""}` }] },
          ]);
          break;
        }
        case "agent_settled":
        case "agent_end":
          if (!v.willRetry) {
            streaming.current = null;
            setBusy(false);
          }
          break;
      }
    };
    ws.onerror = () => setErr("WebSocket 连接失败");
    return () => {
      try {
        ws.close();
      } catch {}
    };
  }, [cfg, showBanner]);

  /* ---------- 发送 ---------- */
  const send = useCallback(async () => {
    const text = input.trim();
    if (!text || !cur || busy) return;
    setInput("");
    setMsgs((prev) => [...prev, { role: "user", content: text }]);
    setBusy(true);
    try {
      await api("/prompt", { cwd: cur.cwd, file: cur.file, text });
      void loadSessions();
    } catch (e: any) {
      setErr(String(e.message || e));
      setBusy(false);
    }
  }, [api, input, cur, busy, loadSessions]);

  const abort = useCallback(async () => {
    if (!cur) return;
    try {
      await api("/abort", { cwd: cur.cwd, file: cur.file });
    } catch {}
    setBusy(false);
  }, [api, cur]);

  const doneSet = useMemo(() => new Set(doneFiles), [doneFiles]);
  const waitFileSet = useMemo(() => new Set(uiReqs.map((r) => r.file)), [uiReqs]);

  const renderAttentionCards = () => {
    if (uiReqs.length === 0) return null;
    return (
      <View style={s.attWrap}>
        <Text style={s.attHead}>待你确认 ({uiReqs.length})</Text>
        {uiReqs.map((req) => {
          const owner = sessions.find((x) => lc(x.file) === req.file);
          const title = stripAnsi(req.title || "") || (req.method === "confirm" ? "需要确认" : "请选择操作");
          const msg = req.message ? stripAnsi(req.message) : "";
          return (
            <View key={req.id} style={s.attCard}>
              <Text style={s.attTitle}>{title}</Text>
              {owner ? <Text style={s.attSub}>{brief(owner)}</Text> : null}
              {msg ? (
                <Text style={s.attMsg} numberOfLines={3}>
                  {msg}
                </Text>
              ) : null}
              <View style={s.attActs}>
                {req.method === "confirm" && (
                  <>
                    <Pressable style={[s.attBtn, s.attBtnOk]} onPress={() => void answerUi(req, { confirmed: true })}>
                      <Text style={s.attBtnOkText}>确认</Text>
                    </Pressable>
                    <Pressable style={s.attBtn} onPress={() => void answerUi(req, { confirmed: false })}>
                      <Text style={s.attBtnText}>否</Text>
                    </Pressable>
                  </>
                )}
                {req.method === "select" &&
                  (req.options || []).slice(0, 4).map((opt, idx) => (
                    <Pressable
                      key={idx}
                      style={[s.attBtn, /allow|允许/i.test(opt) ? s.attBtnOk : null]}
                      onPress={() => void answerUi(req, { value: opt })}
                    >
                      <Text style={/allow|允许/i.test(opt) ? s.attBtnOkText : s.attBtnText} numberOfLines={1}>
                        {stripAnsi(opt)}
                      </Text>
                    </Pressable>
                  ))}
                <Pressable style={[s.attBtn, s.attBtnDanger]} onPress={() => void answerUi(req, { cancelled: true })}>
                  <Text style={s.attBtnDangerText}>取消</Text>
                </Pressable>
              </View>
            </View>
          );
        })}
      </View>
    );
  };

  const renderBanner = () => {
    if (!banner) return null;
    return (
      <Pressable
        style={[s.banner, banner.kind === "approval" ? s.bannerApproval : s.bannerDone]}
        onPress={() => {
          const target = banner.file ? sessions.find((x) => lc(x.file) === lc(banner.file!)) : null;
          setBanner(null);
          if (target) void openSession(target);
        }}
      >
        <Text style={s.bannerText} numberOfLines={1}>
          {banner.text}
        </Text>
      </Pressable>
    );
  };

  /* ---------------- 配置页 ---------------- */
  if (!cfg) {
    return (
      <View style={[s.root, s.center]}>
        <StatusBar style="light" />
        <Text style={s.h1}>Fries Mobile</Text>
        <Text style={s.hint}>填写服务器地址与配对 token</Text>
        <TextInput
          style={s.input}
          value={base}
          onChangeText={setBase}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="http://192.168.1.100:7788"
          placeholderTextColor="#555"
        />
        <TextInput
          style={s.input}
          value={token}
          onChangeText={setToken}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="token"
          placeholderTextColor="#555"
        />
        <Pressable
          style={s.primary}
          onPress={() => {
            setErr("");
            setCfg({ base: base.replace(/\/+$/, ""), token: token.trim() });
          }}
        >
          <Text style={s.primaryText}>连接</Text>
        </Pressable>
        {!!err && <Text style={s.err}>{err}</Text>}
      </View>
    );
  }

  /* ---------------- 会话列表 ---------------- */
  if (!cur) {
    return (
      <View style={s.root}>
        <StatusBar style="light" />
        <View style={s.top}>
          <Text style={[s.h1, { flex: 1, paddingVertical: 6 }]}>
            会话{uiReqs.length + doneFiles.length > 0 ? ` · ${uiReqs.length + doneFiles.length} 待处理` : ""}
          </Text>
          <Pressable onPress={() => void loadSessions()} style={s.iconBtn}>
            <Text style={s.iconText}>刷新</Text>
          </Pressable>
        </View>
        {renderBanner()}
        {renderAttentionCards()}
        {!!err && <Text style={s.err}>{err}</Text>}
        <FlatList
          data={sessions}
          keyExtractor={(it) => it.file}
          onRefresh={() => void loadSessions()}
          refreshing={loading}
          ListEmptyComponent={<Text style={s.hint}>点刷新加载会话</Text>}
          renderItem={({ item }) => {
            const fl = lc(item.file);
            const waiting = waitFileSet.has(fl);
            const isDone = doneSet.has(fl);
            return (
              <Pressable style={s.row} onPress={() => void openSession(item)}>
                <View style={{ flex: 1 }}>
                  <Text style={s.rowTitle} numberOfLines={1}>
                    {brief(item)}
                  </Text>
                  <Text style={s.rowSub} numberOfLines={1}>
                    {projectOf(item)}
                  </Text>
                </View>
                {waiting ? (
                  <View style={s.waitBadge}>
                    <Text style={s.waitBadgeText}>待确认</Text>
                  </View>
                ) : item.running ? (
                  <View style={s.dot} />
                ) : isDone ? (
                  <View style={s.doneDot} />
                ) : null}
              </Pressable>
            );
          }}
        />
      </View>
    );
  }

  /* ---------------- 聊天页 ---------------- */
  return (
    <KeyboardAvoidingView style={s.root} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <StatusBar style="light" />
      <View style={s.top}>
        <Pressable onPress={() => setCur(null)} style={s.iconBtn}>
          <Text style={s.iconText}>‹ 返回</Text>
        </Pressable>
        <Text style={s.topTitle} numberOfLines={1}>
          {brief(cur)}
        </Text>
        {busy ? (
          <Pressable onPress={() => void abort()} style={s.iconBtn}>
            <Text style={[s.iconText, { color: "#f87171" }]}>停止</Text>
          </Pressable>
        ) : (
          <View style={{ width: 68 }} />
        )}
      </View>
      {renderBanner()}
      {renderAttentionCards()}
      {!!err && <Text style={s.err}>{err}</Text>}

      <ScrollView style={s.chat} contentContainerStyle={{ padding: 12, paddingBottom: 24 }}>
        {loading && <ActivityIndicator color="#3b82f6" />}
        {msgs.map((m, i) => {
          const tool = m.role === "tool" || m.role === "toolResult";
          if (tool)
            return (
              <Text key={i} style={s.toolLine} numberOfLines={1}>
                {textOf(m.content)}
              </Text>
            );
          const isUser = m.role === "user";
          const body = textOf(m.content);
          const calls = toolCallsOf(m.content);
          return (
            <View key={i} style={isUser ? s.userWrap : s.asWrap}>
              <Text style={s.role}>{isUser ? "你" : "助手"}</Text>
              {!!body && <Text style={isUser ? s.userText : s.asText}>{body}</Text>}
              {calls.map((c: any, k: number) => (
                <Text key={k} style={s.toolLine} numberOfLines={1}>
                  ▸ {c.name}
                </Text>
              ))}
            </View>
          );
        })}
        {busy && <GenerationStatus reduced={reduced} />}
      </ScrollView>

      <View style={s.composer}>
        <TextInput
          style={s.composerInput}
          value={input}
          onChangeText={setInput}
          placeholder="发消息"
          placeholderTextColor="#555"
          multiline
        />
        <SendButton ready={!busy && !!input.trim()} onSend={send} reduced={reduced} />
      </View>
    </KeyboardAvoidingView>
  );
}

/* ---------------- 样式 ---------------- */
const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#000" },
  center: { justifyContent: "center", padding: 24 },
  h1: { color: "#f1f3f7", fontSize: 20, fontWeight: "700", paddingHorizontal: 14 },
  hint: { color: "#6b7280", fontSize: 13, paddingHorizontal: 16, paddingBottom: 8 },
  input: {
    color: "#f1f3f7",
    backgroundColor: "#111214",
    borderColor: "#ffffff22",
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
    marginHorizontal: 16,
    marginBottom: 10,
  },
  primary: {
    backgroundColor: "#3b82f6",
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    margin: 16,
    alignItems: "center",
  },
  primaryText: { color: "#fff", fontWeight: "700" },
  err: { color: "#f87171", paddingHorizontal: 16, paddingVertical: 6, fontSize: 12 },
  top: {
    flexDirection: "row",
    alignItems: "center",
    paddingTop: 44,
    paddingBottom: 8,
    paddingHorizontal: 8,
    borderBottomWidth: 1,
    borderBottomColor: "#ffffff14",
  },
  topTitle: { flex: 1, color: "#f1f3f7", fontWeight: "600", textAlign: "center" },
  iconBtn: { paddingHorizontal: 10, paddingVertical: 6, width: 68 },
  iconText: { color: "#a3abb8", fontSize: 13 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#ffffff0d",
  },
  rowTitle: { color: "#f1f3f7", fontSize: 14 },
  rowSub: { color: "#6b7280", fontSize: 11, marginTop: 2 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: "#4ade80" },
  doneDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: "#60a5fa" },
  waitBadge: {
    backgroundColor: "#f59e0b2e",
    borderColor: "#f59e0b88",
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  waitBadgeText: { color: "#fbbf24", fontSize: 11, fontWeight: "600" },
  banner: {
    marginHorizontal: 12,
    marginTop: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
  },
  bannerApproval: { backgroundColor: "#f59e0b22", borderColor: "#f59e0b66" },
  bannerDone: { backgroundColor: "#10b98122", borderColor: "#10b98155" },
  bannerText: { color: "#f3f4f6", fontSize: 12.5, fontWeight: "600" },
  attWrap: {
    marginHorizontal: 12,
    marginTop: 8,
    padding: 10,
    borderRadius: 12,
    backgroundColor: "#1a1408",
    borderWidth: 1,
    borderColor: "#f59e0b55",
  },
  attHead: { color: "#fbbf24", fontSize: 12, fontWeight: "700", marginBottom: 6 },
  attCard: {
    padding: 9,
    borderRadius: 9,
    backgroundColor: "#111214",
    borderWidth: 1,
    borderColor: "#ffffff18",
    marginTop: 6,
  },
  attTitle: { color: "#f3f4f6", fontSize: 13, fontWeight: "600" },
  attSub: { color: "#9ca3af", fontSize: 11, marginTop: 2 },
  attMsg: { color: "#d1d5db", fontSize: 11.5, marginTop: 4, lineHeight: 16 },
  attActs: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 8 },
  attBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: "#ffffff24",
    backgroundColor: "#1f242d",
  },
  attBtnOk: { borderColor: "#10b98188", backgroundColor: "#10b9812a" },
  attBtnDanger: { borderColor: "#f43f5e66", backgroundColor: "#f43f5e20" },
  attBtnText: { color: "#e5e7eb", fontSize: 12, fontWeight: "600" },
  attBtnOkText: { color: "#34d399", fontSize: 12, fontWeight: "700" },
  attBtnDangerText: { color: "#fda4af", fontSize: 12, fontWeight: "600" },
  chat: { flex: 1 },
  userWrap: { alignItems: "flex-end", marginBottom: 14 },
  asWrap: { alignItems: "flex-start", marginBottom: 14 },
  role: { color: "#6b7280", fontSize: 10, marginBottom: 3 },
  userText: {
    color: "#f1f3f7",
    backgroundColor: "#1f2937",
    padding: 10,
    borderRadius: 12,
    maxWidth: "88%",
    fontSize: 14,
  },
  asText: { color: "#e5e7eb", fontSize: 14, lineHeight: 21 },
  toolLine: {
    color: "#6b7280",
    fontSize: 11,
    fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
    marginBottom: 6,
  },
  status: { flexDirection: "row", alignItems: "center", gap: 8, padding: 8 },
  statusText: { color: "#a1a9b8", fontSize: 13 },
  grid: { flexDirection: "row", flexWrap: "wrap", width: 16, gap: 2 },
  pixel: { width: 4, height: 4, borderRadius: 1, backgroundColor: "#60a5fa" },
  send: { margin: 0, marginLeft: 8, marginBottom: 8, minHeight: 44, justifyContent: "center" },
  composer: {
    flexDirection: "row",
    alignItems: "flex-end",
    borderTopWidth: 1,
    borderTopColor: "#ffffff14",
    paddingHorizontal: 8,
    paddingTop: 8,
  },
  composerInput: {
    flex: 1,
    color: "#f1f3f7",
    backgroundColor: "#111214",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    maxHeight: 120,
    marginBottom: 8,
  },
});

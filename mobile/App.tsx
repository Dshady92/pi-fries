import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

/* ---------------- 类型 ---------------- */
type Session = { id: string; file: string; cwd: string; title?: string; name?: string; running?: boolean; updatedAt?: string };
type Msg = { role: string; content: any; usage?: any };
type Cfg = { base: string; token: string };

const DEFAULT_BASE = "http://127.0.0.1:7788";

/* ---------------- 工具 ---------------- */
const bslash = String.fromCharCode(92);
const toSlash = (p: string) => String(p || "").split(bslash).join("/");
const normCwd = (p: string) => toSlash(p).replace(/\/+$/, "").toLowerCase();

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

/* ---------------- 主组件 ---------------- */
export default function App() {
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
  const wsRef = useRef<WebSocket | null>(null);
  const curCwd = useRef<string>("");
  const streaming = useRef<{ text: string } | null>(null);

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

  /* ---------- 会话列表 ---------- */
  const loadSessions = useCallback(async () => {
    setErr("");
    try {
      const d = await api("/sessions");
      setSessions(Array.isArray(d?.sessions) ? d.sessions : []);
    } catch (e: any) {
      setErr(String(e.message || e));
    }
  }, [api]);

  /* ---------- 打开会话 ---------- */
  const openSession = useCallback(
    async (s: Session) => {
      setCur(s);
      setMsgs([]);
      setLoading(true);
      curCwd.current = s.cwd;
      try {
        const o = await api("/open", { file: s.file });
        const m = await api("/messages", { cwd: s.cwd, limit: 60 });
        const list: Msg[] = Array.isArray(m?.messages) ? m.messages : [];
        setMsgs(list);
      } catch (e: any) {
        setErr(String(e.message || e));
      } finally {
        setLoading(false);
      }
    },
    [api]
  );

  /* ---------- WebSocket ---------- */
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
      if (v.cwd && curCwd.current && normCwd(v.cwd) !== normCwd(curCwd.current)) return;
      switch (v.type) {
        case "message_start": {
          const m = v.message;
          if (m && m.role === "assistant") {
            streaming.current = { text: "" };
            setBusy(true);
            setMsgs((prev) => [...prev, { role: "assistant", content: [] }]);
          }
          break;
        }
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
          streaming.current = null;
          setBusy(false);
          break;
      }
    };
    ws.onerror = () => setErr("WebSocket 连接失败");
    return () => {
      try {
        ws.close();
      } catch {}
    };
  }, [cfg]);

  /* ---------- 发送 ---------- */
  const send = useCallback(async () => {
    const text = input.trim();
    if (!text || !cur || busy) return;
    setInput("");
    setMsgs((prev) => [...prev, { role: "user", content: text }]);
    setBusy(true);
    try {
      await api("/prompt", { cwd: cur.cwd, text });
      loadSessions();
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

  /* ---------------- 配置页 ---------------- */
  if (!cfg) {
    return (
      <View style={[s.root, s.center]}>
        <StatusBar style="light" />
        <Text style={s.h1}>Pi Desk</Text>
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
          <Text style={s.h1}>会话</Text>
          <Pressable onPress={loadSessions} style={s.iconBtn}>
            <Text style={s.iconText}>刷新</Text>
          </Pressable>
        </View>
        {!!err && <Text style={s.err}>{err}</Text>}
        <FlatList
          data={sessions}
          keyExtractor={(it) => it.file}
          onRefresh={loadSessions}
          refreshing={loading}
          ListEmptyComponent={<Text style={s.hint}>点刷新加载会话</Text>}
          renderItem={({ item }) => (
            <Pressable style={s.row} onPress={() => openSession(item)}>
              <View style={{ flex: 1 }}>
                <Text style={s.rowTitle} numberOfLines={1}>
                  {brief(item)}
                </Text>
                <Text style={s.rowSub} numberOfLines={1}>
                  {projectOf(item)}
                </Text>
              </View>
              {item.running ? <View style={s.dot} /> : null}
            </Pressable>
          )}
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
          <Pressable onPress={abort} style={s.iconBtn}>
            <Text style={[s.iconText, { color: "#f87171" }]}>停止</Text>
          </Pressable>
        ) : (
          <View style={{ width: 48 }} />
        )}
      </View>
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
        {busy && <Text style={s.hint}>正在生成…</Text>}
      </ScrollView>

      <View style={s.composer}>
        <TextInput
          style={s.composerInput}
          value={input}
          onChangeText={setInput}
          placeholder="发消息…"
          placeholderTextColor="#555"
          multiline
        />
        <Pressable style={s.primary} onPress={send} disabled={busy}>
          <Text style={s.primaryText}>发送</Text>
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

/* ---------------- 样式 ---------------- */
const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#000" },
  center: { justifyContent: "center", padding: 24 },
  h1: { color: "#f1f3f7", fontSize: 22, fontWeight: "700", padding: 16 },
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
  primary: { backgroundColor: "#3b82f6", borderRadius: 10, paddingHorizontal: 16, paddingVertical: 12, margin: 16, alignItems: "center" },
  primaryText: { color: "#fff", fontWeight: "700" },
  err: { color: "#f87171", paddingHorizontal: 16, paddingVertical: 6, fontSize: 12 },
  top: { flexDirection: "row", alignItems: "center", paddingTop: 44, paddingBottom: 8, paddingHorizontal: 8, borderBottomWidth: 1, borderBottomColor: "#ffffff14" },
  topTitle: { flex: 1, color: "#f1f3f7", fontWeight: "600", textAlign: "center" },
  iconBtn: { paddingHorizontal: 10, paddingVertical: 6, width: 68 },
  iconText: { color: "#a3abb8", fontSize: 13 },
  row: { flexDirection: "row", alignItems: "center", paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: "#ffffff0d" },
  rowTitle: { color: "#f1f3f7", fontSize: 14 },
  rowSub: { color: "#6b7280", fontSize: 11, marginTop: 2 },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: "#4ade80" },
  chat: { flex: 1 },
  userWrap: { alignItems: "flex-end", marginBottom: 14 },
  asWrap: { alignItems: "flex-start", marginBottom: 14 },
  role: { color: "#6b7280", fontSize: 10, marginBottom: 3 },
  userText: { color: "#f1f3f7", backgroundColor: "#1f2937", padding: 10, borderRadius: 12, maxWidth: "88%", fontSize: 14 },
  asText: { color: "#e5e7eb", fontSize: 14, lineHeight: 21 },
  toolLine: { color: "#6b7280", fontSize: 11, fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace", marginBottom: 6 },
  composer: { flexDirection: "row", alignItems: "flex-end", borderTopWidth: 1, borderTopColor: "#ffffff14", paddingHorizontal: 8, paddingTop: 8 },
  composerInput: { flex: 1, color: "#f1f3f7", backgroundColor: "#111214", borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, maxHeight: 120, marginBottom: 8 },
});

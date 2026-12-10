import { useEffect, useRef } from "react";
import { THEME_PRESETS, useSettings } from "../settings";
import { useStore } from "../store";

/**
 * 棱镜极光会话背景（受 Obsidian Prism 光学交互美学启发）：
 * 1) 全画幅字符波纹场：低干扰等宽字符云 + 鼠标滑过/点击触发阻尼水波折射（4 色棱镜光谱）；
 * 2) 底部地平线极光（WebGL2 着色器 + Canvas 2D 回退）：随会话状态（空闲 / 运行中 / 待确认 / 报错 / 完成）实时呼吸与色散；
 * 3) 标签页不可见或「精简动效」模式下自动休眠，零后台 GPU 消耗。
 */

const GLYPHS = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

const SPECTRUM_DARK: [number, number, number][] = [
  [66, 133, 244],  // Cobalt
  [155, 114, 203], // Iris
  [234, 67, 53],   // Coral
  [251, 188, 4],   // Amber
];

const SPECTRUM_LIGHT: [number, number, number][] = [
  [37, 99, 235],   // Royal Cobalt
  [124, 58, 237],  // Iris
  [234, 67, 53],   // Coral
  [217, 119, 6],   // Amber
];

interface WaveImpulse {
  x: number;
  y: number;
  born: number;
  amp: number;
  speed: number;
}

function hash2(a: number, b: number): number {
  let h = (a * 374761393 + b * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function vnoise(x: number, y: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = hash2(x0, y0);
  const b = hash2(x0 + 1, y0);
  const c = hash2(x0, y0 + 1);
  const d = hash2(x0 + 1, y0 + 1);
  return a + (b - a) * sx + (c - a + (a - b - c + d) * sx) * sy;
}

function fbm2(x: number, y: number): number {
  return (vnoise(x, y) * 4 + vnoise(x * 2.05 + 7.1, y * 2.05 + 3.4) * 2 + vnoise(x * 4.1 + 13.7, y * 4.1 + 11.2)) / 7;
}

function sampleSpectrum(palette: [number, number, number][], t: number): [number, number, number] {
  const u = ((t % 1) + 1) % 1;
  const scaled = u * palette.length;
  const i0 = Math.floor(scaled) % palette.length;
  const i1 = (i0 + 1) % palette.length;
  const f = scaled - Math.floor(scaled);
  const a = palette[i0];
  const b = palette[i1];
  return [
    Math.round(a[0] + (b[0] - a[0]) * f),
    Math.round(a[1] + (b[1] - a[1]) * f),
    Math.round(a[2] + (b[2] - a[2]) * f),
  ];
}

const VERT_SRC = `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
out vec2 vUv;
void main() {
  vec2 p = POS[gl_VertexID];
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const FRAG_SRC = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform vec2 uRes;
uniform float uTime;
uniform float uDark;
uniform float uStrength;
uniform float uReach;
uniform float uPrism;
uniform float uMood; // 0=normal, 1=decision(amber), 2=error(coral)

vec3 spectrum(float t, float dark) {
  vec3 c0 = mix(vec3(0.145, 0.388, 0.922), vec3(0.259, 0.522, 0.957), dark);
  vec3 c1 = mix(vec3(0.486, 0.227, 0.929), vec3(0.608, 0.447, 0.796), dark);
  vec3 c2 = mix(vec3(0.918, 0.263, 0.208), vec3(0.918, 0.263, 0.208), dark);
  vec3 c3 = mix(vec3(0.851, 0.467, 0.024), vec3(0.984, 0.737, 0.016), dark);
  float u = fract(t) * 4.0;
  float f = fract(u);
  f = f * f * (3.0 - 2.0 * f);
  if (u < 1.0) return mix(c0, c1, f);
  if (u < 2.0) return mix(c1, c2, f);
  if (u < 3.0) return mix(c2, c3, f);
  return mix(c3, c0, f);
}

void main() {
  // vUv.y == 0 at bottom edge, 1 at top of horizon band
  float x = vUv.x;
  float y = vUv.y;

  // Center-weighted horizontal arch
  float cx = (x - 0.5) * 2.0;
  float arch = exp(-cx * cx * 1.15);

  // Multi-wave horizon folds
  float w1 = sin(x * 4.2 + uTime * 0.62) * 0.075;
  float w2 = sin(x * 7.8 - uTime * 0.91 + 1.4) * 0.042;
  float w3 = cos(x * 12.5 + uTime * 1.25 - 0.7) * 0.020;
  float crest = (w1 + w2 + w3) * (0.45 + 0.55 * arch);

  float height = max(0.14, uReach);
  float ny = max(0.0, (y - crest * 0.65) / height);

  // Soft vertical falloff to exact 0 at top of band (no seam)
  float body = exp(-ny * 2.35) * (0.52 + 0.48 * arch);
  float topFade = smoothstep(1.0, 0.74, y);
  float sideFade = smoothstep(0.0, 0.12, x) * smoothstep(1.0, 0.88, x);

  // Optical caustic ribbon sheen
  float caustic = sin(x * 9.5 + y * 5.0 - uTime * 1.15) * 0.5 + 0.5;
  float caustic2 = cos(x * 6.0 - y * 7.5 + uTime * 0.85) * 0.5 + 0.5;
  float ribbon = pow(caustic * caustic2, 1.4) * exp(-ny * 1.65) * uPrism;

  // Chromatic dispersion shift across x + y
  float phase = x * 0.78 + uTime * 0.055 + crest * 1.8;
  vec3 col = spectrum(phase, uDark);
  vec3 colR = spectrum(phase + 0.06 * uPrism, uDark);
  vec3 colB = spectrum(phase - 0.06 * uPrism, uDark);
  col = vec3(colR.r, col.g, colB.b);

  // Semantic tint override (decision=warm amber, error=coral)
  if (uMood > 0.5 && uMood < 1.5) {
    col = mix(col, vec3(0.96, 0.65, 0.12), 0.78);
  } else if (uMood >= 1.5) {
    col = mix(col, vec3(0.92, 0.27, 0.25), 0.82);
  }

  float baseGain = mix(0.20, 0.30, uDark);
  float alpha = (body * baseGain + ribbon * 0.19) * uStrength * topFade * (0.35 + 0.65 * sideFade);
  alpha = clamp(alpha, 0.0, mix(0.32, 0.46, uDark));

  // Fine dither to prevent 8-bit gradient banding
  float dither = (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
  col = clamp(col + dither, 0.0, 1.0);

  fragColor = vec4(col * alpha, alpha);
}`;

interface GlState {
  gl: WebGL2RenderingContext;
  prog: WebGLProgram;
  uRes: WebGLUniformLocation | null;
  uTime: WebGLUniformLocation | null;
  uDark: WebGLUniformLocation | null;
  uStrength: WebGLUniformLocation | null;
  uReach: WebGLUniformLocation | null;
  uPrism: WebGLUniformLocation | null;
  uMood: WebGLUniformLocation | null;
}

function initHorizonGl(canvas: HTMLCanvasElement): GlState | null {
  const gl = canvas.getContext("webgl2", {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: true,
    powerPreference: "low-power",
  });
  if (!gl) return null;
  const compile = (type: number, src: string) => {
    const sh = gl.createShader(type);
    if (!sh) return null;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  };
  const vs = compile(gl.VERTEX_SHADER, VERT_SRC);
  const fs = compile(gl.FRAGMENT_SHADER, FRAG_SRC);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }
  const prog = gl.createProgram();
  if (!prog) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog);
    return null;
  }
  return {
    gl,
    prog,
    uRes: gl.getUniformLocation(prog, "uRes"),
    uTime: gl.getUniformLocation(prog, "uTime"),
    uDark: gl.getUniformLocation(prog, "uDark"),
    uStrength: gl.getUniformLocation(prog, "uStrength"),
    uReach: gl.getUniformLocation(prog, "uReach"),
    uPrism: gl.getUniformLocation(prog, "uPrism"),
    uMood: gl.getUniformLocation(prog, "uMood"),
  };
}

export function PrismAuraCanvas() {
  const bgStyle = useSettings((s) => s.settings.bgStyle);
  const themeId = useSettings((s) => s.settings.theme);
  const motion = useSettings((s) => s.settings.motion);
  const running = useStore((s) => s.running);
  const hasUiReq = useStore((s) => s.uiReqs.length > 0);
  const hasError = useStore((s) => !!s.error);

  const hostRef = useRef<HTMLDivElement>(null);
  const glyphRef = useRef<HTMLCanvasElement>(null);
  const horizonRef = useRef<HTMLCanvasElement>(null);

  const stateRef = useRef({
    dark: true,
    running: false,
    hasUiReq: false,
    hasError: false,
    reduced: false,
    bloomUntil: 0,
    errorUntil: 0,
  });

  const scheme = (THEME_PRESETS.find((t) => t.id === themeId) || THEME_PRESETS[0]).scheme;
  useEffect(() => {
    const prevRun = stateRef.current.running;
    const prevErr = stateRef.current.hasError;
    const now = performance.now();
    if (prevRun && !running) {
      stateRef.current.bloomUntil = now + 1450;
    }
    if (!prevErr && hasError) {
      stateRef.current.errorUntil = now + 1100;
    }
    stateRef.current.dark = scheme === "dark";
    stateRef.current.running = running;
    stateRef.current.hasUiReq = hasUiReq;
    stateRef.current.hasError = hasError;
    stateRef.current.reduced = motion === "reduced";
  }, [scheme, running, hasUiReq, hasError, motion]);

  useEffect(() => {
    if (bgStyle !== "obsidian-prism") return;
    const host = hostRef.current;
    const glyphCanvas = glyphRef.current;
    const horizonCanvas = horizonRef.current;
    if (!host || !glyphCanvas || !horizonCanvas) return;

    const gCtx = glyphCanvas.getContext("2d");
    const glState = initHorizonGl(horizonCanvas);
    const hFallbackCtx = glState ? null : horizonCanvas.getContext("2d");

    const impulses: WaveImpulse[] = [];
    let width = 0;
    let height = 0;
    let horizonH = 0;
    let dpr = 1;
    let lastPointerAt = 0;
    let lastAutoPulse = 0;
    let lastGlyphDraw = 0;
    let rafId = 0;
    let hidden = document.hidden;

    // Smoothed optical uniforms
    let curStrength = 0.45;
    let curReach = 0.44;
    let curPrism = 0.42;
    let simTime = 0;
    let lastFrameAt = performance.now();

    const resize = () => {
      const rect = host.getBoundingClientRect();
      width = Math.max(1, Math.floor(rect.width));
      height = Math.max(1, Math.floor(rect.height));
      horizonH = Math.max(140, Math.floor(height * 0.42));
      dpr = Math.min(window.devicePixelRatio || 1, 1.5);

      glyphCanvas.width = Math.floor(width * dpr);
      glyphCanvas.height = Math.floor(height * dpr);
      glyphCanvas.style.width = width + "px";
      glyphCanvas.style.height = height + "px";

      horizonCanvas.width = Math.floor(width * dpr);
      horizonCanvas.height = Math.floor(horizonH * dpr);
      horizonCanvas.style.width = width + "px";
      horizonCanvas.style.height = horizonH + "px";

      if (glState) {
        glState.gl.viewport(0, 0, horizonCanvas.width, horizonCanvas.height);
      }
      lastGlyphDraw = 0;
    };

    const ro = new ResizeObserver(resize);
    ro.observe(host);
    resize();

    const pushImpulse = (clientX: number, clientY: number, amp: number) => {
      if (stateRef.current.reduced) return;
      const rect = host.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      if (x < 0 || y < 0 || x > rect.width || y > rect.height) return;
      impulses.push({ x, y, born: performance.now(), amp, speed: 290 });
      if (impulses.length > 10) impulses.shift();
    };

    const onPointerMove = (e: PointerEvent) => {
      const now = performance.now();
      if (now - lastPointerAt < 85) return;
      lastPointerAt = now;
      pushImpulse(e.clientX, e.clientY, 0.85);
    };
    const onPointerDown = (e: PointerEvent) => {
      pushImpulse(e.clientX, e.clientY, 1.35);
    };

    const parentStage = host.parentElement;
    parentStage?.addEventListener("pointermove", onPointerMove, { passive: true });
    parentStage?.addEventListener("pointerdown", onPointerDown, { passive: true });

    const drawGlyphField = (now: number) => {
      if (!gCtx || width < 20 || height < 20) return;
      const dark = stateRef.current.dark;
      const palette = dark ? SPECTRUM_DARK : SPECTRUM_LIGHT;

      // Prune expired ripples
      for (let i = impulses.length - 1; i >= 0; i--) {
        if (now - impulses[i].born > 2200) impulses.splice(i, 1);
      }

      // Autonomous gentle pulse from bottom center when AI is running
      if (stateRef.current.running && !stateRef.current.reduced && now - lastAutoPulse > 1400) {
        lastAutoPulse = now;
        impulses.push({
          x: width * (0.35 + Math.random() * 0.3),
          y: height - 48,
          born: now,
          amp: 0.95,
          speed: 240,
        });
        if (impulses.length > 10) impulses.shift();
      }

      gCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      gCtx.clearRect(0, 0, width, height);
      gCtx.font = '10px "Cascadia Mono", Consolas, ui-monospace, monospace';
      gCtx.textBaseline = "top";

      const cellW = 14;
      const cellH = 20;
      const cols = Math.ceil(width / cellW);
      const rows = Math.ceil(height / cellH);
      const tSec = now * 0.001;
      const tick = Math.floor(tSec * 1.4);
      const driftX = tSec * 0.055;
      const driftY = tSec * 0.028;
      const baseInk = dark ? [168, 186, 214] : [72, 92, 124];
      const idleAlpha = dark ? 0.095 : 0.115;

      for (let r = 0; r < rows; r++) {
        const py = r * cellH;
        // Soft edge fade top & sides
        const vEdge = Math.min(1, py / 64) * Math.min(1, (height - py) / 48);
        for (let c = 0; c < cols; c++) {
          const px = c * cellW;
          const hEdge = Math.min(1, px / 48) * Math.min(1, (width - px) / 48);
          const edge = vEdge * hEdge;
          if (edge < 0.04) continue;

          // Fractal cloud mask
          const cloud = fbm2(px / 150 + driftX, py / 150 + driftY);
          const breath = 0.78 + 0.22 * Math.sin(tSec * 0.65 + (px + py) * 0.006);
          let alpha = cloud > 0.42 ? ((cloud - 0.42) / 0.58) * idleAlpha * breath * edge : 0;

          // Sum active wave impulses
          let waveEnergy = 0;
          let waveHue = 0;
          for (let k = 0; k < impulses.length; k++) {
            const imp = impulses[k];
            const age = (now - imp.born) * 0.001;
            const dx = px - imp.x;
            const dy = py - imp.y;
            const dist = Math.hypot(dx, dy);
            const radius = age * imp.speed;
            const band = Math.abs(dist - radius);
            if (band < 48) {
              const env = Math.exp(-age * 1.35) * Math.exp(-(band * band) / 520) * imp.amp;
              if (env > 0.015) {
                waveEnergy += env;
                waveHue = (dist * 0.0032 + age * 0.35) % 1;
              }
            }
          }

          const totalAlpha = Math.min(dark ? 0.52 : 0.46, alpha + waveEnergy * (dark ? 0.36 : 0.32) * edge);
          if (totalAlpha < 0.014) continue;

          const gIdx = Math.floor(hash2(c * 131 + tick, r * 197 + tick * 7) * GLYPHS.length);
          const ch = GLYPHS[gIdx];

          if (waveEnergy > 0.06) {
            const [sr, sg, sb] = sampleSpectrum(palette, waveHue);
            const mix = Math.min(1, waveEnergy * 1.4);
            const cr = Math.round(baseInk[0] + (sr - baseInk[0]) * mix);
            const cg = Math.round(baseInk[1] + (sg - baseInk[1]) * mix);
            const cb = Math.round(baseInk[2] + (sb - baseInk[2]) * mix);
            gCtx.fillStyle = `rgba(${cr},${cg},${cb},${totalAlpha.toFixed(3)})`;
          } else {
            gCtx.fillStyle = `rgba(${baseInk[0]},${baseInk[1]},${baseInk[2]},${totalAlpha.toFixed(3)})`;
          }
          gCtx.fillText(ch, px, py);
        }
      }
    };

    const drawHorizon = (now: number, dt: number) => {
      const st = stateRef.current;
      const inBloom = now < st.bloomUntil;
      const inError = now < st.errorUntil;

      // Target optics per semantic state
      let targetStrength = st.dark ? 0.42 : 0.48;
      let targetReach = 0.44;
      let targetPrism = 0.45;
      let speedMul = 0.55;
      let mood = 0;

      if (inError) {
        targetStrength = 0.85;
        targetReach = 0.64;
        targetPrism = 0.35;
        speedMul = 1.4;
        mood = 2;
      } else if (st.hasUiReq) {
        targetStrength = 0.72 + 0.12 * Math.sin(now * 0.004);
        targetReach = 0.58;
        targetPrism = 0.5;
        speedMul = 0.9;
        mood = 1;
      } else if (st.running) {
        targetStrength = 0.88;
        targetReach = 0.76;
        targetPrism = 0.88;
        speedMul = 1.65;
      } else if (inBloom) {
        const left = (st.bloomUntil - now) / 1450;
        targetStrength = 0.44 + 0.56 * left;
        targetReach = 0.44 + 0.38 * left;
        targetPrism = 0.45 + 0.55 * left;
        speedMul = 1.25;
      }

      const lerp = Math.min(1, dt * 3.8);
      curStrength += (targetStrength - curStrength) * lerp;
      curReach += (targetReach - curReach) * lerp;
      curPrism += (targetPrism - curPrism) * lerp;
      simTime += dt * speedMul;

      if (glState) {
        const { gl } = glState;
        gl.useProgram(glState.prog);
        gl.uniform2f(glState.uRes, horizonCanvas.width, horizonCanvas.height);
        gl.uniform1f(glState.uTime, simTime);
        gl.uniform1f(glState.uDark, st.dark ? 1.0 : 0.0);
        gl.uniform1f(glState.uStrength, curStrength);
        gl.uniform1f(glState.uReach, curReach);
        gl.uniform1f(glState.uPrism, curPrism);
        gl.uniform1f(glState.uMood, mood);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      } else if (hFallbackCtx) {
        hFallbackCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        hFallbackCtx.clearRect(0, 0, width, horizonH);
        const palette = st.dark ? SPECTRUM_DARK : SPECTRUM_LIGHT;
        const [r, g, b] = sampleSpectrum(palette, simTime * 0.08);
        const grad = hFallbackCtx.createRadialGradient(
          width * 0.5,
          horizonH,
          10,
          width * 0.5,
          horizonH,
          Math.max(width * 0.55, horizonH * 1.1),
        );
        grad.addColorStop(0, `rgba(${r},${g},${b},${(0.24 * curStrength).toFixed(3)})`);
        grad.addColorStop(1, "rgba(0,0,0,0)");
        hFallbackCtx.fillStyle = grad;
        hFallbackCtx.fillRect(0, 0, width, horizonH);
      }
    };

    const frame = (now: number) => {
      if (hidden) {
        rafId = 0;
        return;
      }
      const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameAt) * 0.001));
      lastFrameAt = now;

      drawHorizon(now, dt);
      // Throttle glyph canvas: ~30fps when ripples active, ~8fps when calm
      const glyphInterval = impulses.length > 0 || stateRef.current.running ? 32 : 120;
      if (now - lastGlyphDraw >= glyphInterval) {
        lastGlyphDraw = now;
        drawGlyphField(now);
      }

      if (!stateRef.current.reduced) {
        rafId = requestAnimationFrame(frame);
      } else {
        rafId = 0;
      }
    };

    const onVis = () => {
      hidden = document.hidden;
      if (!hidden && !rafId) {
        lastFrameAt = performance.now();
        rafId = requestAnimationFrame(frame);
      }
    };
    document.addEventListener("visibilitychange", onVis);

    lastFrameAt = performance.now();
    rafId = requestAnimationFrame(frame);

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      ro.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      parentStage?.removeEventListener("pointermove", onPointerMove);
      parentStage?.removeEventListener("pointerdown", onPointerDown);
      if (glState) {
        glState.gl.deleteProgram(glState.prog);
      }
    };
  }, [bgStyle]);

  if (bgStyle !== "obsidian-prism") return null;

  return (
    <div ref={hostRef} className="prism-aura-layer" aria-hidden="true">
      <canvas ref={glyphRef} className="prism-glyph-canvas" />
      <canvas ref={horizonRef} className="prism-horizon-canvas" />
    </div>
  );
}

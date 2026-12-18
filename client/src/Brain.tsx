import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { OneScreen } from "./ui";

/* ---------- data shapes (structural subset of App's state) ---------- */

export type BrainCategory = { id: number; name: string; color: string };
export type BrainNodeItem = { id: number; text: string; done: boolean };
export type BrainThought = {
  id: number;
  categoryId: number | null;
  text: string;
  pinned: boolean;
  createdAt: string;
  roots: BrainNodeItem[];
  branches: BrainNodeItem[];
};
export type BrainEntity = {
  id: number;
  name: string;
  kind: string;
  count: number;
  thoughtIds: number[];
};

type NodeKind = "thought" | "entity" | "root" | "branch";
type BrainNode = {
  key: string;
  kind: NodeKind;
  refId: number;
  thoughtId: number | null;
  label: string;
  sub: string;
  color: string;
  pos: THREE.Vector3;
  size: number;
};
type BrainEdge = {
  a: string;
  b: string;
  kind: "link" | "root" | "branch";
  curve: THREE.QuadraticBezierCurve3;
};

const KIND_COLORS: Record<string, string> = {
  person: "#38bdf8", place: "#4ade80", work: "#f472b6",
  org: "#a78bfa", thing: "#2dd4bf", topic: "#ffb020",
};
const KIND_LABELS: Record<string, string> = {
  person: "شخص", place: "مكان", work: "عمل", org: "جهة", thing: "شيء", topic: "موضوع",
};
const NODE_LABELS: Record<NodeKind, string> = {
  thought: "خاطرة", entity: "رابط", root: "أصل", branch: "فرع",
};

/* ---------- deterministic layout: same brain every visit ---------- */

function hashSeed(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function rng(seed: string) {
  let a = hashSeed(seed);
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Interior volume of the cerebrum below (hemispheres span roughly
// x ±2.35, y -1.8..2.5, z ±3.15): thoughts live inside that ellipsoid.
const RADII = new THREE.Vector3(2.15, 1.95, 2.9);
const BRAIN_CENTER_Y = 0.35;

function clampToBrain(p: THREE.Vector3, maxNorm: number): THREE.Vector3 {
  const dy = p.y - BRAIN_CENTER_Y;
  const n = Math.sqrt((p.x / RADII.x) ** 2 + (dy / RADII.y) ** 2 + (p.z / RADII.z) ** 2);
  if (n > maxNorm) {
    const s = maxNorm / n;
    p.x *= s;
    p.y = BRAIN_CENTER_Y + dy * s;
    p.z *= s;
  }
  return p;
}
function hemispherePush(p: THREE.Vector3, sign: number) {
  if (Math.abs(p.x) < 0.42) p.x = sign * 0.42;
}

function buildModel(
  thoughts: BrainThought[],
  categories: BrainCategory[],
  entities: BrainEntity[],
): { nodes: BrainNode[]; edges: BrainEdge[] } {
  const nodes: BrainNode[] = [];
  const edges: BrainEdge[] = [];
  const byKey = new Map<string, BrainNode>();
  const catById = new Map(categories.map((c) => [c.id, c]));

  // Each category is a lobe; uncategorized thoughts sit low at the front.
  const lobeCenter = new Map<number, THREE.Vector3>();
  categories.forEach((c, i) => {
    const angle = i * 2.39996; // golden angle spread
    const y = categories.length === 1 ? 0.25 : 0.85 - (1.7 * i) / Math.max(1, categories.length - 1);
    const r = Math.sqrt(Math.max(0.05, 1 - y * y));
    lobeCenter.set(c.id, new THREE.Vector3(
      Math.cos(angle) * r * RADII.x * 0.6,
      BRAIN_CENTER_Y + y * RADII.y * 0.6,
      Math.sin(angle) * r * RADII.z * 0.6,
    ));
  });
  const noCatCenter = new THREE.Vector3(0, BRAIN_CENTER_Y - 0.95, 1.65);

  const thoughtPos = new Map<number, THREE.Vector3>();
  for (const t of thoughts) {
    const rand = rng(`thought-${t.id}`);
    const center = (t.categoryId !== null ? lobeCenter.get(t.categoryId) : undefined) ?? noCatCenter;
    const jitter = () => (rand() + rand() + rand() - 1.5) / 1.5;
    const pos = new THREE.Vector3(
      center.x + jitter() * 1.35,
      center.y + jitter() * 0.95,
      center.z + jitter() * 1.45,
    );
    hemispherePush(pos, center.x !== 0 ? Math.sign(center.x) : rand() > 0.5 ? 1 : -1);
    clampToBrain(pos, 0.88);
    thoughtPos.set(t.id, pos);
    const cat = t.categoryId !== null ? catById.get(t.categoryId) : undefined;
    const node: BrainNode = {
      key: `thought-${t.id}`,
      kind: "thought",
      refId: t.id,
      thoughtId: t.id,
      label: t.text,
      sub: `${cat?.name ?? "بدون تصنيف"} · ${t.roots.length} أصول · ${t.branches.length} فروع${t.pinned ? " · مثبّتة" : ""}`,
      color: cat?.color ?? "#e9e7de",
      pos,
      size: 0.145 + Math.min(0.13, (t.roots.length + t.branches.length) * 0.02) + (t.pinned ? 0.04 : 0),
    };
    nodes.push(node);
    byKey.set(node.key, node);
  }

  // Roots dive down-inward like dendrites feeding the cell;
  // branches reach up-outward toward the surface.
  for (const t of thoughts) {
    const base = thoughtPos.get(t.id);
    if (!base) continue;
    const addChildren = (items: BrainNodeItem[], kind: "root" | "branch") => {
      items.forEach((item, i) => {
        const rand = rng(`${kind}-${item.id}`);
        const spread = items.length > 1 ? (i / (items.length - 1) - 0.5) * 1.5 : 0;
        const dir = kind === "root"
          ? new THREE.Vector3(spread + (rand() - 0.5) * 0.7, -1, (rand() - 0.5) * 0.9)
              .add(base.clone().multiplyScalar(-0.09))
          : new THREE.Vector3(spread + (rand() - 0.5) * 0.7, 0.85, (rand() - 0.5) * 0.9)
              .add(base.clone().multiplyScalar(0.11));
        dir.normalize();
        const pos = clampToBrain(base.clone().add(dir.multiplyScalar(0.8 + rand() * 0.3)), 1.04);
        const node: BrainNode = {
          key: `${kind}-${item.id}`,
          kind,
          refId: item.id,
          thoughtId: t.id,
          label: item.text,
          sub: `${kind === "root" ? "أصل" : "فرع"} من: ${t.text.slice(0, 60)}${item.done ? " · منجز" : ""}`,
          color: kind === "root" ? "#ffb020" : "#4ade80",
          pos,
          size: item.done ? 0.07 : 0.09,
        };
        nodes.push(node);
        byKey.set(node.key, node);
        edges.push({ a: `thought-${t.id}`, b: node.key, kind, curve: curveBetween(base, pos, rand) });
      });
    };
    addChildren(t.roots, "root");
    addChildren(t.branches, "branch");
  }

  // Entities are hub neurons sitting at the centroid of everything about them.
  for (const e of entities) {
    const rand = rng(`entity-${e.id}`);
    const linked = e.thoughtIds
      .map((id) => thoughtPos.get(id))
      .filter((p): p is THREE.Vector3 => p !== undefined);
    let pos: THREE.Vector3;
    if (linked.length > 0) {
      pos = linked.reduce((sum, p) => sum.add(p), new THREE.Vector3())
        .multiplyScalar(1 / linked.length);
      pos.x *= 1.1;
      pos.y = BRAIN_CENTER_Y + (pos.y - BRAIN_CENTER_Y) * 1.1 + 0.2;
      pos.z *= 1.1;
    } else {
      const angle = rand() * Math.PI * 2;
      pos = new THREE.Vector3(
        Math.cos(angle) * RADII.x * 0.9,
        BRAIN_CENTER_Y + (rand() - 0.5) * 2.4,
        Math.sin(angle) * RADII.z * 0.9,
      );
    }
    hemispherePush(pos, pos.x !== 0 ? Math.sign(pos.x) : rand() > 0.5 ? 1 : -1);
    clampToBrain(pos, 0.97);
    const node: BrainNode = {
      key: `entity-${e.id}`,
      kind: "entity",
      refId: e.id,
      thoughtId: null,
      label: e.name,
      sub: `${KIND_LABELS[e.kind] ?? "موضوع"} · ${e.count} ${e.count === 1 ? "خاطرة" : "خواطر"}`,
      color: KIND_COLORS[e.kind] ?? "#ffb020",
      pos,
      size: 0.18 + Math.min(0.14, e.count * 0.025),
    };
    nodes.push(node);
    byKey.set(node.key, node);
    for (const tid of e.thoughtIds) {
      const tp = thoughtPos.get(tid);
      if (tp) edges.push({ a: node.key, b: `thought-${tid}`, kind: "link", curve: curveBetween(pos, tp, rand) });
    }
  }

  return { nodes, edges };
}

function curveBetween(a: THREE.Vector3, b: THREE.Vector3, rand: () => number) {
  const mid = a.clone().add(b).multiplyScalar(0.5);
  const side = new THREE.Vector3(rand() - 0.5, rand() - 0.5, rand() - 0.5)
    .cross(b.clone().sub(a))
    .normalize()
    .multiplyScalar(a.distanceTo(b) * 0.16);
  return new THREE.QuadraticBezierCurve3(a.clone(), mid.add(side), b.clone());
}

function softDotTexture(): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const ctx = c.getContext("2d");
  if (ctx) {
    const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, "rgba(255,255,255,1)");
    g.addColorStop(0.35, "rgba(255,255,255,0.55)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
  }
  return new THREE.CanvasTexture(c);
}

/* ---------- the brain itself: glowing lines, nothing drawn solid ----------
   A simple wireframe in the shape of a human brain — two hemispheres
   with a fissure, gyri folds, cerebellum, stem — made only of lit
   lines on black. The electricity only reaches where thoughts are:
   every line vertex carries a charge from the nearest thought / hub /
   root / branch, so regions with no thoughts stay a faint unpowered
   ghost and lit regions glow in their category color. Not every
   branch has to fill. */

function hash3(x: number, y: number, z: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  return n - Math.floor(n);
}

function valueNoise(p: THREE.Vector3): number {
  const xi = Math.floor(p.x); const yi = Math.floor(p.y); const zi = Math.floor(p.z);
  const xf = p.x - xi; const yf = p.y - yi; const zf = p.z - zi;
  const smooth = (t: number) => t * t * (3 - 2 * t);
  const u = smooth(xf); const v = smooth(yf); const w = smooth(zf);
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  return lerp(
    lerp(lerp(hash3(xi, yi, zi), hash3(xi + 1, yi, zi), u),
         lerp(hash3(xi, yi + 1, zi), hash3(xi + 1, yi + 1, zi), u), v),
    lerp(lerp(hash3(xi, yi, zi + 1), hash3(xi + 1, yi, zi + 1), u),
         lerp(hash3(xi, yi + 1, zi + 1), hash3(xi + 1, yi + 1, zi + 1), u), v),
    w,
  );
}

function fbm(p: THREE.Vector3): number {
  let sum = 0;
  let amp = 0.55;
  let freq = 1;
  for (let i = 0; i < 4; i += 1) {
    sum += amp * valueNoise(new THREE.Vector3(p.x * freq, p.y * freq, p.z * freq));
    freq *= 2.13;
    amp *= 0.5;
  }
  return sum; // ~0..1.03
}

type SurfacePoint = {
  p: THREE.Vector3;
  groove: number; // 0 = gyrus crown, 1 = deep sulcus
  charge?: number;
  lit?: THREE.Color;
};

function hemispherePoint(side: 1 | -1, dir: THREE.Vector3): SurfacePoint {
  const radii = new THREE.Vector3(1.55, 2.15, 3.15);
  const center = new THREE.Vector3(side * 0.78, BRAIN_CENTER_Y, 0);
  const p = new THREE.Vector3(dir.x * radii.x, dir.y * radii.y, dir.z * radii.z);

  // Brain proportions: frontal pole (z+) a touch narrower and lower,
  // occipital pole (z-) rounded down, underside flattened, and a
  // temporal bulge low on the outer side.
  const front = Math.max(0, dir.z);
  const back = Math.max(0, -dir.z);
  p.x *= 1 - 0.14 * front * front;
  p.y -= 0.34 * front * front + 0.42 * back * back;
  if (p.y < -1.35) p.y = -1.35 + (p.y + 1.35) * 0.5;
  const temporal = Math.exp(-((dir.y + 0.55) ** 2) * 6) * Math.exp(-(dir.z ** 2) * 1.6);
  p.x += side * temporal * 0.22 * Math.max(0, side * dir.x);

  // Gyri: ridged noise carves the sulci, crowns bulge between them.
  const sample = p.clone().multiplyScalar(1.55);
  sample.x += side * 7.3;
  const n = fbm(sample);
  const ridge = 1 - Math.abs(2 * Math.min(1, n) - 1);
  const groove = ridge ** 4;
  const normal = new THREE.Vector3(dir.x / radii.x, dir.y / radii.y, dir.z / radii.z).normalize();
  p.addScaledVector(normal, 0.09 * (n - 0.5) - 0.17 * groove + 0.05);

  p.add(center);
  // Flat medial wall: the hemispheres meet at a narrow fissure.
  if (side * p.x < 0.1) p.x = side * 0.1;
  return { p, groove };
}

function cerebellumPoint(dir: THREE.Vector3): SurfacePoint {
  const radii = new THREE.Vector3(1.7, 0.88, 1.08);
  const center = new THREE.Vector3(0, -2.0, -2.5);
  const p = new THREE.Vector3(dir.x * radii.x, dir.y * radii.y, dir.z * radii.z);
  if (p.y > 0.45) p.y = 0.45 + (p.y - 0.45) * 0.55; // flatter top, tucked under the cerebrum
  // Folia: fine horizontal stripes wrapping the cerebellum.
  const wobble = fbm(new THREE.Vector3(p.x * 1.4 + 3.1, p.y * 1.4, p.z * 1.4)) * 1.6;
  const stripe = 0.5 + 0.5 * Math.sin(p.y * 21 + wobble + Math.abs(p.x) * 1.2);
  const groove = stripe ** 3;
  const normal = new THREE.Vector3(dir.x / radii.x, dir.y / radii.y, dir.z / radii.z).normalize();
  p.addScaledVector(normal, -0.055 * groove + 0.02);
  p.add(center);
  return { p, groove };
}

function ellipsoidPoint(
  center: THREE.Vector3, radii: THREE.Vector3, dir: THREE.Vector3,
): SurfacePoint {
  return {
    p: new THREE.Vector3(
      center.x + dir.x * radii.x,
      center.y + dir.y * radii.y,
      center.z + dir.z * radii.z,
    ),
    groove: 0.25,
  };
}

/* Electricity sources: thoughts charge their neighborhood widest, hubs
   a bit less, roots/branches only their own tip of the wireframe. */
type ChargeSource = { pos: THREE.Vector3; color: THREE.Color; sigma: number; weight: number };

function chargeSources(nodes: BrainNode[]): ChargeSource[] {
  const many = nodes.length > 400;
  const sources: ChargeSource[] = [];
  // Current runs electric cyan-blue like the reference; the category
  // color only tints it, so lit regions stay one family of light.
  const current = new THREE.Color("#2fb9ff");
  const tinted = (hex: string) => new THREE.Color(hex).lerp(current, 0.45);
  for (const node of nodes) {
    if (node.kind === "thought") {
      sources.push({ pos: node.pos, color: tinted(node.color), sigma: 1.3, weight: 1 });
    } else if (node.kind === "entity") {
      sources.push({ pos: node.pos, color: tinted(node.color), sigma: 0.95, weight: 0.85 });
    } else if (!many) {
      sources.push({ pos: node.pos, color: tinted(node.color), sigma: 0.6, weight: 0.55 });
    }
  }
  return sources;
}

function measureCharge(pt: SurfacePoint, sources: ChargeSource[]) {
  if (pt.charge !== undefined) return;
  let best = 0;
  let color = new THREE.Color("#38bdf8");
  for (const s of sources) {
    const d2 = pt.p.distanceToSquared(s.pos);
    const w = s.weight * Math.exp(-d2 / (2 * s.sigma * s.sigma));
    if (w > best) { best = w; color = s.color; }
  }
  pt.charge = Math.min(1, best);
  pt.lit = color;
}

class WireBuilder {
  private positions: number[] = [];
  private lit: number[] = [];
  private charges: number[] = [];
  private shades: number[] = [];

  constructor(private sources: ChargeSource[]) {}

  private vertex(pt: SurfacePoint, chargeScale: number) {
    measureCharge(pt, this.sources);
    const c = pt.lit ?? new THREE.Color("#38bdf8");
    this.positions.push(pt.p.x, pt.p.y, pt.p.z);
    this.lit.push(c.r, c.g, c.b);
    this.charges.push((pt.charge ?? 0) * chargeScale);
    this.shades.push(1 - pt.groove * 0.65);
  }

  segment(a: SurfacePoint, b: SurfacePoint, chargeScale = 1) {
    this.vertex(a, chargeScale);
    this.vertex(b, chargeScale);
  }

  polyline(pts: SurfacePoint[], chargeScale = 1) {
    for (let i = 0; i + 1 < pts.length; i += 1) {
      const a = pts[i];
      const b = pts[i + 1];
      if (a && b) this.segment(a, b, chargeScale);
    }
  }

  /** Quad grid over rows of points: lines along rows and down columns. */
  grid(rows: SurfacePoint[][], chargeScale = 1) {
    for (const row of rows) this.polyline(row, chargeScale);
    const cols = rows[0]?.length ?? 0;
    for (let j = 0; j < cols; j += 1) {
      for (let i = 0; i + 1 < rows.length; i += 1) {
        const a = rows[i]?.[j];
        const b = rows[i + 1]?.[j];
        if (a && b) this.segment(a, b, chargeScale);
      }
    }
  }

  build(material: THREE.ShaderMaterial): THREE.LineSegments {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(this.positions, 3));
    geo.setAttribute("aLit", new THREE.Float32BufferAttribute(this.lit, 3));
    geo.setAttribute("aCharge", new THREE.Float32BufferAttribute(this.charges, 1));
    geo.setAttribute("aShade", new THREE.Float32BufferAttribute(this.shades, 1));
    const lines = new THREE.LineSegments(geo, material);
    lines.renderOrder = 1;
    lines.frustumCulled = false;
    return lines;
  }
}

function wireMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uDim: { value: 1 },
      uFlicker: { value: 1 },
    },
    vertexShader: `
      attribute vec3 aLit;
      attribute float aCharge;
      attribute float aShade;
      varying vec3 vLit;
      varying float vCharge;
      varying float vShade;
      varying float vPhase;
      void main() {
        vLit = aLit;
        vCharge = aCharge;
        vShade = aShade;
        vPhase = dot(position, vec3(1.6, 2.2, 1.25));
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform float uTime;
      uniform float uDim;
      uniform float uFlicker;
      varying vec3 vLit;
      varying float vCharge;
      varying float vShade;
      varying float vPhase;
      void main() {
        // Unpowered wire: a faint blue ghost so the shape still hints.
        vec3 ghost = vec3(0.030, 0.085, 0.155) * (0.45 + 0.55 * vShade);
        // Powered wire: category-colored current with a travelling wave
        // and the odd electric spark. Charge 0 = no electricity here.
        float wave = 0.84 + 0.16 * sin(uTime * 2.4 - vPhase * 2.0);
        float spark = pow(max(0.0, sin(uTime * 1.35 + vPhase * 3.1)), 10.0) * 0.55 * uFlicker;
        vec3 powered = vLit * pow(vCharge, 1.35) * (wave + spark) * (0.4 + 0.6 * vShade) * 1.25;
        gl_FragColor = vec4((ghost + powered) * uDim, 1.0);
      }`,
  });
}

/** Direction on the unit sphere, poles at the frontal/occipital ends (z). */
function sphereDir(theta: number, phi: number): THREE.Vector3 {
  const s = Math.sin(theta);
  return new THREE.Vector3(s * Math.cos(phi), s * Math.sin(phi), Math.cos(theta));
}

function brainWires(nodes: BrainNode[], material: THREE.ShaderMaterial): THREE.Group {
  const group = new THREE.Group();
  const wire = new WireBuilder(chargeSources(nodes));

  // Hemispheres: a simple quad grid over the folded surface. The wedge
  // facing the midline is left open so the fissure stays a real gap.
  for (const side of [1, -1] as const) {
    const thetaSteps = 60;
    const phiSteps = 46;
    const phiHalf = 1.72; // ~98.6°: wrap just past top and bottom
    const phiCenter = side === 1 ? 0 : Math.PI;
    const rows: SurfacePoint[][] = [];
    for (let i = 0; i <= thetaSteps; i += 1) {
      const theta = (i / thetaSteps) * Math.PI;
      const row: SurfacePoint[] = [];
      for (let j = 0; j <= phiSteps; j += 1) {
        const phi = phiCenter - phiHalf + (j / phiSteps) * phiHalf * 2;
        row.push(hemispherePoint(side, sphereDir(theta, phi)));
      }
      rows.push(row);
    }
    wire.grid(rows);
  }

  // Cerebellum, low at the back. No thoughts live here, so it stays
  // mostly ghost unless a thought sits close above it.
  {
    const thetaSteps = 34;
    const phiSteps = 40;
    const rows: SurfacePoint[][] = [];
    for (let i = 0; i <= thetaSteps; i += 1) {
      const theta = (i / thetaSteps) * Math.PI;
      const row: SurfacePoint[] = [];
      for (let j = 0; j <= phiSteps; j += 1) {
        row.push(cerebellumPoint(sphereDir(theta, (j / phiSteps) * Math.PI * 2)));
      }
      rows.push(row);
    }
    wire.grid(rows, 0.7);
  }

  // Pons: a small ellipsoid of wire where the stem meets the brain.
  {
    const thetaSteps = 20;
    const phiSteps = 28;
    const rows: SurfacePoint[][] = [];
    for (let i = 0; i <= thetaSteps; i += 1) {
      const theta = (i / thetaSteps) * Math.PI;
      const row: SurfacePoint[] = [];
      for (let j = 0; j <= phiSteps; j += 1) {
        row.push(ellipsoidPoint(
          new THREE.Vector3(0, -1.72, -1.78),
          new THREE.Vector3(0.62, 0.5, 0.55),
          sphereDir(theta, (j / phiSteps) * Math.PI * 2),
        ));
      }
      rows.push(row);
    }
    wire.grid(rows, 0.55);
  }

  // Brain stem: longitudinal strands plus rings, trailing down.
  {
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, -1.55, -1.85),
      new THREE.Vector3(0, -2.35, -2.05),
      new THREE.Vector3(0, -3.15, -2.18),
      new THREE.Vector3(0, -3.95, -2.28),
    ]);
    const samples = 26;
    const strands = 10;
    const rings: SurfacePoint[][] = [];
    for (let i = 0; i <= samples; i += 1) {
      const t = i / samples;
      const center = curve.getPoint(t);
      const radius = 0.3 - 0.09 * t;
      const ring: SurfacePoint[] = [];
      for (let j = 0; j <= strands; j += 1) {
        const a = (j / strands) * Math.PI * 2;
        ring.push({
          p: new THREE.Vector3(
            center.x + Math.cos(a) * radius,
            center.y,
            center.z + Math.sin(a) * radius,
          ),
          groove: 0.3,
        });
      }
      rings.push(ring);
      if (i % 4 === 0) wire.polyline(ring, 0.55);
    }
    for (let j = 0; j < strands; j += 1) {
      const strand = rings
        .map((ring) => ring[j])
        .filter((pt): pt is SurfacePoint => pt !== undefined);
      wire.polyline(strand, 0.55);
    }
  }

  group.add(wire.build(material));
  return group;
}

function labelSprite(text: string, color: string, maxChars = 26): THREE.Sprite {
  const trimmed = text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
  const scale = 2;
  const fontPx = 40;
  const measure = document.createElement("canvas").getContext("2d");
  const font = `600 ${fontPx}px "IBM Plex Sans Arabic", Tahoma, sans-serif`;
  if (measure) measure.font = font;
  const textW = measure ? measure.measureText(trimmed).width : trimmed.length * 20;
  const w = Math.ceil(textW + 44);
  const h = 64;
  const canvas = document.createElement("canvas");
  canvas.width = w * scale;
  canvas.height = h * scale;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.scale(scale, scale);
    ctx.beginPath();
    ctx.roundRect(2, 2, w - 4, h - 4, 16);
    ctx.fillStyle = "rgba(6,7,8,0.82)";
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.font = font;
    ctx.fillStyle = "#f3efe2";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(trimmed, w / 2, h / 2 + 2);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
    map: tex, transparent: true, depthTest: false, opacity: 0.95,
  }));
  const height = 0.37;
  sprite.scale.set(height * (w / h), height, 1);
  sprite.renderOrder = 20;
  return sprite;
}

/* ---------- the page ---------- */

export function BrainView({
  thoughts, categories, entities, onClose, onOpenThought, onOpenEntity,
}: {
  thoughts: BrainThought[];
  categories: BrainCategory[];
  entities: BrainEntity[];
  onClose: () => void;
  onOpenThought: (id: number) => void;
  onOpenEntity: (id: number) => void;
}) {
  const model = useMemo(
    () => buildModel(thoughts, categories, entities),
    [thoughts, categories, entities],
  );
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [rotating, setRotating] = useState(
    () => typeof window === "undefined" || !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const [labelsOn, setLabelsOn] = useState(true);
  const [listOpen, setListOpen] = useState(false);
  const [sceneError, setSceneError] = useState("");
  const [resetTick, setResetTick] = useState(0);

  const mountRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<{
    controls: OrbitControls;
    labelGroup: THREE.Group;
    highlight: THREE.Mesh;
    edgeMats: Map<string, { mat: THREE.LineBasicMaterial; base: number }>;
    wireMat: THREE.ShaderMaterial;
    focus: THREE.Vector3 | null;
    home: THREE.Vector3;
    camera: THREE.PerspectiveCamera;
  } | null>(null);
  const rotatingRef = useRef(rotating);
  rotatingRef.current = rotating;

  const selected = model.nodes.find((n) => n.key === selectedKey) ?? null;
  const counts = useMemo(() => ({
    thought: model.nodes.filter((n) => n.kind === "thought").length,
    entity: model.nodes.filter((n) => n.kind === "entity").length,
    root: model.nodes.filter((n) => n.kind === "root").length,
    branch: model.nodes.filter((n) => n.kind === "branch").length,
  }), [model]);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      setSceneError("المتصفح ما قدر يشغّل العرض ثلاثي الأبعاد هنا.");
      return;
    }
    setSceneError("");
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.25;
    mount.appendChild(renderer.domElement);
    renderer.domElement.style.display = "block";
    renderer.domElement.style.touchAction = "none";

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 80);
    const aspect0 = mount.clientWidth / Math.max(1, mount.clientHeight);
    // Near side profile, like the reference: frontal pole, cerebellum
    // and stem read as "brain" at a glance. Portrait screens step back
    // instead of squeezing the brain sideways.
    const homeDir = new THREE.Vector3(1, 0.3, 0.62).normalize();
    const homeDist = aspect0 < 0.75 ? 15.5 : aspect0 < 1.1 ? 12.4 : 10.2;
    const home = homeDir.multiplyScalar(homeDist);
    camera.position.copy(home);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 5.5;
    controls.maxDistance = 34;
    controls.autoRotateSpeed = 0.9;
    controls.target.set(0, -0.45, -0.15);

    const dot = softDotTexture();
    const brain = new THREE.Group();
    scene.add(brain);
    const wireMat = wireMaterial();
    brain.add(brainWires(model.nodes, wireMat));

    // Nerves: every connection is a glowing line, gradient end to end.
    const edgeMats = new Map<string, { mat: THREE.LineBasicMaterial; base: number }>();
    const nodeByKey = new Map(model.nodes.map((n) => [n.key, n]));
    for (const edge of model.edges) {
      const a = nodeByKey.get(edge.a);
      const b = nodeByKey.get(edge.b);
      if (!a || !b) continue;
      const pts = edge.curve.getPoints(26);
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const ca = new THREE.Color(a.color);
      const cb = new THREE.Color(b.color);
      const cols: number[] = [];
      pts.forEach((_, i) => {
        const c = ca.clone().lerp(cb, i / (pts.length - 1));
        cols.push(c.r, c.g, c.b);
      });
      geo.setAttribute("color", new THREE.Float32BufferAttribute(cols, 3));
      const base = edge.kind === "link" ? 0.9 : 0.8;
      const mat = new THREE.LineBasicMaterial({
        vertexColors: true, transparent: true, opacity: base,
        blending: THREE.AdditiveBlending, depthWrite: false,
      });
      const line = new THREE.Line(geo, mat);
      line.renderOrder = 2;
      brain.add(line);
      edgeMats.set(`${edge.a}|${edge.b}`, { mat, base });
    }

    // Nodes: glowing soma dots + glow + invisible fat hit-proxies.
    const sphere = new THREE.SphereGeometry(1, 24, 18);
    const hitMat = new THREE.MeshBasicMaterial({ visible: false });
    const hitMeshes: THREE.Mesh[] = [];
    const labelGroup = new THREE.Group();
    brain.add(labelGroup);
    for (const node of model.nodes) {
      const mesh = new THREE.Mesh(sphere, new THREE.MeshBasicMaterial({ color: node.color }));
      mesh.scale.setScalar(node.size);
      mesh.position.copy(node.pos);
      brain.add(mesh);

      const glow = new THREE.Sprite(new THREE.SpriteMaterial({
        map: dot, color: node.color, transparent: true,
        opacity: node.kind === "entity" ? 0.45 : 0.32,
        depthWrite: false, blending: THREE.AdditiveBlending,
      }));
      glow.renderOrder = 3;
      glow.scale.setScalar(node.size * 3.6);
      glow.position.copy(node.pos);
      brain.add(glow);

      if (node.kind === "entity") {
        const ring = new THREE.Mesh(
          new THREE.TorusGeometry(node.size * 1.9, 0.016, 8, 40),
          new THREE.MeshBasicMaterial({ color: node.color, transparent: true, opacity: 0.8 }),
        );
        ring.position.copy(node.pos);
        const rand = rng(`ring-${node.key}`);
        ring.rotation.set(rand() * Math.PI, rand() * Math.PI, 0);
        brain.add(ring);
      }

      const hit = new THREE.Mesh(sphere, hitMat);
      hit.scale.setScalar(Math.max(0.42, node.size * 2.4));
      hit.position.copy(node.pos);
      hit.userData.key = node.key;
      brain.add(hit);
      hitMeshes.push(hit);

      // Only hub names float over the wires; thought text on every cell
      // turned the brain into scattered tags. Tapping a cell names it below.
      if (node.kind === "entity") {
        const label = labelSprite(node.label, node.color, 26);
        label.position.copy(node.pos).y += node.size + 0.34;
        labelGroup.add(label);
      }
    }

    // Selection highlight ring.
    const highlight = new THREE.Mesh(
      new THREE.TorusGeometry(1, 0.03, 8, 48),
      new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.95, depthTest: false }),
    );
    highlight.visible = false;
    highlight.renderOrder = 30;
    brain.add(highlight);

    // Signals: pulses of light travelling the nerves — only where
    // thoughts actually connect, never through empty wire.
    const pulseEdges = [...model.edges]
      .sort((x, y) => (x.kind === "link" ? 0 : 1) - (y.kind === "link" ? 0 : 1))
      .slice(0, 200);
    const pulseRand = rng("signals");
    const pulses = pulseEdges.map((edge) => ({
      edge, t: pulseRand(), speed: 0.14 + pulseRand() * 0.22,
    }));
    const pulseGeo = new THREE.BufferGeometry();
    pulseGeo.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(pulses.length * 3), 3));
    const pulseColors = new Float32Array(pulses.length * 3);
    pulses.forEach((p, i) => {
      const c = new THREE.Color(nodeByKey.get(p.edge.b)?.color ?? "#ffb020")
        .lerp(new THREE.Color("#ffffff"), 0.45);
      pulseColors.set([c.r, c.g, c.b], i * 3);
    });
    pulseGeo.setAttribute("color", new THREE.BufferAttribute(pulseColors, 3));
    const pulsePoints = new THREE.Points(pulseGeo, new THREE.PointsMaterial({
      size: 0.19, map: dot, vertexColors: true, transparent: true, opacity: 0.95,
      depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    pulsePoints.renderOrder = 3;
    brain.add(pulsePoints);

    sceneRef.current = { controls, labelGroup, highlight, edgeMats, wireMat, focus: null, home, camera };

    // Tap (not drag) selects a node; tapping empty space clears.
    const raycaster = new THREE.Raycaster();
    let downAt: { x: number; y: number } | null = null;
    const onDown = (e: PointerEvent) => { downAt = { x: e.clientX, y: e.clientY }; };
    const onUp = (e: PointerEvent) => {
      if (!downAt || Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 7) return;
      downAt = null;
      const rect = renderer.domElement.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(ndc, camera);
      const hits = raycaster.intersectObjects(hitMeshes, false);
      const first = hits[0];
      setSelectedKey(first ? String(first.object.userData.key) : null);
    };
    renderer.domElement.addEventListener("pointerdown", onDown);
    renderer.domElement.addEventListener("pointerup", onUp);

    const resize = () => {
      const w = mount.clientWidth;
      const h = Math.max(1, mount.clientHeight);
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(mount);

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (wireMat.uniforms.uFlicker) wireMat.uniforms.uFlicker.value = reduced ? 0 : 1;
    const clock = new THREE.Clock();
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const dt = Math.min(clock.getDelta(), 0.05);
      const t = clock.elapsedTime;
      controls.autoRotate = rotatingRef.current && !reduced;
      if (!reduced && wireMat.uniforms.uTime) wireMat.uniforms.uTime.value = t;
      const s = sceneRef.current;
      if (s?.focus) {
        controls.target.lerp(s.focus, 0.07);
        if (controls.target.distanceTo(s.focus) < 0.03) s.focus = null;
      }
      if (highlight.visible) {
        highlight.lookAt(camera.position);
        const base = highlight.userData.base as number;
        highlight.scale.setScalar(base * (1 + 0.1 * Math.sin(t * 3.2)));
      }
      if (!reduced && pulses.length > 0) {
        const posAttr = pulseGeo.getAttribute("position") as THREE.BufferAttribute;
        pulses.forEach((p, i) => {
          p.t = (p.t + dt * p.speed) % 1;
          const v = p.edge.curve.getPoint(p.t);
          posAttr.setXYZ(i, v.x, v.y, v.z);
        });
        posAttr.needsUpdate = true;
      }
      controls.update();
      renderer.render(scene, camera);
    };
    tick();

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      renderer.domElement.removeEventListener("pointerdown", onDown);
      renderer.domElement.removeEventListener("pointerup", onUp);
      controls.dispose();
      scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh || obj instanceof THREE.Line || obj instanceof THREE.Points) {
          obj.geometry.dispose();
          const m = obj.material as THREE.Material | THREE.Material[];
          (Array.isArray(m) ? m : [m]).forEach((mm) => {
            const withMap = mm as THREE.Material & { map?: THREE.Texture };
            withMap.map?.dispose();
            mm.dispose();
          });
        }
        if (obj instanceof THREE.Sprite) {
          obj.material.map?.dispose();
          obj.material.dispose();
        }
      });
      dot.dispose();
      renderer.dispose();
      mount.removeChild(renderer.domElement);
      sceneRef.current = null;
    };
    // Rebuild only when the underlying thoughts/entities change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, counts.thought, resetTick]);

  // Selection: highlight ring, dim the rest of the wire and unrelated
  // nerves, glide the camera target to the node.
  useEffect(() => {
    const s = sceneRef.current;
    if (!s) return;
    if (s.wireMat.uniforms.uDim) s.wireMat.uniforms.uDim.value = selected ? 0.35 : 1;
    if (!selected) {
      s.highlight.visible = false;
      model.edges.forEach((e) => {
        const entry = s.edgeMats.get(`${e.a}|${e.b}`);
        if (entry) entry.mat.opacity = entry.base;
      });
      return;
    }
    s.highlight.visible = true;
    s.highlight.position.copy(selected.pos);
    s.highlight.userData.base = selected.size * 2.1;
    s.focus = selected.pos.clone();
    model.edges.forEach((e) => {
      const entry = s.edgeMats.get(`${e.a}|${e.b}`);
      if (!entry) return;
      const related = e.a === selected.key || e.b === selected.key;
      entry.mat.opacity = related ? 1 : 0.07;
    });
  }, [selected, model]);

  useEffect(() => {
    const s = sceneRef.current;
    if (s) s.labelGroup.visible = labelsOn;
  }, [labelsOn, model, resetTick]);

  const resetView = () => {
    const s = sceneRef.current;
    if (!s) return;
    s.camera.position.copy(s.home);
    s.focus = new THREE.Vector3(0, -0.45, -0.15);
    setSelectedKey(null);
  };

  const legend: { kind: NodeKind; color: string; label: string }[] = [
    { kind: "thought", color: "#e9e7de", label: "خواطر" },
    { kind: "entity", color: "#38bdf8", label: "روابط" },
    { kind: "root", color: "#ffb020", label: "أصول" },
    { kind: "branch", color: "#4ade80", label: "فروع" },
  ];
  const listNodes = model.nodes.filter((n) => n.kind === "entity" || n.kind === "thought");

  return (
    <OneScreen maxWidth="100%" className="bg-[var(--bg)] text-[var(--text)]">
      {/* Header chassis */}
      <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center gap-2 px-3 pt-3 sm:px-5">
        <button type="button" onClick={onClose} className="key flex items-center gap-1.5 px-3 py-2 text-sm"
          aria-label="رجوع إلى خواطرك">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M9 6l6 6-6 6" />
          </svg>
          خواطري
        </button>
        <span className="flex items-center gap-2 text-lg font-bold">
          <span aria-hidden>🧠</span> العقل
        </span>
        <span className="silk hidden sm:inline">خطوط مضيئة بشكل الدماغ — الكهرب ما يوصل إلا وين فيه أفكار</span>
        <span className="flex-1" />
        <dl className="lcd mono flex items-center gap-4 px-4 py-2 text-center text-sm" dir="ltr" aria-label="عدادات العقل">
          {([["CELLS", counts.thought], ["HUBS", counts.entity], ["NERVES", model.edges.length]] as const)
            .map(([label, n]) => (
              <div key={label} className="flex flex-col leading-tight">
                <dd className="text-base font-semibold">{String(n).padStart(2, "0")}</dd>
                <dt className="text-[9px] tracking-[0.18em] opacity-70">{label}</dt>
              </div>
            ))}
        </dl>
      </div>

      {/* The brain screen */}
      <OneScreen.Fill className="mx-auto w-full max-w-5xl px-3 pt-3 sm:px-5">
        <div className="brain-screen relative h-full min-h-64 overflow-hidden rounded-[var(--radius)] border border-[var(--border)] shadow-[inset_0_2px_18px_rgba(0,0,0,0.8),inset_0_-1px_0_var(--hi)]">
          <div ref={mountRef} className="absolute inset-0" role="img"
            aria-label={`دماغ من خطوط مضيئة فيه ${counts.thought} خاطرة و${counts.entity} رابط و${counts.root} أصل و${counts.branch} فرع. الخطوط ما تشتعل إلا حيث فيه أفكار. اسحب للتدوير واضغط أي عقدة لعرضها.`} />
          <div aria-hidden className="brain-scanlines pointer-events-none absolute inset-0" />
          {counts.thought === 0 && (
            <div className="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center px-4">
              <p className="lcd px-4 py-2.5 text-center text-sm font-medium">
                العقل مظلم بعد — اكتب أول خاطرة ويوصله الكهرب
              </p>
            </div>
          )}
          {sceneError && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
              <p className="font-semibold text-[#ffb020]">{sceneError}</p>
              <button type="button" className="key px-4 py-2" onClick={() => setResetTick((v) => v + 1)}>
                جرّب مرة ثانية
              </button>
            </div>
          )}
        </div>
      </OneScreen.Fill>

      {/* Controls + selection */}
      <div className="mx-auto w-full max-w-5xl px-3 pb-3 pt-3 sm:px-5">
        {selected ? (
          <div className="plate flex flex-wrap items-center gap-3 p-3" role="status">
            <span className="lamp" style={{ background: selected.color, color: selected.color }} aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="silk">{NODE_LABELS[selected.kind]}</span>
              <span className="block truncate font-semibold">{selected.label}</span>
              <span className="block truncate text-sm text-[var(--dim)]">{selected.sub}</span>
            </span>
            <button type="button" className="key key-amber px-4 py-2.5 text-sm"
              onClick={() => {
                if (selected.kind === "entity") onOpenEntity(selected.refId);
                else if (selected.thoughtId !== null) onOpenThought(selected.thoughtId);
              }}>
              {selected.kind === "entity" ? "افتح الرابط" : "افتح الخاطرة"}
            </button>
            <button type="button" className="key px-3 py-2.5 text-sm" aria-label="إلغاء تحديد العقدة"
              onClick={() => setSelectedKey(null)}>
              إلغاء
            </button>
          </div>
        ) : (
          <p className="px-1 text-sm text-[var(--dim)]">
            اسحب للتدوير، وقرّب بإصبعين، واضغط أي عقدة لعرضها. المناطق المظلمة ما وصلها كهرب بعد — ما فيها أفكار.
          </p>
        )}

        {listOpen && listNodes.length > 0 && (
          <div className="plate mt-3 max-h-36 overflow-y-auto p-2.5" role="group" aria-label="كل عقد العقل">
            <div className="flex flex-wrap gap-1.5">
              {listNodes.map((n) => (
                <button key={n.key} type="button" aria-pressed={selectedKey === n.key}
                  aria-label={`حدّد ${NODE_LABELS[n.kind]}: ${n.label.slice(0, 50)}`}
                  onClick={() => setSelectedKey(n.key)}
                  className={`key flex max-w-full items-center gap-1.5 px-2.5 py-1.5 text-sm ${selectedKey === n.key ? "key-on" : ""}`}>
                  <span className="lamp" style={{ background: n.color, color: n.color }} aria-hidden />
                  <span className="truncate">{n.label.length > 34 ? `${n.label.slice(0, 34)}…` : n.label}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" aria-pressed={rotating} onClick={() => setRotating((v) => !v)}
            className={`key px-3 py-2 text-sm ${rotating ? "key-on" : ""}`}>
            التدوير
          </button>
          <button type="button" aria-pressed={labelsOn} onClick={() => setLabelsOn((v) => !v)}
            className={`key px-3 py-2 text-sm ${labelsOn ? "key-on" : ""}`}>
            الأسماء
          </button>
          <button type="button" onClick={resetView} className="key px-3 py-2 text-sm">
            إعادة العرض
          </button>
          {listNodes.length > 0 && (
            <button type="button" aria-expanded={listOpen} onClick={() => setListOpen((v) => !v)}
              className={`key px-3 py-2 text-sm ${listOpen ? "key-on" : ""}`}>
              كل العقد <span className="mono text-xs text-[var(--dim)]">{listNodes.length}</span>
            </button>
          )}
          <span className="flex-1" />
          <ul className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm" aria-label="دليل العقل">
            {legend.map(({ kind, color, label }) => (
              <li key={kind} className="flex items-center gap-1.5">
                <span className={`lamp ${counts[kind] === 0 ? "lamp-off" : ""}`}
                  style={{ background: color, color }} aria-hidden />
                {label} <span className="mono text-xs text-[var(--dim)]">{counts[kind]}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </OneScreen>
  );
}

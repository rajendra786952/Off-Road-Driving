// Draws one frame of a run into a Skia canvas. Static things (terrain chunks
// with their decoration, the car body, backdrops, liquids) are recorded once
// into pictures or paths and reused; a frame is a few dozen draw calls.
import { FilterMode, MipmapMode, Skia, TileMode, type SkCanvas, type SkImage, type SkPaint, type SkPath, type SkPicture } from '@shopify/react-native-skia';
import { DEG, fill, hardFill, mix, poly, record, rect, rrect, shade, stroke, tmpRect } from './gfx';
import { drawPictureAt, getCarArt, type CarArt } from './car';
import { BACKDROP_PERIOD, backdropImage, backdropPicture, cloudPicture, drawDecor, foregroundPicture, type BackdropLayer } from './decor';
import { CHUNK_SIZE, PX_PER_METER, SPAWN_X } from '../core/constants';
import { SEGMENT } from '../core/terrain';
import { hashFloat } from '../core/rng';
import type { Feature } from '../core/features';
import { PENDULUM_TOP, type Chunk, type GameEvent, type GameWorld, type Prop } from '../core/world';
import type { DecorType, Theme, ThemeId } from '../data/themes';

/** One slot of the particle pool. The slots are created once and reused for the whole run. */
interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  size: number;
  grav: number;
  paint: SkPaint;
}

const SMALL_DECOR: DecorType[] = ['bush', 'rock', 'reed', 'cone'];
/** What the surface of the ground is made of in each world. */
const SURFACE: Record<ThemeId, 'tufts' | 'sand' | 'snow' | 'asphalt' | 'ash'> = {
  countryside: 'tufts', forest: 'tufts', desert: 'sand', mountains: 'tufts', snow: 'snow',
  jungle: 'tufts', swamp: 'tufts', city: 'asphalt', canyon: 'sand', volcano: 'ash',
};
const MAX_PARTICLES = 90;
/** Hazards that get a warning sign a little before them. */
const WARNED = new Set<Feature['type']>(['gap', 'ramp', 'falling', 'pendulum', 'seesaw', 'drop']);

export class SceneRenderer {
  private world: GameWorld;
  private th: Theme;
  private art: CarArt;
  private chunkPics = new Map<number, SkPicture>();
  private chunkVersion = -1;
  private liquidPaths = new Map<number, SkPath>();
  /** Three parallax layers of far scenery, each recorded once. */
  private layers: { image: SkImage | null; top: number; pic: SkPicture | null }[];
  private cloudPic: SkPicture;
  private fgPic: SkPicture;
  private beam: SkPicture | null = null;
  private dustClock = 0;
  /**
   * Lighter scenery for a phone that cannot hold 60 frames a second (set by the frame pacer): the middle mountain
   * layer and the foreground grass are skipped. They are the largest areas drawn on top of each other.
   */
  lite = false;
  private skyPic: SkPicture | null = null;
  private skyW = 0;
  private skyH = 0;
  /** Artwork recorded once and then only placed: see stamp(). */
  private stamps = new Map<string, SkPicture>();
  /** Fixed pool: slots [0, liveParticles) are in use. Nothing is allocated or freed while driving. */
  private particles: Particle[] = [];
  private liveParticles = 0;
  private recycle = 0;
  private propPics = new WeakMap<Prop, SkPicture>();
  // paints used every frame, looked up once
  private readonly strutPaint = stroke('#2b3238', 5);
  private readonly cloudPaint = fill('#ffffff', 0.88);
  private readonly ropePaint = stroke('#16181c', 4);
  private readonly shadowNear = fill('#000000', 0.2);
  private readonly shadowFar = fill('#000000', 0.1);
  private readonly particlePaints = new Map<string, SkPaint>();
  private readonly liquidPaints = new Map<number, { fill: SkPaint; edge: SkPaint; level: number; marks: SkPath; markPaint: SkPaint; gloss: SkPaint }>();
  private clouds: { x: number; y: number; s: number; drift: number }[] = [];
  private shake = 0;
  private camX = 0;
  private camY = 0;
  private zoom = 1;
  private snap = true;

  constructor(world: GameWorld) {
    this.world = world;
    this.th = world.theme;
    this.art = getCarArt(world.spec);
    this.layers = ([0, 1, 2] as BackdropLayer[]).map((l) => {
      const baked = backdropImage(this.th.backdrop, l, this.th);
      return baked ? { image: baked.image, top: baked.top, pic: null } : { image: null, top: 0, pic: backdropPicture(this.th.backdrop, l, this.th) };
    });
    this.cloudPic = cloudPicture(this.th);
    this.fgPic = foregroundPicture(this.th);
    const blank = fill('#ffffff');
    for (let i = 0; i < MAX_PARTICLES; i++) this.particles.push({ x: 0, y: 0, vx: 0, vy: 0, life: 0, max: 1, size: 0, grav: 0, paint: blank });
    for (let i = 0; i < 6; i++) {
      this.clouds.push({ x: hashFloat(77, i) * 1600 - 200, y: 30 + hashFloat(78, i) * 150, s: 0.6 + hashFloat(79, i) * 0.7, drift: 4 + hashFloat(80, i) * 10 });
    }
  }

  /** After a checkpoint restart the camera jumps instead of gliding. */
  resetCamera(): void {
    this.snap = true;
  }

  // ---------------------------------------------------------------- events -> effects
  onEvent(e: GameEvent): void {
    switch (e.type) {
      case 'coin':
        this.emit(e.x, e.y, 5, { color: '#ffd23f', speed: 2.6, life: 380, size: 3.5, grav: 0.12 });
        break;
      case 'fuel':
        this.emit(e.x, e.y, 8, { color: '#8dff9b', speed: 2.2, life: 480, size: 4, grav: -0.03 });
        break;
      case 'dust':
        this.emit(e.x, e.y, e.n, { color: shade(this.th.dirt, 0.25), speed: 1, life: 480, size: 6, grav: -0.02, back: true });
        break;
      case 'splash':
        this.emit(e.x, e.y, 14, { color: e.kind === 'mud' ? this.th.mud : this.th.water, speed: 3.6, life: 620, size: 5, grav: 0.16, up: true });
        break;
      case 'smash':
        this.shake = Math.max(this.shake, e.kind === 'rock' ? 5.5 : 3.8);
        this.emit(e.x, e.y, 10, { color: e.kind === 'barrel' ? '#c0392b' : e.kind === 'crate' || e.kind === 'log' ? '#b9853f' : this.th.rock, speed: 3.6, life: 560, size: 6, grav: 0.18 });
        break;
      case 'land':
        this.shake = Math.max(this.shake, e.intensity * 7);
        if (e.intensity > 0.25) {
          // a burst of dirt and soft dust puff kicked up under each wheel
          const v = this.world.vehicle;
          const col = this.surfaceColor(v.x);
          const puff = shade(col, 0.35);
          for (const w of v.wheels) {
            const count = 4 + Math.round(e.intensity * 8);
            this.emit(w.position.x, w.position.y + v.spec.wheel.r - 2, count, { color: col, speed: 1.9 + e.intensity * 1.6, life: 560, size: 6.5, grav: -0.01, up: true });
            this.emit(w.position.x, w.position.y + v.spec.wheel.r - 4, 2 + Math.round(e.intensity * 3), { color: puff, speed: 1.3 + e.intensity, life: 480, size: 7.5, grav: -0.025, up: true });
          }
        }
        break;
      case 'stunt':
        if (e.points) {
          const p = this.world.vehicle.chassis.position;
          this.emit(p.x, p.y - 20, e.grade === 'perfect' ? 22 : 12, { color: e.grade === 'perfect' ? '#ffd23f' : '#8dff9b', speed: 3.4, life: 650, size: 4, grav: 0.1 });
        }
        break;
      case 'damage':
        if (e.added > 0) this.shake = Math.max(this.shake, 6 + e.added * 0.15);
        break;
      case 'end':
        if (e.reason !== 'win') {
          this.shake = 12;
          const v = this.world.vehicle;
          this.emit(v.x, v.y, 16, { color: '#ffb347', speed: 4.2, life: 520, size: 4, grav: 0.2 });
        }
        break;
    }
  }

  private emit(x: number, y: number, n: number, o: { color: string; speed: number; life: number; size: number; grav: number; back?: boolean; up?: boolean }): void {
    let paint = this.particlePaints.get(o.color);
    if (!paint) {
      paint = fill(o.color);
      this.particlePaints.set(o.color, paint);
    }
    for (let i = 0; i < n; i++) {
      // a free slot, or (pool full) one of the slots in use, taken in turn
      let p: Particle;
      if (this.liveParticles < MAX_PARTICLES) p = this.particles[this.liveParticles++];
      else {
        p = this.particles[this.recycle];
        this.recycle = (this.recycle + 1) % MAX_PARTICLES;
      }
      const a = o.back ? Math.PI + 0.2 + Math.random() * 1.1 : o.up ? -Math.PI * (0.2 + Math.random() * 0.6) : Math.random() * Math.PI * 2;
      const sp = o.speed * (0.4 + Math.random() * 0.8);
      p.x = x;
      p.y = y;
      p.vx = Math.cos(a) * sp;
      p.vy = Math.sin(a) * sp - (o.back ? 0 : 0.6);
      p.life = p.max = o.life;
      p.size = o.size;
      p.grav = o.grav;
      p.paint = paint;
    }
  }

  // ---------------------------------------------------------------- per-frame update
  update(dtMs: number, W: number, H: number): void {
    const scale = Math.min(H / 540, W / 720) * this.zoom;
    const viewW = W / scale;
    const viewH = H / scale;
    const v = this.world.vehicle;
    const vx = v.chassis.velocity.x;
    const lead = Math.max(-60, Math.min(220, vx * 18));
    const tx = v.x + lead - viewW * 0.31;
    const ty = v.y - viewH * 0.56;
    const k = this.snap ? 1 : 1 - Math.pow(0.002, dtMs / 1000); // frame-rate independent smoothing
    this.camX += (tx - this.camX) * k;
    this.camY += (ty - this.camY) * k;
    // the view widens at speed and while airborne so landings and steep hazards are readable in time
    const airZoom = this.world.stunts.airSteps > 10 ? 0.07 : 0;
    const targetZoom = 1 - Math.min(0.23, Math.min(1, Math.abs(vx) / 22) * 0.16 + airZoom);
    this.zoom += (targetZoom - this.zoom) * (this.snap ? 1 : k);
    this.snap = false;

    const f = dtMs / 16.667;
    for (let i = this.liveParticles - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dtMs;
      if (p.life <= 0) {
        // hand the slot back: swap it with the last one in use
        const last = --this.liveParticles;
        this.particles[i] = this.particles[last];
        this.particles[last] = p;
        continue;
      }
      p.vy += p.grav * f;
      p.x += p.vx * f;
      p.y += p.vy * f;
    }
    for (const c of this.clouds) {
      c.x -= (c.drift * dtMs) / 1000;
      if (c.x < -300) c.x = 1700;
    }
    // kick up dirt/mud/snow/sand/sparks behind grounded wheels when accelerating or moving fast
    this.dustClock -= dtMs;
    const gasKick = this.world.throttleActive;
    if (this.dustClock <= 0 && this.world.state === 'playing' && (gasKick || Math.abs(vx) > 3)) {
      this.dustClock = gasKick ? 55 : 95;
      const col = this.surfaceColor(v.x);
      const backDir = vx >= -0.4;
      for (let i = 0; i < v.wheels.length; i++) {
        const w = v.wheels[i];
        const isRear = i === 0;
        if (!isRear && Math.abs(vx) <= 3) continue;
        const foot = w.position.y + v.spec.wheel.r;
        if (Math.abs(foot - this.world.groundY(w.position.x)) < 10) {
          const px = w.position.x - (backDir ? 1 : -1) * (v.spec.wheel.r * 0.45);
          const count = isRear && gasKick ? 2 : 1;
          this.emit(px, foot - 3, count, { color: col, speed: isRear && gasKick ? 1.55 : 0.9, life: isRear && gasKick ? 460 : 400, size: isRear && gasKick ? 5.2 : 4.2, grav: -0.015, back: backDir });
          // asphalt burnout or volcano ember sparks under heavy rear-wheel throttle
          if (isRear && gasKick && (this.th.id === 'volcano' || (this.th.id === 'city' && Math.abs(vx) < 9)) && Math.random() < 0.45) {
            this.emit(px, foot - 2, 1, { color: this.th.id === 'volcano' ? '#ff7b29' : '#ffd166', speed: 2.3, life: 260, size: 2.8, grav: 0.08, back: backDir });
          }
        }
      }
    }
    this.shake *= Math.pow(0.004, dtMs / 1000);
  }

  // ---------------------------------------------------------------- cached geometry
  private syncChunks(): void {
    const w = this.world;
    if (this.chunkVersion === w.chunkVersion) return;
    this.chunkVersion = w.chunkVersion;
    for (const i of [...this.chunkPics.keys()]) if (!w.chunks.has(i)) this.chunkPics.delete(i);
    for (const [i, chunk] of w.chunks) if (!this.chunkPics.has(i)) this.chunkPics.set(i, this.recordChunk(chunk));
  }

  private recordChunk(chunk: Chunk): SkPicture {
    const th = this.th;
    const w = this.world;
    const x0 = chunk.index * CHUNK_SIZE;
    const ys = chunk.ys;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const y of ys) {
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const bottom = maxY + 1500;

    return record(CHUNK_SIZE + 400, bottom - minY + 500, (c) => {
      const seed = w.level.terrain.seed;
      const decor: { x: number; type: DecorType; s: number; v: number }[] = [];
      for (let j = 0; j < 6; j++) {
        const x = x0 + hashFloat(seed + 77 + j, chunk.index) * CHUNK_SIZE;
        if (x < 360 || x > w.finishX - 120) continue;
        if (w.features.some((f) => f.type !== 'checkpoint' && f.type !== 'hill' && x > f.a - 60 && x < f.b + 60)) continue;
        const type = th.decor[Math.floor(hashFloat(seed + 88 + j, chunk.index) * th.decor.length)];
        decor.push({ x, type, s: 0.8 + hashFloat(seed + 99 + j, chunk.index) * 0.55, v: hashFloat(seed + 55 + j, chunk.index) });
      }
      const place = (d: (typeof decor)[number]) => {
        c.save();
        c.translate(d.x, w.surfaceY(d.x) + 6);
        c.scale(d.s, d.s);
        drawDecor(c, d.type, th, d.v);
        c.restore();
      };
      for (const d of decor) if (!SMALL_DECOR.includes(d.type)) place(d);

      const top: number[] = [];
      for (let i = 0; i < ys.length; i++) top.push(x0 + i * SEGMENT, ys[i]);
      const body = (offset: number) => {
        const pts: number[] = [];
        for (let i = 0; i < ys.length; i++) pts.push(x0 + i * SEGMENT, ys[i] + offset);
        // one pixel of overlap hides the hairline between neighbouring chunks
        pts.push(x0 + CHUNK_SIZE + 1, ys[ys.length - 1] + offset, x0 + CHUNK_SIZE + 1, bottom, x0, bottom);
        return poly(pts);
      };
      // earth in bands: lighter near the top, darker with depth
      c.drawPath(body(0), hardFill(th.dirt));
      c.drawPath(body(46), hardFill(shade(th.dirt, -0.09)));
      c.drawPath(body(90), hardFill(th.dirtDeep));
      c.drawPath(body(230), hardFill(shade(th.dirtDeep, -0.22)));
      const yAt = (x: number) => {
        const f = Math.max(0, Math.min(ys.length - 1.001, (x - x0) / SEGMENT));
        const i = Math.floor(f);
        return ys[i] + (ys[i + 1] - ys[i]) * (f - i);
      };
      const style = SURFACE[th.id];
      const seed2 = seed + chunk.index * 131;
      // stones and pebbles buried in the earth (two paths = two draw calls for all of them)
      const lightStones = Skia.PathBuilder.Make();
      const darkStones = Skia.PathBuilder.Make();
      for (let j = 0; j < 34; j++) {
        const x = x0 + hashFloat(seed2, j) * CHUNK_SIZE;
        const y = yAt(x) + 26 + hashFloat(seed2 + 1, j) * 190;
        const r = 2 + hashFloat(seed2 + 2, j) * 5;
        (j % 3 ? darkStones : lightStones).addCircle(x, y, r);
      }
      c.drawPath(lightStones.detach(), fill(shade(th.dirt, 0.22), 0.55));
      c.drawPath(darkStones.detach(), fill(shade(th.dirtDeep, -0.3), 0.5));
      // grass / road surface: skipped on the walls of a hole
      const grass = fill(th.grass);
      const lip = fill('#000000', 0.2);
      const edge = stroke(th.grassLight, 5);
      for (let i = 0; i < ys.length - 1; i++) {
        if (Math.abs(ys[i + 1] - ys[i]) > 110) continue;
        const ax = x0 + i * SEGMENT;
        c.drawPath(poly([ax, ys[i] + 15, ax + SEGMENT + 0.6, ys[i + 1] + 15, ax + SEGMENT + 0.6, ys[i + 1] + 23, ax, ys[i] + 23]), lip); // shadow under the grass
        c.drawPath(poly([ax, ys[i], ax + SEGMENT + 0.6, ys[i + 1], ax + SEGMENT + 0.6, ys[i + 1] + 16, ax, ys[i] + 16]), grass);
        c.drawLine(ax, ys[i], ax + SEGMENT, ys[i + 1], edge);
      }
      // surface texture that gives each world its own ground
      const tex = Skia.PathBuilder.Make();
      const tex2 = Skia.PathBuilder.Make();
      for (let x = x0 + 4; x < x0 + CHUNK_SIZE - 4; x += style === 'asphalt' ? 46 : style === 'tufts' ? 9 : 17) {
        const y = yAt(x);
        if (Math.abs(yAt(x + 6) - yAt(x - 6)) > 70) continue;
        const k = hashFloat(seed2 + 5, x);
        if (style === 'tufts') {
          const h = 5 + k * 9;
          (k > 0.5 ? tex : tex2).addPath(poly([x, y + 1, x + (k - 0.5) * 8, y - h, x + 5, y + 1]));
        } else if (style === 'asphalt') {
          tex.addPath(poly([x, y + 6, x + 24, yAt(x + 24) + 6, x + 24, yAt(x + 24) + 9.5, x, y + 9.5])); // centre-line dash
        } else if (style === 'sand') {
          tex.addPath(poly([x, y + 8 + k * 6, x + 12, yAt(x + 12) + 7 + k * 6, x + 12, yAt(x + 12) + 8.6 + k * 6, x, y + 9.6 + k * 6])); // wind ripple
          if (k > 0.8) tex2.addCircle(x, y - 1, 1.6);
        } else if (style === 'snow') {
          if (k > 0.5) tex.addCircle(x, y - 1, 2 + k * 3); // drift bumps
          else tex2.addCircle(x, y + 8 + k * 30, 1.4); // sparkle in the snow
        } else {
          if (k > 0.82) tex.addPath(poly([x, y + 10, x + 5, y + 20 + k * 40, x + 9, y + 12, x + 7, y + 30 + k * 30, x + 2, y + 18])); // glowing crack
          else if (k > 0.5) tex2.addCircle(x, y + 3 + k * 6, 1.8);
        }
      }
      if (style === 'tufts') {
        c.drawPath(tex.detach(), fill(th.grassLight));
        c.drawPath(tex2.detach(), fill(shade(th.grass, -0.15)));
      } else if (style === 'asphalt') {
        c.drawPath(tex.detach(), fill(th.grassLight, 0.8));
        tex2.detach();
      } else if (style === 'sand') {
        c.drawPath(tex.detach(), fill(shade(th.dirtDeep, -0.1), 0.35));
        c.drawPath(tex2.detach(), fill(th.grassLight));
      } else if (style === 'snow') {
        c.drawPath(tex.detach(), fill('#ffffff'));
        c.drawPath(tex2.detach(), fill('#ffffff', 0.85));
      } else {
        c.drawPath(tex.detach(), fill(th.grassLight, 0.9));
        c.drawPath(tex2.detach(), fill(shade(th.rock, 0.2), 0.7));
      }
      for (const d of decor) if (SMALL_DECOR.includes(d.type)) place(d);
    }, x0 - 200, minY - 400);
  }

  private liquidPath(f: Feature): SkPath {
    let p = this.liquidPaths.get(f.id);
    if (!p) {
      const w = this.world;
      const level = w.surfaceY(f.a - 10) + 6;
      const pts: number[] = [f.a - 6, level, f.b + 6, level];
      for (let x = f.b; x >= f.a; x -= SEGMENT) pts.push(x, Math.max(level, w.surfaceY(x)) + 3);
      p = poly(pts);
      this.liquidPaths.set(f.id, p);
    }
    return p;
  }

  // ---------------------------------------------------------------- frame
  draw(c: SkCanvas, W: number, H: number, timeMs: number): void {
    const w = this.world;
    const th = this.th;
    const base = Math.min(H / 540, W / 720);
    const s = base * this.zoom;
    const viewW = W / s;
    const viewH = H / s;
    this.syncChunks();

    this.drawSky(c, W, H, base);

    // ---- world
    c.save();
    c.scale(s, s);
    const shx = this.shake > 0.3 ? (Math.random() - 0.5) * this.shake : 0;
    const shy = this.shake > 0.3 ? (Math.random() - 0.5) * this.shake : 0;
    c.translate(-this.camX + shx, -this.camY + shy);
    const left = this.camX - 80;
    const right = this.camX + viewW + 80;

    // fixed rocks go under the ground so only their tops show
    for (const p of w.props) if (p.kind === 'rock') this.drawProp(c, p);
    for (const [i, pic] of this.chunkPics) {
      const cx0 = i * CHUNK_SIZE;
      if (cx0 > right + 200 || cx0 + CHUNK_SIZE < left - 200) continue;
      c.drawPicture(pic);
    }

    for (const f of w.features) {
      if (f.x1 < left - 200 || f.x0 > right + 200) continue;
      if (f.type === 'checkpoint') this.drawFlag(c, f.a, w.passed.has(f.id));
      else if (f.type === 'bridge' || f.type === 'platform') this.drawPosts(c, f);
      else if (f.type === 'seesaw') this.drawPivot(c, f);
      else if (f.type === 'pendulum') this.drawGantry(c, f);
      if (WARNED.has(f.type)) this.drawWarning(c, f.type === 'drop' ? f.a - 220 : f.a - 430, f.type);
    }
    this.drawFinish(c);

    for (const p of w.props) if (p.kind !== 'rock' && p.body.position.x > left - 60 && p.body.position.x < right + 60) this.drawProp(c, p);
    this.drawPickups(c, left, right, timeMs);
    this.drawVehicle(c);

    for (let i = 0; i < this.liveParticles; i++) {
      const p = this.particles[i];
      c.drawCircle(p.x, p.y, p.size * (0.4 + 0.6 * (p.life / p.max)), p.paint);
    }

    for (const f of w.features) {
      if ((f.type !== 'mud' && f.type !== 'water') || f.b < left || f.a > right) continue;
      let lp = this.liquidPaints.get(f.id);
      if (!lp) {
        const mud = f.type === 'mud';
        const col = mud ? mix(th.mud, '#8a6a44', 0.28) : th.water;
        const level = w.surfaceY(f.a - 10) + 6;
        // bubbles in mud, ripples and a glint on water: one path each, built once
        const marks = Skia.PathBuilder.Make();
        for (let x = f.a + 10; x < f.b - 10; x += mud ? 26 : 34) {
          const k = hashFloat(f.id * 7 + 3, x);
          if (mud) marks.addCircle(x, level + 10 + k * 26, 2 + k * 3.5);
          else marks.addPath(poly([x, level + 8 + k * 30, x + 16, level + 8 + k * 30, x + 16, level + 10 + k * 30, x, level + 10 + k * 30]));
        }
        lp = {
          fill: fill(col, mud ? 0.94 : 0.66),
          edge: stroke(shade(col, mud ? 0.5 : 0.45), 3.5, 0.9),
          level,
          marks: marks.detach(),
          markPaint: fill(mud ? shade(col, 0.4) : '#ffffff', mud ? 0.55 : 0.4),
          gloss: stroke('#ffffff', 2, mud ? 0.28 : 0.45),
        };
        this.liquidPaints.set(f.id, lp);
      }
      c.drawPath(this.liquidPath(f), lp.fill);
      c.drawPath(lp.marks, lp.markPaint);
      c.drawLine(f.a - 4, lp.level, f.b + 4, lp.level, lp.edge);
      c.drawLine(f.a + 6, lp.level + 4, f.b - 6, lp.level + 4, lp.gloss);
    }
    c.restore();
    if (!this.lite) this.drawForeground(c, W, H, base);
  }

  private drawSky(c: SkCanvas, W: number, H: number, base: number): void {
    const th = this.th;
    if (!this.skyPic || this.skyW !== W || this.skyH !== H) {
      this.skyW = W;
      this.skyH = H;
      // gradient, stars, sun and glow never change: one picture, one draw call per frame
      this.skyPic = record(W, H, (k) => {
        const sky = Skia.Paint();
        sky.setShader(Skia.Shader.MakeLinearGradient({ x: 0, y: 0 }, { x: 0, y: H }, [Skia.Color(th.skyTop), Skia.Color(th.skyBottom)], null, TileMode.Clamp));
        k.drawRect(tmpRect(0, 0, W, H), sky);
        if (th.night) {
          const star = fill('#ffffff', 0.8);
          for (let i = 0; i < 40; i++) k.drawCircle(hashFloat(5, i) * W, hashFloat(6, i) * H * 0.55, 0.8 + hashFloat(7, i) * 1.4, star);
        }
        const sunX = W - 150 * base;
        const sunY = 105 * base;
        k.drawCircle(sunX, sunY, 74 * base, fill(th.sun, 0.14));
        k.drawCircle(sunX, sunY, 42 * base, fill(th.sun, 0.95));
        if (th.backdrop === 'volcano') k.drawCircle(W * 0.5, H * 0.6, 260 * base, fill('#ff5a1a', 0.07));
      });
    }
    c.drawPicture(this.skyPic);

    if (!th.night) {
      // clouds drift on their own and also slide with the camera, slowly (they are far away)
      for (const cl of this.clouds) {
        const x = ((cl.x * base - this.camX * 0.02 * base) % (W + 500) + (W + 500)) % (W + 500) - 150;
        c.save();
        c.translate(x, cl.y * base);
        c.scale(cl.s * base, cl.s * base);
        c.drawPicture(this.cloudPic);
        c.restore();
      }
    }

    // three layers of scenery that move at different speeds: far mountains, mid ranges, near trees and hills
    const dy = this.camY - 80;
    this.drawLayer(c, 0, 0.05, H * 0.56 - Math.max(-60, Math.min(36, dy * 0.05)) * base, W, base);
    if (!this.lite) this.drawLayer(c, 1, 0.12, H * 0.64 - Math.max(-90, Math.min(48, dy * 0.09)) * base, W, base);
    this.drawLayer(c, 2, 0.24, H * 0.72 - Math.max(-120, Math.min(64, dy * 0.14)) * base, W, base);
  }

  private drawLayer(c: SkCanvas, layer: number, par: number, y: number, W: number, base: number): void {
    const period = BACKDROP_PERIOD * base;
    let x = -(((this.camX * par * base) % period) + period) % period;
    const lay = this.layers[layer];
    for (; x < W; x += period) {
      c.save();
      c.translate(x, y);
      c.scale(base, base);
      if (lay.image) c.drawImageOptions(lay.image, 0, -lay.top, FilterMode.Linear, MipmapMode.None, null);
      else if (lay.pic) c.drawPicture(lay.pic);
      c.restore();
    }
  }

  /** Dark grass or rocks along the bottom of the screen, scrolling faster than the ground: depth. */
  private drawForeground(c: SkCanvas, W: number, H: number, base: number): void {
    const period = 900 * base;
    let x = -(((this.camX * 1.35 * base) % period) + period) % period;
    for (; x < W; x += period) {
      c.save();
      c.translate(x, H - 74 * base);
      c.scale(base, base);
      c.drawPicture(this.fgPic);
      c.restore();
    }
  }

  private surfaceColor(_x: number): string {
    if (this.world.inLiquid === 'mud') return this.th.mud;
    if (this.world.inLiquid === 'water') return this.th.water;
    const kind = SURFACE[this.th.id];
    if (kind === 'snow') return '#eef4fa';
    if (kind === 'sand') return shade(this.th.dirt, 0.35);
    if (kind === 'asphalt') return '#8d99ae';
    if (kind === 'ash') return '#5c5552';
    return shade(this.th.dirt, 0.25);
  }

  private drawVehicle(c: SkCanvas): void {
    const w = this.world;
    const v = w.vehicle;
    const ch = v.chassis;
    const strut = this.strutPaint;
    for (let i = 0; i < v.constraints.length; i++) {
      const wheel = v.wheels[i < 2 ? 0 : 1];
      // Matter rotates constraint.pointA in place every step, so it is already
      // the chassis-relative offset in world orientation.
      const p = v.constraints[i].pointA;
      c.drawLine(ch.position.x + p.x, ch.position.y + p.y, wheel.position.x, wheel.position.y, strut);
    }
    // soft shadow on the ground under the car; it fades and shrinks as the car leaves the ground
    const gy = w.surfaceY(ch.position.x);
    const lift = Math.max(0, gy - (ch.position.y + v.spec.body.h / 2 + v.spec.wheel.r));
    if (lift < 220) {
      const k = 1 - lift / 220;
      const tilt = Math.atan2(w.surfaceY(ch.position.x + 40) - w.surfaceY(ch.position.x - 40), 80);
      c.save();
      c.translate(ch.position.x, gy + 4);
      c.rotate(tilt * DEG, 0, 0);
      const sw = v.spec.body.w * (1.15 + v.spec.wheel.r / 90) * (0.7 + 0.3 * k);
      c.drawOval(tmpRect(-sw / 2, -5, sw, 11), fill('#000000', Math.round(k * 5) / 5 * 0.3));
      c.restore();
    }
    // headlights in the dark worlds
    if (this.th.night) {
      if (!this.beam) {
        this.beam = record(420, 200, (k) => {
          const p = Skia.Paint();
          p.setShader(Skia.Shader.MakeLinearGradient({ x: 0, y: 0 }, { x: 400, y: 0 }, [Skia.Color('#fff2b0cc'), Skia.Color('#fff2b000')], null, TileMode.Clamp));
          k.drawPath(poly([0, 0, 400, -70, 400, 80]), p);
          k.drawCircle(0, 0, 16, fill('#fff2b0', 0.4));
        }, -10, -100);
      }
      const hw = v.spec.body.w / 2 - 4;
      const ly = -v.spec.body.h * 0.25 + 3;
      const cs = Math.cos(ch.angle);
      const sn = Math.sin(ch.angle);
      drawPictureAt(c, this.beam, ch.position.x + cs * hw - sn * ly, ch.position.y + sn * hw + cs * ly, ch.angle);
    }
    drawPictureAt(c, this.art.body, ch.position.x, ch.position.y, ch.angle);
    for (const wheel of v.wheels) drawPictureAt(c, this.art.wheel, wheel.position.x, wheel.position.y, wheel.angle);
  }

  /**
   * Draw a piece of fixed artwork at a position. The shapes are recorded into a
   * picture the first time and replayed afterwards, so a crate or a warning sign
   * costs one draw call per frame instead of one per shape, and builds no paths.
   */
  private stamp(c: SkCanvas, key: string, x: number, y: number, angle: number, draw: (k: SkCanvas) => void): void {
    let pic = this.stamps.get(key);
    if (!pic) {
      pic = record(760, 800, draw, -380, -440);
      this.stamps.set(key, pic);
    }
    drawPictureAt(c, pic, x, y, angle);
  }

  private drawPickups(c: SkCanvas, left: number, right: number, timeMs: number): void {
    for (const p of this.world.pickups) {
      if (p.x < left || p.x > right) continue;
      if (p.type === 'coin') {
        let pic = this.stamps.get('coin');
        if (!pic) {
          pic = record(40, 40, (k) => {
            k.drawCircle(0, 0, 13, fill('#c8961e'));
            k.drawCircle(0, 0, 10.5, fill('#ffd23f'));
            rrect(k, -2, -6, 4, 12, 2, fill('#c8961e'));
          }, -20, -20);
          this.stamps.set('coin', pic);
        }
        c.save();
        c.translate(p.x, p.y);
        c.scale(Math.abs(Math.cos(timeMs / 260 + p.phase)) * 0.8 + 0.2, 1); // spinning
        c.drawPicture(pic);
        c.restore();
      } else {
        this.stamp(c, 'fuel', p.x, p.y + Math.sin(timeMs / 300 + p.phase) * 4, 0, (k) => {
          k.drawCircle(0, 0, 24, fill('#8dff9b', 0.18));
          rrect(k, -13, -15, 26, 32, 5, fill('#d6342c'));
          rrect(k, -13, -3, 26, 8, 0, fill('#ffd23f'));
          rrect(k, -4, -21, 12, 8, 2, fill('#8f1f1a'));
        });
      }
    }
  }

  private drawFlag(c: SkCanvas, x: number, passed: boolean): void {
    this.stamp(c, passed ? 'flag-passed' : 'flag', x, this.world.surfaceY(x), 0, (k) => {
      rrect(k, -3, -96, 6, 100, 2, fill('#e8ecef'));
      k.drawPath(poly([3, -94, 54, -80, 3, -64]), fill(passed ? '#2f9e55' : '#f2742b'));
      k.drawCircle(0, -98, 5, fill('#ffd23f'));
    });
  }

  private drawFinish(c: SkCanvas): void {
    const w = this.world;
    const x = w.finishX;
    if (Math.abs(x - this.camX) > 3000) return;
    this.stamp(c, 'finish', x, w.surfaceY(x) + 4, 0, (k) => {
      const pole = fill('#e8ecef');
      rrect(k, -70, -150, 9, 150, 3, pole);
      rrect(k, 61, -150, 9, 150, 3, pole);
      const white = fill('#ffffff');
      const black = fill('#16181c');
      for (let i = 0; i < 10; i++) {
        for (let j = 0; j < 2; j++) k.drawRect(rect(-61 + i * 12.2, -150 + j * 12, 12.2, 12), (i + j) % 2 ? black : white);
      }
    });
  }

  /** Anchor posts at both ends of a bridge or platform. */
  private drawPosts(c: SkCanvas, f: Feature): void {
    let pic = this.stamps.get('posts-' + f.id);
    if (!pic) {
      const span = f.b - f.a;
      pic = record(span + 80, 80, (k) => {
        const post = fill(f.type === 'bridge' ? '#6b4a2b' : '#4a4f5c');
        rrect(k, -16, -34, 9, 40, 2, post);
        rrect(k, span + 7, -34, 9, 40, 2, post);
        if (f.type === 'bridge') {
          // hand rope
          const rope = stroke('#c9a66b', 2.5);
          k.drawLine(-12, -32, span / 2, -14, rope);
          k.drawLine(span / 2, -14, span + 12, -32, rope);
        }
      }, -40, -60);
      this.stamps.set('posts-' + f.id, pic);
    }
    drawPictureAt(c, pic, f.a, this.world.surfaceY(f.a - 10), 0);
  }

  /** Yellow diamond on a post, a little before a hazard. */
  private drawWarning(c: SkCanvas, x: number, type: Feature['type']): void {
    const icon = type === 'gap' || type === 'drop' ? 'hole' : type === 'ramp' || type === 'seesaw' ? 'ramp' : 'mark';
    const hot = type === 'falling' || type === 'pendulum';
    this.stamp(c, `warn-${icon}-${hot ? 1 : 0}`, x, this.world.surfaceY(x), 0, (k) => {
      rrect(k, -2.5, -70, 5, 74, 2, fill('#5b6470'));
      k.translate(0, -84);
      k.drawPath(poly([0, -24, 24, 0, 0, 24, -24, 0]), fill('#16181c'));
      k.drawPath(poly([0, -20, 20, 0, 0, 20, -20, 0]), fill(hot ? '#f2742b' : '#ffd23f'));
      const ink = fill('#16181c');
      if (icon === 'hole') {
        // broken road: two slabs with a hole between them
        k.drawPath(poly([-13, 3, -3, 3, -3, 8, -13, 8]), ink);
        k.drawPath(poly([5, 6, 13, 6, 13, 11, 5, 11]), ink);
        k.drawPath(poly([-2, -9, 4, -9, 1, -2]), ink);
      } else if (icon === 'ramp') {
        k.drawPath(poly([-12, 9, 12, 9, 12, -8]), ink);
      } else {
        // exclamation mark
        rrect(k, -3, -13, 6, 15, 2, ink);
        k.drawCircle(0, 9, 3.4, ink);
      }
    });
  }

  /** The stand a seesaw plank pivots on. */
  private drawPivot(c: SkCanvas, f: Feature): void {
    const h = Math.round(f.h);
    this.stamp(c, `pivot-${h}`, (f.a + f.b) / 2, this.world.surfaceY(f.a), 0, (k) => {
      k.drawPath(poly([-26, 4, 0, -h - 2, 26, 4]), fill('#4a4f5c'));
      k.drawPath(poly([-12, 4, 0, -h + 10, 12, 4]), fill('#6b7078'));
      k.drawCircle(0, -h, 6, fill('#16181c'));
    });
  }

  /** Frame and chain of a wrecking ball. */
  private drawGantry(c: SkCanvas, f: Feature): void {
    const y = this.world.surfaceY(f.a);
    const top = y - PENDULUM_TOP;
    this.stamp(c, 'gantry', f.a, y, 0, (k) => {
      const beam = stroke('#3a3f48', 9);
      k.drawLine(-78, 4, -10, -PENDULUM_TOP, beam);
      k.drawLine(78, 4, 10, -PENDULUM_TOP, beam);
      k.drawLine(-44, -PENDULUM_TOP * 0.5, 44, -PENDULUM_TOP * 0.5, stroke('#3a3f48', 5));
      rrect(k, -20, -PENDULUM_TOP - 8, 40, 14, 4, fill('#f2c94c'));
    });
    for (const p of this.world.props) {
      if (p.kind === 'ball' && p.fid === f.id) c.drawLine(f.a, top, p.body.position.x, p.body.position.y, this.ropePaint);
    }
  }

  private drawProp(c: SkCanvas, p: Prop): void {
    const b = p.body;
    // soft shadow under anything loose that is near the ground
    if (!b.isStatic && p.kind !== 'plank' && p.kind !== 'seesaw' && p.kind !== 'ball') {
      const gy = this.world.surfaceY(b.position.x);
      const lift = gy - b.position.y - p.r;
      if (lift > -6 && lift < 40) c.drawOval(tmpRect(b.position.x - p.r, gy - 3, p.r * 2, 7), lift > 16 ? this.shadowFar : this.shadowNear);
    }
    let art = this.propPics.get(p);
    if (!art) {
      art = this.propArt(p);
      this.propPics.set(p, art);
    }
    drawPictureAt(c, art, b.position.x, b.position.y, b.angle);

    // shadow on the ground where a falling rock will land
    if (p.kind === 'fallrock' && b.speed > 1.5) {
      const gy = this.world.surfaceY(b.position.x);
      if (gy - b.position.y > 60) {
        c.drawOval(tmpRect(b.position.x - p.r * 1.4, gy - 5, p.r * 2.8, 10), fill('#e0463c', 0.55));
        this.stamp(c, 'fall-mark', b.position.x, gy, 0, (k) => k.drawPath(poly([-9, -34, 9, -34, 0, -16]), fill('#e0463c', 0.9)));
      }
    }
  }

  /** The artwork of a prop. Props of the same kind and size share one picture. */
  private propArt(p: Prop): SkPicture {
    const th = this.th;
    const r = Math.round(p.r);
    const w = Math.round(p.w);
    const h = Math.round(p.h);
    const key = `${p.kind}-${r}-${w}-${h}-${p.variant % 2}`;
    const known = this.stamps.get(key);
    if (known) return known;
    const pic = record(760, 800, (k) => {
      const outline = stroke('#101216', 2, 0.55);
      switch (p.kind) {
        case 'rock':
          k.drawCircle(0, 0, r, fill(th.rock));
          k.drawCircle(-r * 0.2, -r * 0.35, r * 0.62, fill(shade(th.rock, 0.16)));
          break;
        case 'log':
          k.drawCircle(0, 0, r, fill('#7a4f28'));
          k.drawCircle(0, 0, r * 0.74, fill('#c89a5e'));
          k.drawCircle(0, 0, r * 0.46, stroke('#9a6f3a', 1.5));
          k.drawCircle(0, 0, r * 0.16, fill('#9a6f3a'));
          k.drawLine(0, 0, r * 0.7, 0, stroke('#9a6f3a', 1.5));
          k.drawCircle(0, 0, r, outline);
          break;
        case 'crate':
          rrect(k, -w / 2, -h / 2, w, h, 3, fill('#8a5f2c'));
          rrect(k, -w / 2 + 3, -h / 2 + 3, w - 6, h - 6, 2, fill('#c79552'));
          k.drawLine(-w / 2 + 4, -h / 2 + 4, w / 2 - 4, h / 2 - 4, stroke('#8a5f2c', 3));
          k.drawLine(w / 2 - 4, -h / 2 + 4, -w / 2 + 4, h / 2 - 4, stroke('#8a5f2c', 3));
          k.drawRect(rect(-w / 2, -h / 2, w, h), outline);
          break;
        case 'barrel':
          rrect(k, -w / 2, -h / 2, w, h, 7, fill(p.variant % 2 ? '#2f6fa8' : '#c0392b'));
          rrect(k, -w / 2, Math.round(-h * 0.28), w, 4, 0, fill('#16181c', 0.55));
          rrect(k, -w / 2, Math.round(h * 0.2), w, 4, 0, fill('#16181c', 0.55));
          rrect(k, -w / 2 + 3, -h / 2 + 2, 4, h - 4, 2, fill('#ffffff', 0.22));
          k.drawRRect(Skia.RRectXY(rect(-w / 2, -h / 2, w, h), 7, 7), outline);
          break;
        case 'boulder':
        case 'fallrock': {
          const col = shade(th.rock, -0.15);
          k.drawCircle(0, 0, r, fill(col));
          k.drawCircle(-r * 0.25, -r * 0.25, r * 0.55, fill(shade(col, 0.2)));
          k.drawLine(-r * 0.5, r * 0.3, r * 0.2, r * 0.1, stroke(shade(col, -0.35), 2));
          k.drawCircle(0, 0, r, outline);
          break;
        }
        case 'plank':
          rrect(k, -w / 2 + 1, -h / 2, w - 2, h, 3, fill(p.variant % 2 ? '#a9763e' : '#96652f'));
          k.drawCircle(-w / 2 + 6, 0, 2, fill('#3a2a18'));
          k.drawCircle(w / 2 - 6, 0, 2, fill('#3a2a18'));
          break;
        case 'seesaw':
          rrect(k, -w / 2, -h / 2, w, h, 4, fill('#a9763e'));
          rrect(k, -w / 2, -h / 2, w, 3, 2, fill('#c79552'));
          for (const sx of [-w / 2 + 6, w / 2 - 34]) {
            rrect(k, sx, -h / 2, 28, h, 3, fill('#f2c94c'));
            k.drawPath(poly([sx + 6, -h / 2, sx + 13, -h / 2, sx + 7, h / 2, sx, h / 2]), fill('#16181c'));
            k.drawPath(poly([sx + 20, -h / 2, sx + 27, -h / 2, sx + 21, h / 2, sx + 14, h / 2]), fill('#16181c'));
          }
          k.drawCircle(0, 0, 5, fill('#16181c'));
          break;
        case 'ball':
          k.drawCircle(0, 0, r, fill('#2c3038'));
          k.drawCircle(-r * 0.28, -r * 0.3, r * 0.5, fill('#4a505c'));
          k.drawCircle(-r * 0.38, -r * 0.42, r * 0.16, fill('#8a919c'));
          k.drawCircle(0, 0, r, stroke('#101216', 3));
          break;
        case 'platform':
          rrect(k, -w / 2, -h / 2, w, h, 6, fill('#4a4f5c'));
          for (let x = -w / 2 + 10; x < w / 2 - 24; x += 34) k.drawPath(poly([x, -h / 2 + 4, x + 14, -h / 2 + 4, x + 24, -h / 2 + 14, x + 10, -h / 2 + 14]), fill('#f2c94c'));
          rrect(k, -6, h / 2, 12, 260, 0, fill('#2c3038')); // piston
          break;
      }
    }, -380, -440);
    this.stamps.set(key, pic);
    return pic;
  }

  dispose(): void {
    this.chunkPics.clear();
    this.stamps.clear();
    this.skyPic = null;
    this.liquidPaths.clear();
    this.liquidPaints.clear();
    this.liveParticles = 0;
  }
}

/** Distance label helper shared by the HUD. */
export function metres(px: number): number {
  return Math.max(0, Math.floor((px - SPAWN_X) / PX_PER_METER));
}

/* ===========================================================
   HEART GLOW — Real-time Hand Gesture Heart Controller
   ===========================================================
   Uses MediaPipe Hands to track hand gestures and render a
   glowing red heart on a Canvas overlay atop the webcam feed.

   Left hand pinch  → controls heart SIZE (spread = bigger)
   Right hand pinch → controls heart GLOW (spread = brighter)
   Hand sway        → creates a gentle wind that stirs the
                       floating sparkle particles
   =========================================================== */

// =============================================================
// NOISE — Organic movement via layered sine waves
// =============================================================
class OrganicNoise {
  constructor() {
    this.seeds = Array.from({ length: 8 }, () => Math.random() * 1000);
  }

  /** Returns a value roughly in [-1, 1] */
  get(t, channel = 0) {
    const s = this.seeds[channel % this.seeds.length];
    return (
      Math.sin(t * 0.7 + s) * 0.4 +
      Math.sin(t * 1.3 + s * 1.7) * 0.3 +
      Math.sin(t * 2.1 + s * 0.3) * 0.2 +
      Math.sin(t * 3.7 + s * 2.1) * 0.1
    );
  }
}

// =============================================================
// PARTICLE — Floating sparkle
// =============================================================
class Particle {
  constructor(cw, ch) {
    this.cw = cw;
    this.ch = ch;
    this.reset(true);
  }

  reset(initial = false) {
    this.x = Math.random() * this.cw;
    this.y = initial ? Math.random() * this.ch : this.ch + Math.random() * 40;
    this.radius = Math.random() * 2.5 + 0.5;
    this.vx = (Math.random() - 0.5) * 0.3;
    this.vy = -(Math.random() * 0.6 + 0.15);
    this.life = Math.random() * 300 + 150;
    this.maxLife = this.life;
    this.hue = 345 + Math.random() * 20 - 10; // red-ish
    this.brightness = 65 + Math.random() * 20;
    this.flickerPhase = Math.random() * Math.PI * 2;
  }

  update(windForce, dt) {
    this.x += this.vx + windForce * 1.8;
    this.y += this.vy;
    this.life -= dt;
    if (
      this.life <= 0 ||
      this.y < -20 ||
      this.x < -20 ||
      this.x > this.cw + 20
    ) {
      this.reset();
    }
  }

  draw(ctx) {
    const t = this.life / this.maxLife;
    const flicker = 0.5 + 0.5 * Math.sin(this.life * 0.08 + this.flickerPhase);
    const alpha = t * 0.75 * flicker;
    if (alpha < 0.02) return;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.shadowBlur = 12;
    ctx.shadowColor = `hsla(${this.hue}, 100%, ${this.brightness}%, 0.8)`;
    ctx.fillStyle = `hsla(${this.hue}, 90%, ${this.brightness}%, 1)`;
    ctx.beginPath();
    ctx.arc(this.x, this.y, this.radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

// =============================================================
// MAIN APPLICATION
// =============================================================
class HeartGlowApp {
  constructor() {
    // DOM
    this.canvas = document.getElementById("canvas");
    this.ctx = this.canvas.getContext("2d");
    this.video = document.getElementById("webcam");
    this.loadingEl = document.getElementById("loading");
    this.instructionsEl = document.getElementById("instructions");

    // Noise
    this.noise = new OrganicNoise();

    // Time
    this.time = 0;
    this.lastTimestamp = 0;

    // Gesture state (smoothed values), both start at a comfortable
    // default so the heart is fully visible from the very beginning
    this.size = 0.5;
    this.glow = 0.5;
    this.windForce = 0;

    // Gesture targets (raw from detection)
    this.targetSize = 0.5;
    this.targetGlow = 0.5;
    this.targetWindForce = 0;

    // Previous hand X for velocity-based wind
    this.prevHandX = 0.5;

    // Hand landmarks (updated each frame by MediaPipe)
    this.handLandmarks = [];
    this.handHandedness = [];
    this.handsDetected = 0;

    // Particles
    this.particles = [];

    // Heart point-cloud (spray of dots forming the heart silhouette)
    this.heartPoints = this.generateHeartPoints(3200);

    // Setup
    this.resize();
    window.addEventListener("resize", () => this.resize());

    this.initParticles();
    this.initHandTracking();

    // Hide instructions after 8 seconds
    setTimeout(() => {
      this.instructionsEl?.classList.add("hidden");
    }, 8000);

    // Kick off render
    requestAnimationFrame((ts) => this.animate(ts));
  }

  // ---------------------------------------------------------
  // Setup
  // ---------------------------------------------------------
  resize() {
    this.canvas.width = window.innerWidth;
    this.canvas.height = window.innerHeight;

    // Re-bound particles
    for (const p of this.particles) {
      p.cw = this.canvas.width;
      p.ch = this.canvas.height;
    }
  }

  initParticles() {
    const count = 60;
    for (let i = 0; i < count; i++) {
      this.particles.push(new Particle(this.canvas.width, this.canvas.height));
    }
  }

  /**
   * Builds a point cloud in normalized (~-1..1) local space, scattered
   * around a parametric heart curve to create a "spray of dots" look
   * instead of a flat filled shape. Generated once and reused every
   * frame — only translated/scaled, never recomputed.
   */
  generateHeartPoints(count) {
    const points = [];
    for (let i = 0; i < count; i++) {
      const t = Math.random() * Math.PI * 2;

      // Classic parametric heart curve
      const bx = 16 * Math.pow(Math.sin(t), 3);
      const by = -(
        13 * Math.cos(t) -
        5 * Math.cos(2 * t) -
        2 * Math.cos(3 * t) -
        Math.cos(4 * t)
      );

      let ux = bx / 18;
      let uy = by / 18;

      // Fuzzy radial jitter around the curve line (spray-paint edge)
      const jitter = 1 + (Math.random() - 0.5) * 0.26;
      ux *= jitter;
      uy *= jitter;

      // A portion of dots pull inward, lightly filling the lobes'
      // hollow centers so it doesn't look like a thin wire outline
      let isInnerFill = false;
      if (Math.random() < 0.22) {
        const pull = 0.35 + Math.random() * 0.45;
        ux *= pull;
        uy *= pull;
        isInnerFill = true;
      }

      const isSpark = Math.random() < 0.045; // rare white/blue highlight flecks
      const size = isSpark
        ? 0.9 + Math.random() * 1.4
        : 0.55 + Math.random() * 1.5;

      points.push({
        ux,
        uy,
        size,
        isSpark,
        isInnerFill,
        hueJitter: (Math.random() - 0.5) * 16,
        lightJitter: Math.random() * 16,
        phase: Math.random() * Math.PI * 2,
        flickerSpeed: 1.4 + Math.random() * 2.6,
      });
    }
    return points;
  }

  initHandTracking() {
    const hands = new Hands({
      locateFile: (file) =>
        `https://cdn.jsdelivr.net/npm/@mediapipe/hands@0.4/${file}`,
    });

    hands.setOptions({
      maxNumHands: 2,
      modelComplexity: 1,
      minDetectionConfidence: 0.65,
      minTrackingConfidence: 0.5,
    });

    hands.onResults((r) => this.onHandResults(r));

    const cam = new Camera(this.video, {
      onFrame: async () => {
        await hands.send({ image: this.video });
      },
      width: 1280,
      height: 720,
    });

    cam.start().then(() => {
      setTimeout(() => this.loadingEl?.classList.add("hidden"), 600);
    });
  }

  // ---------------------------------------------------------
  // Hand results callback
  // ---------------------------------------------------------
  onHandResults(results) {
    this.handLandmarks = results.multiHandLandmarks || [];
    this.handHandedness = results.multiHandedness || [];
    this.handsDetected = this.handLandmarks.length;

    let leftPinch = null;
    let rightPinch = null;

    if (this.handsDetected > 0) {
      for (let i = 0; i < this.handsDetected; i++) {
        const hand = this.handLandmarks[i];
        const handedness = results.multiHandedness[i];
        // MediaPipe handedness label is 'Left' or 'Right'
        const isLeft = handedness && handedness.label === "Left";
        const pinch = this.calcPinchDistance(hand);

        if (isLeft) {
          leftPinch = pinch;
        } else {
          rightPinch = pinch;
        }

        // Wind from hand horizontal velocity
        const c = this.palmCenter(hand);
        const dx = c.x - this.prevHandX;
        this.targetWindForce = dx * 12;
        this.prevHandX = c.x;
      }

      // Left hand controls heart SIZE (only updates while the hand is seen)
      if (leftPinch !== null) this.targetSize = leftPinch;

      // Right hand controls heart GLOW (only updates while the hand is seen)
      if (rightPinch !== null) this.targetGlow = rightPinch;
    } else {
      this.targetWindForce *= 0.9;
    }
  }

  /**
   * Pinch distance: distance between thumb tip (4) and index fingertip (8),
   * normalized by hand size so it works at any distance from the camera.
   * Returns 0 (pinched) → 1 (fully spread).
   */
  calcPinchDistance(lm) {
    const thumb = lm[4]; // thumb tip
    const index = lm[8]; // index fingertip
    const wrist = lm[0];
    const mcp = lm[9]; // middle-finger MCP

    // Reference = wrist-to-MCP distance (scales with hand size in frame)
    const ref = Math.hypot(mcp.x - wrist.x, mcp.y - wrist.y);
    if (ref < 0.01) return 0;

    const dist = Math.hypot(thumb.x - index.x, thumb.y - index.y);
    // Normalize: pinch ~0 when touching, ~1 when spread wide
    return Math.min(1, Math.max(0, (dist / ref - 0.15) * 1.6));
  }

  /** Rough palm center (average of wrist + MCP joints) */
  palmCenter(lm) {
    const ids = [0, 5, 9, 13, 17];
    let x = 0,
      y = 0;
    for (const i of ids) {
      x += lm[i].x;
      y += lm[i].y;
    }
    return { x: x / ids.length, y: y / ids.length };
  }

  // =============================================================
  // RENDERING
  // =============================================================

  // ----- Hand Skeleton -----
  drawHandSkeleton(lm, handedness) {
    const ctx = this.ctx;
    const cw = this.canvas.width;
    const ch = this.canvas.height;

    // Draw guide line between thumb tip (4) and index fingertip (8)
    const thumbTip = lm[4];
    const indexTip = lm[8];
    if (thumbTip && indexTip) {
      const tx = thumbTip.x * cw;
      const ty = thumbTip.y * ch;
      const ix = indexTip.x * cw;
      const iy = indexTip.y * ch;

      const isLeft = handedness && handedness.label === "Left";
      const labelText = isLeft ? "❤ Left Hand: Size" : "✨ Right Hand: Glow";
      const glowColor = isLeft
        ? "rgba(255, 40, 70, 0.85)"
        : "rgba(255, 190, 100, 0.85)";
      const strokeStyle = isLeft ? "#ff2846" : "#ffbe64";

      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 2;
      ctx.strokeStyle = strokeStyle;
      ctx.shadowBlur = 8;
      ctx.shadowColor = glowColor;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(ix, iy);
      ctx.stroke();
      ctx.restore();

      // Draw glowing circles at thumb and index tips
      ctx.save();
      ctx.shadowBlur = 10;
      ctx.shadowColor = glowColor;
      ctx.fillStyle = strokeStyle;
      ctx.beginPath();
      ctx.arc(tx, ty, 6, 0, Math.PI * 2);
      ctx.arc(ix, iy, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Draw unmirrored text label at the midpoint
      const midX = (tx + ix) / 2;
      const midY = (ty + iy) / 2;

      ctx.save();
      // Counter-flip coordinates on X around the canvas center to make text unmirrored
      ctx.translate(cw, 0);
      ctx.scale(-1, 1);

      ctx.font = "bold 12px Inter, sans-serif";
      const textWidth = ctx.measureText(labelText).width;
      const paddingX = 10;
      const paddingY = 6;
      const pillWidth = textWidth + paddingX * 2;
      const pillHeight = 22;

      const drawX = cw - midX;
      const drawY = midY - 20; // draw slightly above the midpoint

      // Draw background pill
      ctx.fillStyle = "rgba(10, 5, 20, 0.8)";
      ctx.strokeStyle = strokeStyle;
      ctx.lineWidth = 1;
      ctx.shadowBlur = 6;
      ctx.shadowColor = glowColor;
      ctx.beginPath();
      ctx.roundRect(
        drawX - pillWidth / 2,
        drawY - pillHeight / 2,
        pillWidth,
        pillHeight,
        6,
      );
      ctx.fill();
      ctx.stroke();

      // Draw text
      ctx.fillStyle = "#ffffff";
      ctx.shadowBlur = 0;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(labelText, drawX, drawY);

      ctx.restore();
    }
  }

  // ----- Heart (spray-of-dots style) -----
  drawHeart(cx, cy, size, glowStrength) {
    const ctx = this.ctx;

    // A gentle heartbeat pulse so it feels alive even at rest
    const beat = 1 + Math.sin(this.time * 2.2) * 0.02 * (0.4 + glowStrength);
    const effSize = size * beat;

    // --- Ambient glow behind the heart ---
    const glowR = effSize * (1.3 + glowStrength * 1.5);
    const ambient = ctx.createRadialGradient(
      cx,
      cy - effSize * 0.1,
      0,
      cx,
      cy - effSize * 0.1,
      glowR,
    );
    ambient.addColorStop(0, `rgba(255, 20, 55, ${0.3 + glowStrength * 0.4})`);
    ambient.addColorStop(
      0.5,
      `rgba(220, 10, 40, ${0.14 + glowStrength * 0.22})`,
    );
    ambient.addColorStop(1, "rgba(200, 0, 30, 0)");
    ctx.save();
    ctx.fillStyle = ambient;
    ctx.beginPath();
    ctx.arc(cx, cy - effSize * 0.1, glowR, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // --- Spray of dots forming the heart silhouette ---
    ctx.save();
    for (let i = 0; i < this.heartPoints.length; i++) {
      const p = this.heartPoints[i];
      const px = cx + p.ux * effSize;
      const py = cy + p.uy * effSize;

      const flicker =
        0.55 + 0.45 * Math.sin(this.time * p.flickerSpeed + p.phase);
      const baseAlpha = p.isInnerFill ? 0.25 : 0.75;
      const alpha = Math.min(
        1,
        baseAlpha * (0.55 + flicker * 0.6) * (0.55 + glowStrength * 0.7),
      );

      const r = p.size * (0.75 + glowStrength * 0.55) * (effSize / 130 + 0.55);

      if (p.isSpark) {
        ctx.shadowBlur = 6 + glowStrength * 10;
        ctx.shadowColor = `rgba(255, 255, 255, ${0.6 * alpha})`;
        ctx.fillStyle = `hsla(${195 + p.hueJitter * 4}, 70%, ${85 + p.lightJitter * 0.6}%, ${alpha})`;
      } else {
        ctx.shadowBlur = 0;
        const light = 32 + p.lightJitter + glowStrength * 22 + flicker * 8;
        ctx.fillStyle = `hsla(${351 + p.hueJitter}, 92%, ${light}%, ${alpha})`;
      }

      ctx.beginPath();
      ctx.arc(px, py, Math.max(0.4, r), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // ----- Love message (drawn unmirrored above the heart) -----
  drawLoveMessage(cx, cy, size, glowStrength) {
    const ctx = this.ctx;
    const cw = this.canvas.width;

    ctx.save();
    // Counter-flip so the text reads correctly despite the mirrored canvas
    ctx.translate(cw, 0);
    ctx.scale(-1, 1);

    const drawX = cw - cx;
    const pulse = 0.85 + 0.15 * Math.sin(this.time * 2.4);
    const floatOffset = Math.sin(this.time * 1.8) * 3;
    const drawY = cy - size * 0.95 - 40 + floatOffset;
    const alpha = 0.7 + glowStrength * 0.3;

    // Create gradient for text
    const gradient = ctx.createLinearGradient(
      drawX - 120,
      drawY - 15,
      drawX + 120,
      drawY + 15,
    );
    gradient.addColorStop(0, `rgba(255, 180, 200, ${alpha})`);
    gradient.addColorStop(0.3, `rgba(255, 230, 240, ${alpha})`);
    gradient.addColorStop(0.5, `rgba(255, 255, 255, ${alpha})`);
    gradient.addColorStop(0.7, `rgba(255, 230, 240, ${alpha})`);
    gradient.addColorStop(1, `rgba(255, 180, 200, ${alpha})`);

    // Multiple glow layers for depth
    ctx.globalAlpha = alpha;

    // Outer glow
    ctx.shadowBlur = 30 * pulse + glowStrength * 20;
    ctx.shadowColor = "rgba(255, 60, 90, 0.6)";
    ctx.fillStyle = gradient;
    ctx.font = "700 32px 'Inter', sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("I love you Trijya", drawX, drawY);

    // Inner glow layer
    ctx.shadowBlur = 15 * pulse + glowStrength * 10;
    ctx.shadowColor = "rgba(255, 100, 140, 0.8)";
    ctx.fillText("I love you Trijya", drawX, drawY);

    // Core bright layer
    ctx.shadowBlur = 5;
    ctx.shadowColor = "rgba(255, 200, 220, 0.9)";
    ctx.fillText("I love you Trijya", drawX, drawY);

    // Decorative hearts around the text
    this.drawDecorativeHearts(drawX, drawY, glowStrength, pulse);

    ctx.restore();
  }

  // ----- Decorative hearts around the love message -----
  drawDecorativeHearts(centerX, centerY, glowStrength, pulse) {
    const ctx = this.ctx;
    const time = this.time;
    const heartCount = 6;
    const radius = 100 + glowStrength * 30;

    for (let i = 0; i < heartCount; i++) {
      const angle = (i / heartCount) * Math.PI * 2 + time * 0.5;
      const orbitRadius = radius + Math.sin(time * 2 + i) * 10;
      const x = centerX + Math.cos(angle) * orbitRadius;
      const y = centerY + Math.sin(angle) * orbitRadius * 0.6;

      const size = 8 + Math.sin(time * 3 + i * 0.5) * 3 + glowStrength * 4;
      const alpha = 0.4 + Math.sin(time * 2 + i) * 0.2 + glowStrength * 0.2;

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.shadowBlur = 10 + glowStrength * 8;
      ctx.shadowColor = "rgba(255, 60, 90, 0.8)";
      ctx.fillStyle = `hsla(${340 + i * 5}, 90%, 70%, ${alpha})`;
      ctx.font = `${size}px Arial`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("❤", x, y);
      ctx.restore();
    }

    // Sparkles around the text
    const sparkleCount = 8;
    for (let i = 0; i < sparkleCount; i++) {
      const angle = (i / sparkleCount) * Math.PI * 2 + time * 0.8;
      const dist = 70 + Math.sin(time * 2.5 + i * 0.7) * 15;
      const x = centerX + Math.cos(angle) * dist;
      const y = centerY + Math.sin(angle) * dist * 0.5;

      const sparkleSize = 2 + Math.sin(time * 4 + i) * 1.5 + glowStrength * 2;
      const sparkleAlpha =
        0.3 + Math.sin(time * 3 + i * 0.6) * 0.3 + glowStrength * 0.3;

      ctx.save();
      ctx.globalAlpha = sparkleAlpha;
      ctx.shadowBlur = 8 + glowStrength * 6;
      ctx.shadowColor = "rgba(255, 255, 200, 0.9)";
      ctx.fillStyle = `rgba(255, 255, 220, ${sparkleAlpha})`;
      ctx.beginPath();
      ctx.arc(x, y, sparkleSize, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  // ----- HUD Overlay -----
  drawHUD() {
    const ctx = this.ctx;
    const cw = this.canvas.width;

    ctx.save();

    // Counter-flip to undo the CSS scaleX(-1) so text is readable
    ctx.translate(cw, 0);
    ctx.scale(-1, 1);

    ctx.font = "600 15px Inter, sans-serif";
    ctx.textAlign = "left";

    // Position in screen-space top-right (which is canvas top-left after flip)
    const px = 20;
    const py = 22;

    // Background pill
    ctx.fillStyle = "rgba(0, 0, 0, 0.4)";
    ctx.beginPath();
    ctx.roundRect(px - 10, py - 14, 138, 56, 10);
    ctx.fill();

    // Size
    ctx.fillStyle = "rgba(255, 120, 140, 0.95)";
    ctx.shadowBlur = 6;
    ctx.shadowColor = "rgba(255, 60, 90, 0.4)";
    ctx.fillText(`Size: ${this.size.toFixed(2)}`, px, py + 6);

    // Glow
    ctx.fillStyle = "rgba(255, 200, 140, 0.95)";
    ctx.shadowColor = "rgba(255, 160, 60, 0.4)";
    ctx.fillText(`Glow: ${this.glow.toFixed(2)}`, px, py + 28);

    ctx.restore();
  }

  // =============================================================
  // ANIMATION LOOP
  // =============================================================
  animate(timestamp) {
    const dt = this.lastTimestamp
      ? (timestamp - this.lastTimestamp) / 16.67
      : 1; // normalised to ~60fps
    this.lastTimestamp = timestamp;
    this.time += 0.016 * dt;

    const ctx = this.ctx;
    const cw = this.canvas.width;
    const ch = this.canvas.height;

    // ---- Smooth interpolation ----
    const lerpSpeed = 0.07 * dt;
    this.size += (this.targetSize - this.size) * lerpSpeed;
    this.glow += (this.targetGlow - this.glow) * lerpSpeed;
    this.windForce += (this.targetWindForce - this.windForce) * 0.06 * dt;

    // Natural wind always present
    const naturalWind = this.noise.get(this.time * 0.7, 1) * 0.12;
    const totalWind = naturalWind + this.windForce * 0.18;

    // ---- Clear ----
    ctx.clearRect(0, 0, cw, ch);

    // ---- Draw hand skeletons ----
    for (let i = 0; i < this.handLandmarks.length; i++) {
      const lm = this.handLandmarks[i];
      const handedness = this.handHandedness[i];
      this.drawHandSkeleton(lm, handedness);
    }

    // ---- Particles ----
    for (const p of this.particles) {
      p.update(totalWind, dt);
      p.draw(ctx);
    }

    // ---- Heart (always visible from the start) ----
    const cx =
      cw * 0.5 + this.noise.get(this.time * 0.5, 6) * 6 * (1 + totalWind);
    const cy = ch * 0.52;
    const baseSize = Math.min(cw, ch) * 0.14;
    const heartSize = baseSize * (0.55 + this.size * 1.7);

    this.drawHeart(cx, cy, heartSize, this.glow);
    this.drawLoveMessage(cx, cy, heartSize, this.glow);

    // ---- HUD ----
    this.drawHUD();

    requestAnimationFrame((ts) => this.animate(ts));
  }
}

// =============================================================
// BOOT
// =============================================================
window.addEventListener("DOMContentLoaded", () => {
  new HeartGlowApp();
});

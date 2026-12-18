import React, { useEffect, useRef } from 'react';
import type { ThemeBackdropPreset, ThemeConfig } from '../types/db';

export function getBackdropStyle(theme: ThemeConfig): React.CSSProperties {
  const preset: ThemeBackdropPreset = theme.backdropPreset || 'none';
  const isDark = theme.mode === 'dark';

  if (preset === 'custom_image' && theme.customBackgroundUrl) {
    return {
      backgroundImage: `url("${theme.customBackgroundUrl}")`,
      backgroundSize: 'cover',
      backgroundPosition: 'center',
      backgroundRepeat: 'no-repeat',
    };
  }

  if (preset === 'shonen_flame') {
    return {
      backgroundImage: isDark
        ? 'radial-gradient(circle at 82% 18%, rgba(225, 29, 72, 0.38), transparent 46%), radial-gradient(circle at 18% 85%, rgba(245, 158, 11, 0.25), transparent 50%), linear-gradient(135deg, #090b16 0%, #17132c 55%, #231120 100%)'
        : 'radial-gradient(circle at 85% 15%, rgba(245, 158, 11, 0.32), transparent 48%), radial-gradient(circle at 12% 88%, rgba(220, 38, 38, 0.22), transparent 45%), linear-gradient(135deg, #fffaf5 0%, #ffe8df 52%, #fff5e1 100%)',
    };
  }

  if (preset === 'sakura_sky') {
    return {
      backgroundImage: isDark
        ? 'radial-gradient(circle at 75% 20%, rgba(244, 114, 182, 0.32), transparent 48%), radial-gradient(circle at 20% 80%, rgba(56, 189, 248, 0.22), transparent 48%), linear-gradient(160deg, #0c1224 0%, #1d1532 55%, #261428 100%)'
        : 'radial-gradient(circle at 82% 18%, rgba(251, 113, 133, 0.28), transparent 45%), radial-gradient(circle at 20% 78%, rgba(56, 189, 248, 0.22), transparent 50%), linear-gradient(160deg, #f0f9ff 0%, #fff1f2 55%, #fefce8 100%)',
    };
  }

  if (preset === 'cyber_night') {
    return {
      backgroundImage: isDark
        ? 'radial-gradient(circle at 80% 15%, rgba(14, 165, 233, 0.32), transparent 44%), radial-gradient(circle at 18% 82%, rgba(99, 102, 241, 0.28), transparent 48%), linear-gradient(145deg, #050814 0%, #0b132b 58%, #151435 100%)'
        : 'radial-gradient(circle at 80% 15%, rgba(37, 99, 235, 0.22), transparent 45%), radial-gradient(circle at 18% 82%, rgba(14, 165, 233, 0.18), transparent 48%), linear-gradient(145deg, #eff6ff 0%, #eef2ff 55%, #f8fafc 100%)',
    };
  }

  return {};
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  alpha: number;
  hue: string;
  rotation: number;
  vRot: number;
  life: number;
  maxLife: number;
  isBurst?: boolean;
}

export const InteractiveThemeLayer: React.FC<{ theme: ThemeConfig }> = ({ theme }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pointerRef = useRef<{ x: number; y: number; active: boolean }>({
    x: -999,
    y: -999,
    active: false,
  });

  const animStyle = theme.animationStyle || 'none';
  const animSpeed = theme.animationSpeed || 'normal';
  const interactiveCursor = Boolean(theme.interactiveCursor);
  const backdropPreset = theme.backdropPreset || 'none';
  const hasBackdrop =
    backdropPreset !== 'none' &&
    (backdropPreset !== 'custom_image' || Boolean(theme.customBackgroundUrl));

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (animStyle === 'none' && !interactiveCursor) {
      const ctx = canvas.getContext('2d');
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }

    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reducedMotion) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const speedFactor = animSpeed === 'fast' ? 1.75 : animSpeed === 'slow' ? 0.55 : 1;
    let width = window.innerWidth;
    let height = window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const palette =
      theme.preset === 'anime'
        ? ['#ef4444', '#f59e0b', '#fb7185', '#fbbf24']
        : theme.preset === 'emerald'
          ? ['#14b8a6', '#34d399', '#0d9488']
          : theme.preset === 'amber'
            ? ['#f59e0b', '#fbbf24', '#d97706']
            : ['#6366f1', '#3b82f6', '#38bdf8'];

    const count = animStyle === 'breeze' ? 24 : animStyle === 'shonen_sparks' ? 32 : 0;
    const makeParticle = (burst = false, bx = 0, by = 0): Particle => {
      if (burst) {
        const angle = Math.random() * Math.PI * 2;
        const speed = (1.2 + Math.random() * 2.4) * speedFactor;
        return {
          x: bx,
          y: by,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          size: 2 + Math.random() * 3,
          alpha: 0.85,
          hue: palette[Math.floor(Math.random() * palette.length)],
          rotation: Math.random() * Math.PI,
          vRot: (Math.random() - 0.5) * 0.1,
          life: 0,
          maxLife: 28 + Math.random() * 16,
          isBurst: true,
        };
      }

      if (animStyle === 'breeze') {
        return {
          x: Math.random() * width,
          y: Math.random() * height,
          vx: (0.45 + Math.random() * 0.7) * speedFactor,
          vy: (0.35 + Math.random() * 0.6) * speedFactor,
          size: 4 + Math.random() * 5,
          alpha: 0.28 + Math.random() * 0.35,
          hue: palette[Math.floor(Math.random() * palette.length)],
          rotation: Math.random() * Math.PI * 2,
          vRot: (Math.random() - 0.5) * 0.03 * speedFactor,
          life: 0,
          maxLife: 99999,
        };
      }

      return {
        x: Math.random() * width,
        y: height + Math.random() * 80,
        vx: (Math.random() - 0.5) * 0.6 * speedFactor,
        vy: -(0.7 + Math.random() * 1.4) * speedFactor,
        size: 1.8 + Math.random() * 3.2,
        alpha: 0.32 + Math.random() * 0.45,
        hue: palette[Math.floor(Math.random() * palette.length)],
        rotation: 0,
        vRot: 0,
        life: 0,
        maxLife: 99999,
      };
    };

    const particles: Particle[] = Array.from({ length: count }, () => {
      const p = makeParticle(false);
      if (animStyle === 'shonen_sparks') {
        p.y = Math.random() * height;
      }
      return p;
    });

    let lastBurstAt = 0;
    const onMove = (e: PointerEvent) => {
      pointerRef.current = { x: e.clientX, y: e.clientY, active: true };
      const now = performance.now();
      if (interactiveCursor && now - lastBurstAt > 55 && particles.length < 90) {
        lastBurstAt = now;
        particles.push(makeParticle(true, e.clientX, e.clientY));
      }
    };
    const onDown = (e: PointerEvent) => {
      pointerRef.current = { x: e.clientX, y: e.clientY, active: true };
      if (interactiveCursor) {
        for (let i = 0; i < 6 && particles.length < 110; i++) {
          particles.push(makeParticle(true, e.clientX, e.clientY));
        }
      }
    };
    const onLeave = () => {
      pointerRef.current.active = false;
    };

    window.addEventListener('resize', resize);
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerdown', onDown, { passive: true });
    window.addEventListener('pointerleave', onLeave);

    let rafId = 0;
    let tick = 0;

    const render = () => {
      tick += 0.02 * speedFactor;
      ctx.clearRect(0, 0, width, height);

      const ptr = pointerRef.current;

      // Aura pulse or interactive cursor glow
      if (animStyle === 'aura_pulse' || interactiveCursor) {
        const cx = ptr.active ? ptr.x : width * 0.72 + Math.cos(tick) * 45;
        const cy = ptr.active ? ptr.y : height * 0.25 + Math.sin(tick * 0.8) * 35;
        const radius = animStyle === 'aura_pulse' ? 240 + Math.sin(tick * 1.6) * 35 : 130;
        const grad = ctx.createRadialGradient(cx, cy, 4, cx, cy, radius);
        const coreColor = theme.preset === 'anime' ? '239, 68, 68' : '99, 102, 241';
        grad.addColorStop(0, `rgba(${coreColor}, ${animStyle === 'aura_pulse' ? 0.16 : 0.1})`);
        grad.addColorStop(1, `rgba(${coreColor}, 0)`);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();
      }

      // Peripheral anime speedlines
      if (animStyle === 'speedlines') {
        const originX = ptr.active ? ptr.x : width * 0.5;
        const originY = ptr.active ? ptr.y : height * 0.5;
        const lineCount = 24;
        ctx.save();
        ctx.lineWidth = 1.25;
        for (let i = 0; i < lineCount; i++) {
          const angle = (i / lineCount) * Math.PI * 2 + Math.sin(tick * 0.6 + i) * 0.04;
          const innerR = Math.max(width, height) * (0.42 + ((i * 17) % 10) * 0.02);
          const outerR = Math.max(width, height) * 0.95;
          ctx.strokeStyle =
            i % 2 === 0
              ? `rgba(239, 68, 68, ${0.09 + 0.05 * Math.sin(tick * 2 + i)})`
              : `rgba(245, 158, 11, ${0.08 + 0.05 * Math.cos(tick * 2 + i)})`;
          ctx.beginPath();
          ctx.moveTo(originX + Math.cos(angle) * innerR, originY + Math.sin(angle) * innerR);
          ctx.lineTo(originX + Math.cos(angle) * outerR, originY + Math.sin(angle) * outerR);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Floating / burst particles
      for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i];
        p.life += 1;

        if (ptr.active && !p.isBurst) {
          const dx = p.x - ptr.x;
          const dy = p.y - ptr.y;
          const dist = Math.hypot(dx, dy);
          if (dist < 110 && dist > 1) {
            p.x += (dx / dist) * 0.9 * speedFactor;
            p.y += (dy / dist) * 0.9 * speedFactor;
          }
        }

        p.x += p.vx;
        p.y += p.vy;
        p.rotation += p.vRot;

        if (p.isBurst) {
          if (p.life >= p.maxLife) {
            particles.splice(i, 1);
            continue;
          }
          const fade = 1 - p.life / p.maxLife;
          ctx.save();
          ctx.globalAlpha = p.alpha * fade;
          ctx.fillStyle = p.hue;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.size * fade, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
          continue;
        }

        if (animStyle === 'breeze') {
          if (p.x > width + 20) p.x = -15;
          if (p.y > height + 20) p.y = -15;
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rotation);
          ctx.globalAlpha = p.alpha;
          ctx.fillStyle = p.hue;
          ctx.beginPath();
          ctx.ellipse(0, 0, p.size, p.size * 0.52, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        } else {
          if (p.y < -20 || p.x < -20 || p.x > width + 20) {
            const reset = makeParticle(false);
            particles[i] = reset;
            continue;
          }
          ctx.save();
          ctx.globalAlpha = p.alpha;
          ctx.fillStyle = p.hue;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }

      rafId = window.requestAnimationFrame(render);
    };

    rafId = window.requestAnimationFrame(render);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointerleave', onLeave);
    };
  }, [animStyle, animSpeed, interactiveCursor, theme.preset]);

  const backdropStyle = hasBackdrop ? getBackdropStyle(theme) : {};

  return (
    <>
      {hasBackdrop && (
        <div
          aria-hidden="true"
          className="fixed inset-0 pointer-events-none z-0"
          style={backdropStyle}
        />
      )}
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="fixed inset-0 pointer-events-none z-30"
      />
    </>
  );
};

import { useEffect, useRef } from "react";

const GLYPHS = "ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ0123456789".split("");
const CELL = 18;
const GROUND = "6, 19, 14";

// Full-screen digital rain. Mostly emerald, with rare ivory heads and brass flecks.
export default function MatrixRain({ dim }) {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas.getContext("2d");
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let w = 0;
    let h = 0;
    let drops = [];
    let raf = 0;
    let last = 0;

    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = `rgb(${GROUND})`;
      ctx.fillRect(0, 0, w, h);
      const cols = Math.ceil(w / CELL);
      drops = Array.from({ length: cols }, () => -Math.random() * (h / CELL) * 1.5);
    }

    function frame() {
      ctx.fillStyle = `rgba(${GROUND}, 0.11)`;
      ctx.fillRect(0, 0, w, h);
      ctx.font = `${CELL - 2}px "JetBrains Mono", ui-monospace, monospace`;
      for (let i = 0; i < drops.length; i++) {
        const y = drops[i] * CELL;
        if (y > 0) {
          const r = Math.random();
          ctx.fillStyle =
            r < 0.035 ? "#F1EAD6" : r < 0.05 ? "#C2A468" : r < 0.2 ? "#6CFFAE" : "#1E9A63";
          ctx.fillText(GLYPHS[(Math.random() * GLYPHS.length) | 0], i * CELL, y);
        }
        if (y > h && Math.random() > 0.975) drops[i] = -Math.random() * 12;
        drops[i] += 1;
      }
    }

    function loop(t) {
      raf = requestAnimationFrame(loop);
      if (t - last < 48) return;
      last = t;
      frame();
    }

    resize();
    if (reduce) {
      for (let i = 0; i < 90; i++) frame(); // one still frame, no animation
    } else {
      raf = requestAnimationFrame(loop);
    }
    window.addEventListener("resize", resize);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
    };
  }, []);

  return (
    <>
      <div className={"rain" + (dim ? " dim" : "")} aria-hidden="true">
        <canvas ref={canvasRef} />
      </div>
      <div className="veil" aria-hidden="true" />
    </>
  );
}

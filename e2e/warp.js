/*
 * Runs the page's clocks faster so whole sorties can be played in a test: timers, the frame clock,
 * animations and the wall clock all tick `window.__WARP` times as fast. The game's
 * logic is untouched; only how long it waits between beats changes. Leave __WARP unset (or 1) to
 * run in real time.
 */
(() => {
  const K = Number(window.__WARP) || 1;
  if (K === 1) return;
  const setT = window.setTimeout.bind(window);
  const setI = window.setInterval.bind(window);
  window.setTimeout = (fn, ms, ...rest) => setT(fn, (Number(ms) || 0) / K, ...rest);
  window.setInterval = (fn, ms, ...rest) => setI(fn, Math.max(1, (Number(ms) || 0) / K), ...rest);
  const now = performance.now.bind(performance);
  const t0 = now();
  performance.now = () => t0 + (now() - t0) * K;
  const wall = Date.now.bind(Date);
  const d0 = wall();
  Date.now = () => d0 + (wall() - d0) * K;
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => raf(() => cb(performance.now()));
  // CSS animations, transitions and script-driven ones alike: anything that ends is played K times as fast.
  setI(() => {
    for (const animation of document.getAnimations()) {
      if (animation.playbackRate !== 1) continue;
      const timing = animation.effect && animation.effect.getComputedTiming();
      if (timing && timing.iterations !== Infinity) animation.playbackRate = K;
    }
  }, 16);
})();

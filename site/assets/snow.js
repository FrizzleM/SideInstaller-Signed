/* sideinstaller.net: snow on the private certificate's page (certificate.html)
   while the Christmas offer runs (the store-offer meta tag, signer/site.py).

   One canvas behind everything on the page, so text, buttons and taps are
   untouched. Far flakes are small, faint and slow; near ones are bigger, soft
   and faster, and a slow wind leans them all together. Nothing runs for people
   who ask for less motion, or while the tab is hidden. */
(function () {
  "use strict";

  var doc = document, meta = doc.querySelector('meta[name="store-offer"]');
  var calm = window.matchMedia ? matchMedia("(prefers-reduced-motion: reduce)") : { matches: false };
  if (!meta || !(Date.now() < Date.parse(meta.content)) || !window.requestAnimationFrame) return;

  var canvas = doc.createElement("canvas"), ctx = canvas.getContext("2d");
  if (!ctx) return;
  canvas.className = "snow";
  canvas.setAttribute("aria-hidden", "true");

  var w = 0, h = 0, ratio = 1, flakes = [], frame = 0, last = 0, clock = 0;

  // One soft round flake, drawn once and stamped at every size.
  var stamp = doc.createElement("canvas"), pen = stamp.getContext("2d");
  stamp.width = stamp.height = 32;
  var soft = pen.createRadialGradient(16, 16, 0, 16, 16, 16);
  soft.addColorStop(0, "rgba(255,255,255,1)");
  soft.addColorStop(.35, "rgba(240,246,255,.85)");
  soft.addColorStop(1, "rgba(225,236,255,0)");
  pen.fillStyle = soft;
  pen.fillRect(0, 0, 32, 32);

  // depth: 0 far, 1 near; most are far, as in real snow.
  function flake() {
    var depth = Math.pow(Math.random(), 1.4);
    return {
      x: Math.random(), y: Math.random(), depth: depth,
      size: 2.6 + depth * 7.4, fall: 20 + depth * 46, alpha: .34 + depth * .4,
      sway: 5 + Math.random() * 12, pace: .35 + Math.random() * .7, phase: Math.random() * 6.28
    };
  }

  // Positions are kept as shares of the window, so a resize (Safari's address
  // bar sliding away too) moves nothing abruptly.
  function fit() {
    w = window.innerWidth;
    h = window.innerHeight;
    ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
    var want = Math.min(170, Math.max(40, Math.round(w * h / 5200)));
    while (flakes.length < want) flakes.push(flake());
    flakes.length = want;
  }

  function draw(now) {
    frame = requestAnimationFrame(draw);
    var dt = Math.min((now - (last || now)) / 1000, .05);
    last = now;
    clock += dt;
    var wind = Math.sin(clock * .13) * 13 + Math.sin(clock * .31 + 1) * 5;
    var fade = Math.min(clock / 1.4, 1);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, w, h);
    for (var i = 0; i < flakes.length; i++) {
      var f = flakes[i];
      f.y += f.fall * dt / h;
      f.x += wind * (.35 + f.depth) * dt / w;
      if (f.y > 1.02) { f.y = -.02; f.x = Math.random(); }
      if (f.x > 1.03) f.x -= 1.06; else if (f.x < -.03) f.x += 1.06;
      ctx.globalAlpha = f.alpha * fade;
      ctx.drawImage(stamp, f.x * w + Math.sin(clock * f.pace + f.phase) * f.sway - f.size / 2, f.y * h - f.size / 2, f.size, f.size);
    }
  }

  function run() {
    var on = !calm.matches && !doc.hidden;
    if (on && !frame) {
      last = 0;
      frame = requestAnimationFrame(draw);
    } else if (!on && frame) {
      cancelAnimationFrame(frame);
      frame = 0;
      if (calm.matches) ctx.clearRect(0, 0, w, h);
    }
  }

  doc.body.classList.add("has-snow");
  doc.body.appendChild(canvas);
  fit();
  run();
  window.addEventListener("resize", fit);
  doc.addEventListener("visibilitychange", run);
  if (calm.addEventListener) calm.addEventListener("change", run);
})();

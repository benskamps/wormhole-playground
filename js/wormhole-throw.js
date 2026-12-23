/*
 * wormhole-throw.js — throw a doughnut through the wormhole into a cup of coffee
 * on the other side.
 *
 * Why every copy of the cup is a real shot: with Φ = 0 the metric is static and
 * gtt = −1, so the path a thrown object takes does not depend on its speed, and
 * light takes the same one. Aim at any image of the cup, including the ones
 * squashed into the rim, and the doughnut follows that image's light backwards.
 * A drifting cup breaks this, because the doughnut is slower than light: lead it.
 *
 * The scene is drawn where things are now. The light delay (a few units at most)
 * is not modelled; the lead you need comes from the doughnut's flight time.
 *
 * Global: window.WormholeThrow.create({ hero, physics }) ->
 *   { active, start, stop, update(dt), view() }   view() is a GL.render state.
 */
(function () {
  'use strict';

  var R0 = 1;
  var CAM_L = 6;            // where you stand
  var CUP_L = -2.6;         // where the cup floats, in the other universe
  var CUP_HIT = 0.8;        // closest approach that counts (cup radius 0.67 + rim)
  var SPEED = 3.2;          // path units per second on screen
  var TRAIL = 1.7;          // how far behind the doughnut the camera rides
  var DS = 0.01;            // path step
  var S_MAX = 60, L_OUT = 9;
  var LIVES = 3;
  var BEST_KEY = 'wormhole-best-throw';

  // ------------------------------------------------------------ vectors --
  function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function mix3(a, x, b, y) { return [a[0] * x + b[0] * y, a[1] * x + b[1] * y, a[2] * x + b[2] * y]; }
  function cross3(a, b) {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  }
  function unit(a) { var m = Math.sqrt(dot(a, a)) || 1; return [a[0] / m, a[1] / m, a[2] / m]; }
  // rotate v by angle a about the unit axis k (Rodrigues)
  function rot(v, k, a) {
    var c = Math.cos(a), s = Math.sin(a), kv = cross3(k, v), d = dot(k, v) * (1 - c);
    return [v[0] * c + kv[0] * s + k[0] * d, v[1] * c + kv[1] * s + k[1] * d, v[2] * c + kv[2] * s + k[2] * d];
  }
  function clamp(x, a, b) { return x < a ? a : (x > b ? b : x); }
  function smooth(x) { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); }
  function radius(l) { return Math.sqrt(l * l + R0 * R0); }

  // --------------------------------------------------------- pure pieces --
  // Path of a throw leaving (CAM_L, on the axis) in unit direction d.
  // World axes match the shader: z = +l, x = right, y = up.
  function throwPath(physics, d) {
    var q = Math.sqrt(d[0] * d[0] + d[1] * d[1]);
    var e2 = q < 1e-9 ? [1, 0, 0] : [d[0] / q, d[1] / q, 0];
    var b = radius(CAM_L) * q;
    var s = { l: CAM_L, p: d[2], phiTL: 0, tau: 0 };
    var pts = [{ l: s.l, p: s.p, phi: 0 }];
    for (var i = 0; i * DS < S_MAX; i++) {
      s = physics.doughnutStepTimelike(s, R0, DS, { L: b, E: Math.SQRT2 });
      pts.push({ l: s.l, p: s.p, phi: s.phiTL });
      if (Math.abs(s.l) > L_OUT) break;
    }
    return { pts: pts, e2: e2, b: b };
  }
  function at(path, s) {
    var x = clamp(s / DS, 0, path.pts.length - 1), i = Math.floor(x), f = x - i;
    var a = path.pts[i], c = path.pts[Math.min(i + 1, path.pts.length - 1)];
    return { l: a.l + (c.l - a.l) * f, p: a.p + (c.p - a.p) * f, phi: a.phi + (c.phi - a.phi) * f };
  }
  // direction on the sphere of a path point
  function normalAt(path, phi) { return mix3([0, 0, 1], Math.cos(phi), path.e2, Math.sin(phi)); }
  // distance between two nearby points, good when they are close compared with r
  function gap(l1, n1, l2, n2) {
    var ang = Math.acos(clamp(dot(n1, n2), -1, 1));
    var r = radius(0.5 * (l1 + l2));
    return Math.sqrt((l1 - l2) * (l1 - l2) + r * r * ang * ang);
  }
  // half-turns swept before landing: 0 straight in, 1 the long way round, 2 a full loop
  function points(phi) { return 1 + 2 * Math.floor(Math.abs(phi) / Math.PI); }

  // ================================================================ game --
  function create(opts) {
    var hero = opts.hero, P = opts.physics, host = hero.parentElement;
    var still = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

    var g = { active: false };
    var phase = 'aim';        // aim | fly | land | over
    var clock = 0, tPhase = 0;
    var score = 0, dunks = 0, lives = LIVES, best = 0;
    var cup = null, path = null, sNow = 0, landed = null;
    var ret = { x: 0, y: 0 }, drag = null;   // reticle offset from centre, CSS px, y up
    try { best = parseInt(localStorage.getItem(BEST_KEY), 10) || 0; } catch (e) { /* storage blocked */ }

    // ------------------------------------------------------------- DOM --
    var css = document.createElement('style');
    css.textContent =
      '.wh-throwing .wh-shot:not(.wh-throw),.wh-throwing .wh-hud,.wh-throwing .wh-cross,' +
        '.wh-throwing .wh-flight{display:none!important}' +
      '.wh-throwing #sidebar,.wh-throwing #rail,.wh-throwing #sidebar-toggle,.wh-throwing #rail-toggle{display:none!important}' +
      '.wh-throwing #main{grid-template-columns:minmax(0,1fr)!important}' +
      '@media(max-width:720px){.wh-throwing .wh-throw{top:10px}}' +
      '.wh-throwing #hero{cursor:grab;touch-action:none}' +
      '.wh-throw .wh-btn{margin-top:8px}' +
      '.wh-reticle{position:absolute;left:0;top:0;width:26px;height:26px;margin:-13px 0 0 -13px;z-index:31;' +
        'border:2px solid #fff;border-radius:50%;box-shadow:0 0 0 1px rgba(0,0,0,.7),inset 0 0 0 1px rgba(0,0,0,.7);' +
        'pointer-events:none;display:none}' +
      '.wh-reticle::after{content:"";position:absolute;left:9px;top:9px;width:4px;height:4px;border-radius:50%;' +
        'background:#fff;box-shadow:0 0 0 1px rgba(0,0,0,.7)}';
    document.head.appendChild(css);
    function el(tag, cls) { var e = document.createElement(tag); e.className = cls; return e; }
    var card = el('div', 'wh-shot wh-throw'); card.style.display = 'none';
    var num = el('div', 'wh-shot-n'), msg = el('div', 'wh-throw-msg');
    msg.setAttribute('aria-live', 'polite');
    var again = el('button', 'wh-btn wh-hot'); again.type = 'button'; again.textContent = 'Play again';
    var quit = el('button', 'wh-btn'); quit.type = 'button'; quit.textContent = 'Back to the lab';
    card.appendChild(num); card.appendChild(msg); card.appendChild(again); card.appendChild(quit);
    var reticle = el('div', 'wh-reticle');
    host.appendChild(card); host.appendChild(reticle);
    again.addEventListener('click', start);
    quit.addEventListener('click', stop);

    function paint() {
      num.innerHTML = 'score <b>' + score + '</b> · best <b>' + best + '</b> · doughnuts <b>' + lives + '</b>';
      again.style.display = phase === 'over' ? '' : 'none';
      reticle.style.display = g.active && phase === 'aim' ? 'block' : 'none';
      var w = host.clientWidth, h = host.clientHeight;
      reticle.style.transform = 'translate(' + (w / 2 + ret.x) + 'px,' + (h / 2 - ret.y) + 'px)';
    }

    // ----------------------------------------------------------- rounds --
    function newCup() {
      var a = 0.55 + 0.7 * Math.random(), az = 2 * Math.PI * Math.random(), spin = 2 * Math.PI * Math.random();
      var n = [Math.sin(a) * Math.cos(az), Math.sin(a) * Math.sin(az), Math.cos(a)];
      var t = unit(cross3(n, Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
      cup = { n0: n, axis: rot(t, n, spin), rate: dunks < 2 ? 0 : Math.min(0.15 * (dunks - 1), 0.5), t: 0 };
    }
    function cupN() { return rot(cup.n0, cup.axis, cup.rate * cup.t); }

    function toAim(text) {
      phase = 'aim'; tPhase = 0; path = null; landed = null; ret.x = 0; ret.y = 0; drag = null;
      msg.textContent = text; paint();
    }
    function start() {
      g.active = true; document.body.classList.add('wh-throwing'); card.style.display = '';
      window.dispatchEvent(new Event('resize'));       // the stage just got wider
      score = 0; dunks = 0; lives = LIVES;
      newCup();
      toAim('There’s a coffee cup in the other universe. Pull back like a slingshot, put the ring on the cup, and let go.');
    }
    function stop() {
      g.active = false; document.body.classList.remove('wh-throwing'); card.style.display = 'none'; paint();
      window.dispatchEvent(new Event('resize'));
    }

    function aimFov() {
      // fit the throat's disc on any screen shape
      var w = host.clientWidth || 1, h = host.clientHeight || 1;
      var px = Math.min(0.40 * h, 0.42 * w);
      return 2 * Math.atan(h * (R0 / CAM_L) / (2 * px));
    }
    function aimDir() {
      var k = 2 * Math.tan(aimFov() / 2) / (host.clientHeight || 1);
      return unit([ret.x * k, ret.y * k, -1]);
    }
    function release() {
      path = throwPath(P, aimDir()); sNow = 0; phase = 'fly'; tPhase = 0;
      msg.textContent = ''; paint();
    }

    function finish(hit) {
      tPhase = 0; phase = 'land';
      if (hit) {
        var pts = points(landed.phi);
        score += pts; dunks++;
        msg.textContent = pts === 1 ? 'Dunked! +1'
          : pts === 3 ? 'Dunked, the long way around the throat! +3'
          : 'Dunked after looping the throat! +' + pts;
        if (score > best) {
          best = score;
          try { localStorage.setItem(BEST_KEY, String(best)); } catch (e) { /* storage blocked */ }
        }
      } else {
        lives--;
        msg.textContent = at(path, 1e9).l > 0
          ? 'The wormhole threw it back. Aim inside the bright ring.'
          : 'Missed. It’s drifting through the other universe now.';
      }
      paint();
    }
    function next() {
      if (lives <= 0) {
        phase = 'over'; path = null; ret.x = ret.y = 0;
        msg.textContent = 'Out of doughnuts. You scored ' + score + '.' +
          (score < 3 ? ' Hint: the thin copies of the cup in the rim are real shots, worth 3 or more.' : '');
        paint();
        return;
      }
      if (landed) newCup();
      toAim(!landed ? 'Same cup, try again.'
        : dunks === 1 ? 'New cup. See the thin copies of it squashed into the rim? Those are real shots too, and worth more.'
        : cup.rate > 0 ? 'This one is drifting. Aim ahead of it.' : 'New cup.');
    }

    function update(dt) {
      if (!g.active) return;
      clock += dt; tPhase += dt;
      if (phase !== 'land') cup.t += dt;
      if (phase === 'fly') {
        var end = (path.pts.length - 1) * DS, from = sNow, to = Math.min(sNow + SPEED * dt, end);
        var n = cupN(), bestGap = 1e9, bestS = 0;
        for (var s = from; s <= to; s += 0.02) {
          var q = at(path, s), d = gap(q.l, normalAt(path, q.phi), CUP_L, n);
          if (d < bestGap) { bestGap = d; bestS = s; }
        }
        sNow = to;
        if (bestGap < CUP_HIT) {
          // let it reach the closest point before calling it
          var q2 = at(path, bestS + 0.05);
          if (gap(q2.l, normalAt(path, q2.phi), CUP_L, n) >= bestGap || bestGap < 0.2) {
            sNow = bestS; landed = at(path, bestS); finish(true);
          }
        } else if (to >= end) finish(false);
      } else if (phase === 'land' && tPhase > (landed ? 2.2 : 1.6)) next();
    }

    // ----------------------------------------------------------- camera --
    // The renderer keeps the camera on its own axis, so riding along the path
    // means turning the world under it: same path, plus a sky rotation.
    function view() {
      var E1 = [0, 0, 1], camL = CAM_L, phiC = 0, psi = 0, axis = [1, 0, 0], fov = aimFov();
      if (path && !still) {
        var sCam = Math.max(0, sNow - TRAIL), c = at(path, sCam);
        axis = cross3(E1, path.e2); camL = c.l; phiC = c.phi;
        var w = smooth(sNow / TRAIL);
        psi = w * Math.atan2(path.b / radius(c.l), -c.p);
        fov += (1.15 - fov) * smooth((sNow - 1) / 4);
      }
      function toCam(v) { return rot(v, axis, -phiC); }
      function face(v) { return rot(v, axis, -psi); }

      var nCup = cupN(), cz = toCam(nCup);
      var cx = toCam(unit(cross3(cup.axis, nCup))), cy = cross3(cz, cx);

      // the doughnut: in your hand, then on the path, then floating in the cup
      var tl, tn, basis, size = 0.3;
      var handL = CAM_L - 1.7, handN = unit([0, -0.40 * (1 + 0.04 * Math.sin(clock * 2)) / radius(handL), 1]);
      if (landed) {
        tl = CUP_L + 0.42 + 0.03 * Math.sin(clock * 3); tn = cz; basis = [cx, cy, cz];
      } else {
        tl = handL; tn = handN; size = 0.12;
        if (path) {
          var q = at(path, sNow), k = smooth(sNow / 1.9);
          tl = handL + (q.l - handL) * k; size = 0.12 + 0.18 * k;
          tn = toCam(unit(mix3(handN, 1 - k, normalAt(path, q.phi), k)));
        }
        var spin = path ? sNow * 0.9 : 0.25 * Math.sin(clock), k1 = unit([0.9, 0.35, 0.1]);
        basis = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map(function (v) { return rot(rot(v, k1, 0.35 + spin), axis, -psi); });
      }
      var row = [toCam([1, 0, 0]), toCam([0, 1, 0]), toCam([0, 0, 1])];
      return {
        r0: R0, camL: camL, yaw: 0, pitch: 0, fov: fov, steps: 128, time: clock,
        exoticVis: 0.35, waveVis: 0, doughnut: { active: false },
        game: {
          cam: [face([1, 0, 0]), face([0, 1, 0]), face([0, 0, -1])],   // columns: right, up, forward
          // sky matrix = transpose(world -> camera), given as columns
          sky: [[row[0][0], row[1][0], row[2][0]], [row[0][1], row[1][1], row[2][1]], [row[0][2], row[1][2], row[2][2]]],
          throwL: tl, throwN: tn, throwM: basis, throwS: size,
          cupL: CUP_L, cupN: cz, cupM: [cx, cy, cz],
          ripple: landed ? Math.max(0, 1 - tPhase / 2) : 0
        }
      };
    }

    // ------------------------------------------------------------ input --
    // Listen on the parent in the capture phase, so the lab's own drag, click
    // and wheel handlers on the canvas stay quiet during a game.
    function mine(e) { return g.active && e.target === hero; }
    ['mousedown', 'touchstart', 'touchmove', 'wheel'].forEach(function (type) {
      host.addEventListener(type, function (e) { if (mine(e)) e.stopPropagation(); }, { capture: true, passive: true });
    });
    host.addEventListener('pointerdown', function (e) {
      if (!mine(e) || phase !== 'aim' || e.button !== 0) return;
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
      try { hero.setPointerCapture(e.pointerId); } catch (err) { /* synthetic pointer */ }
    }, true);
    host.addEventListener('pointermove', function (e) {
      if (!drag || e.pointerId !== drag.id) return;
      ret.x = -(e.clientX - drag.x); ret.y = e.clientY - drag.y;   // pull down-left, aim up-right
      drag.moved = drag.moved || Math.hypot(ret.x, ret.y) > 6;
      paint();
    }, true);
    host.addEventListener('pointerup', function (e) {
      if (!drag || e.pointerId !== drag.id) return;
      var go = drag.moved; drag = null;
      if (go) release();
    }, true);
    host.addEventListener('pointercancel', function () {
      if (drag) { drag = null; ret.x = ret.y = 0; paint(); }
    }, true);
    window.addEventListener('keydown', function (e) {
      if (!g.active) return;
      if (e.key === 'Escape') { stop(); return; }
      if (phase !== 'aim' || (e.target && /^(INPUT|BUTTON|A)$/.test(e.target.tagName))) return;
      var step = e.shiftKey ? 1 : 6, mv = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
      if (mv) { ret.x += mv[0] * step; ret.y += mv[1] * step; paint(); e.preventDefault(); }
      else if (e.key === 'Enter' || e.key === ' ') { release(); e.preventDefault(); }
    });

    g.start = start; g.stop = stop; g.update = update; g.view = view;
    g._debug = function () { return { phase: phase, cup: cup, cupN: cupN(), sNow: sNow, path: path, landed: landed, score: score, lives: lives, ret: ret, fov: aimFov() }; };
    return g;
  }

  window.WormholeThrow = { create: create, _throwPath: throwPath, _gap: gap, _normalAt: normalAt, _points: points, CUP_L: CUP_L, CAM_L: CAM_L };
})();

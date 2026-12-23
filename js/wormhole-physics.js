/* =============================================================================
 * wormhole-physics.js  →  window.WormholePhysics
 * =============================================================================
 * ONE WINDOW-GLOBAL PER FILE. This file defines exactly window.WormholePhysics
 * and touches nothing else on the global object.
 *
 * Physics core — pure math. NO DOM, NO WebGL, NO Canvas. Safe to run in a
 * console or under node. This is the SINGLE SOURCE OF TRUTH for every equation
 * in the playground. The GLSL in wormhole-gl.js mirrors traceRay()
 * constant-for-constant.
 *
 * ---------------------------------------------------------------------------
 * SHARED NULL-GEODESIC CONTRACT (the GLSL in wormhole-gl.js MUST match this):
 *   Metric:  ds² = -dt² + dl² + (l²+r0²)dΩ²   (Ellis drainhole, Φ=0)
 *   r(l)   = sqrt(l*l + r0*r0)
 *   State  = (l, p, phi)
 *   RK4 derivatives:
 *       dl/dλ  =  p
 *       dp/dλ  =  b*b * l / (l*l + r0*r0)^2
 *       dφ/dλ  =  b / (l*l + r0*r0)
 *   Conserved impact parameter:  b = r(l0) * sin(theta) ;  p0 = cos(theta)
 *   Adaptive step:  dλ = H_STEP * r(l) ,  H_STEP base = 0.35
 *       (step concentrates resolution at the throat automatically)
 *   Exit when:  |l| > max(40*r0, 25)
 *   Step-budget exhausted (no exit before opts.steps) ⇒ universe:'ring'
 *       (near-critical ray winding the unstable photon orbit at the throat)
 * ---------------------------------------------------------------------------
 * Units: geometric (G=c=1, dimensionless) EVERYWHERE except budget() and
 * tidal()/doughnutSurvival(), which take r0_m (throat radius in METERS) and
 * return SI quantities.
 * ===========================================================================*/

'use strict';

(function () {
  var PI = Math.PI;
  var TWO_PI = 2 * Math.PI;

  // SI constants.
  var C = {
    G: 6.674e-11,            // m^3 kg^-1 s^-2
    c: 2.998e8,              // m s^-1
    M_JUP: 1.898e27,         // kg
    g0: 9.81,                // m s^-2
    CASIMIR_J_M3: 4.3e-4     // J/m^3, π²ħc / 720 d⁴ at d = 1 µm plate gap
  };

  // Shared geodesic-integration constants (mirrored in GLSL).
  var H_STEP = 0.35;         // base step coefficient: dλ = H_STEP * r(l)

  // -------------------------------------------------------------------------
  // metric (geometric units)
  // -------------------------------------------------------------------------

  function rFromL(l, r0) {
    return Math.sqrt(l * l + r0 * r0);
  }

  // Exotic-matter energy density (geometric). Always < 0.
  function energyDensityGeom(l, r0) {
    var r = rFromL(l, r0);
    return -(r0 * r0) / (8 * PI * (r * r * r * r));
  }

  // TRUE isometric embedding: a string laid along z(l) measures real proper
  // distance. z(l) = r0 * asinh(l/r0). Fixes the old z = l funnel.
  function embeddingZ(l, r0) {
    return r0 * Math.asinh(l / r0);
  }

  // -------------------------------------------------------------------------
  // null geodesics — the CPU mirror of the shader
  // -------------------------------------------------------------------------

  // Critical impact parameter: the unstable photon orbit sits AT the throat.
  function criticalImpact(r0) {
    return r0;
  }

  // RK4 derivative of the null-geodesic state (l, p, phi).
  // Returns [dl, dp, dphi]. b is the conserved impact parameter; r0 the throat.
  function nullDeriv(l, p, b, r0) {
    var rr = l * l + r0 * r0;        // r(l)^2
    return [
      p,                            // dl/dλ
      (b * b * l) / (rr * rr),      // dp/dλ
      b / rr                        // dφ/dλ
    ];
  }

  // traceRay(l0, theta, r0, opts) -> { b, universe, deflection, winding, path }
  //   theta : angle [rad] between the ray and the +l axis at the camera,
  //           measured in the ray's orbital plane.
  //   b     : r(l0) * sin(theta)   (conserved)
  //   p0    : cos(theta)
  //   opts  : { steps:600, lMax:max(40*r0,25), recordPath:true, h:H_STEP }
  //   h     : step coefficient. Near-critical rays (b within ~1e-5 of r0) need a
  //           finer one: the default 0.35 shifts the critical b by a few 1e-6.
  function traceRay(l0, theta, r0, opts) {
    opts = opts || {};
    var steps = (opts.steps != null) ? opts.steps : 600;
    var lMax = (opts.lMax != null) ? opts.lMax : Math.max(40 * r0, 25);
    var recordPath = (opts.recordPath != null) ? opts.recordPath : true;
    var hStep = (opts.h != null) ? opts.h : H_STEP;

    var rCam = rFromL(l0, r0);
    var b = rCam * Math.sin(theta);

    var l = l0;
    var p = Math.cos(theta);
    var phi = 0;

    // Path buffer: [l0,phi0, l1,phi1, ...]. Pre-size to steps+1 samples.
    var path = null;
    var pIdx = 0;
    if (recordPath) {
      path = new Float32Array((steps + 1) * 2);
      path[pIdx++] = l;
      path[pIdx++] = phi;
    }

    var universe = 'ring';   // default: budget exhausted (near-critical)
    var i;
    for (i = 0; i < steps; i++) {
      // Adaptive step: concentrate resolution at the throat. Floor scaled by
      // r0 when the throat is tight (prevents ring banding during collapse).
      var rNow = rFromL(l, r0);
      var dlam = hStep * rNow;
      if (r0 < 0.3) {
        // keep at least r0-scaled granularity so tight throats don't band
        var floor = hStep * r0;
        if (dlam < floor) dlam = floor;
      }

      // RK4 on (l, p, phi).
      var k1 = nullDeriv(l, p, b, r0);
      var k2 = nullDeriv(l + 0.5 * dlam * k1[0], p + 0.5 * dlam * k1[1], b, r0);
      var k3 = nullDeriv(l + 0.5 * dlam * k2[0], p + 0.5 * dlam * k2[1], b, r0);
      var k4 = nullDeriv(l + dlam * k3[0], p + dlam * k3[1], b, r0);

      l += (dlam / 6) * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]);
      p += (dlam / 6) * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1]);
      phi += (dlam / 6) * (k1[2] + 2 * k2[2] + 2 * k3[2] + k4[2]);

      if (recordPath) {
        path[pIdx++] = l;
        path[pIdx++] = phi;
      }

      if (Math.abs(l) > lMax) {
        universe = (l > 0) ? 'A' : 'B';
        break;
      }
    }

    // Trim the path buffer to the samples actually written.
    if (recordPath && pIdx < path.length) {
      path = path.subarray(0, pIdx);
    }

    // Deflection: actual total Δφ minus the FLAT-SPACE straight-line sweep for
    // the same impact parameter b between the same start and exit radii.
    //   φ_flat = arccos(b/r_start) + arccos(b/r_exit)
    // (the angle a straight chord at perpendicular distance b subtends from the
    //  origin between radius r_start and radius r_exit, through perihelion r=b).
    // In the flat limit r0→0 the geodesic IS that straight line ⇒ deflection→0,
    // exactly as the self-test requires; at r0=1 it reports real lensing in rad.
    var rExit = rFromL(l, r0);
    function flatArc(bb, rr) {
      var x = bb / rr;
      if (x >= 1) return 0;            // grazing/inside — no arc contribution
      return Math.acos(x);
    }
    // That flat chord only exists for a ray that stays in the universe it started in. A ray that
    // crosses the throat never passes through an "origin" to subtract a chord around, so its
    // deflection is its total angular sweep Δφ (convention: 0 for a radial ray, b = 0, which is not
    // bent at all). Subtracting the chord there reported −180° for the straightest ray there is.
    // "Crossed" is judged against the camera's own side, so this holds with the camera at l < 0 too
    // (the traverse flythrough ends there). A ray fired outward never reaches perihelion, so its
    // flat sweep is the difference of the two arcs, not their sum. Arcs use |b|, signed like Δφ.
    var crossed = (l0 >= 0) ? (l < 0) : (l > 0);
    var outward = !crossed && (Math.cos(theta) * (l0 >= 0 ? 1 : -1) > 0);
    var bAbs = Math.abs(b), bSign = (b < 0) ? -1 : 1;
    var phiFlat = bSign * (outward ? (flatArc(bAbs, rExit) - flatArc(bAbs, rCam))
                                   : (flatArc(bAbs, rCam) + flatArc(bAbs, rExit)));
    var deflection = crossed ? phi : phi - phiFlat;

    var winding = Math.floor(Math.abs(phi) / TWO_PI);

    return {
      b: b,
      universe: universe,
      deflection: deflection,
      winding: winding,
      turns: Math.abs(phi) / TWO_PI,   // total angle swept around the throat, in turns
      path: path
    };
  }

  // -------------------------------------------------------------------------
  // wave solver — the m-mode angular-momentum filtering result.
  // SINGLE SOURCE: GL (wave-shell texture) and panels (1D plot) both read
  // solver.amplitude.
  // -------------------------------------------------------------------------

  function makeWaveSolver(opts) {
    opts = opts || {};
    var n = (opts.n != null) ? opts.n : 400;
    var lMin = (opts.lMin != null) ? opts.lMin : -12;
    var lMax = (opts.lMax != null) ? opts.lMax : 12;

    var dl = (lMax - lMin) / (n - 1);
    var dl2 = dl * dl;

    var lGrid = new Float32Array(n);
    var i;
    for (i = 0; i < n; i++) lGrid[i] = lMin + i * dl;

    // Complex field stored as interleaved [re, im] in psi / psiOld.
    var psi = new Float32Array(n * 2);
    var psiOld = new Float32Array(n * 2);
    var amplitude = new Float32Array(n);  // |ψ|², refreshed in place by step()

    var launchSide = 0;   // sign(l0) recorded at launch — fixes hardcoded-left

    // Peak-hold transmission state. The INSTANTANEOUS opposite-side energy
    // fraction oscillates wildly as the transmitted packet sloshes and then
    // gets eaten by the absorbing edge, so it is a terrible headline number
    // (it can read 0% one frame and 97% the next). We track the PEAK fraction
    // of energy that ever reached the opposite side — the honest, stable answer
    // to "did the packet pass?". For m=0 this climbs to ~1.0 and holds; for m=5
    // it caps near its tiny tunneling fraction. Reset on every launch().
    var peakT = 0;        // max opposite-side fraction seen since launch
    var stepCount = 0;    // step() calls since launch (settling gate)
    var pending = null;   // launched packet whose first time level is not set yet
    var launchTotal = 0;  // on-grid sum |psi|^2 at launch: the denominator for T

    // CORRECTED Regge-Wheeler potential for the Ellis throat:
    //   V(l) = m(m+1)/(l²+r0²) + r0²/(l²+r0²)²
    // The second term is the curvature term that even m=0 sees (because the
    // tortoise/proper coordinate l puts the master field as ψ = r·φ). The old
    // build dropped it; this is the honesty fix.
    function potential(r0, m) {
      var V = new Float32Array(n);
      var j, rr;
      for (j = 0; j < n; j++) {
        rr = lGrid[j] * lGrid[j] + r0 * r0;     // r(l)^2
        V[j] = (m * (m + 1)) / rr + (r0 * r0) / (rr * rr);
      }
      return V;
    }

    // Launch a Gaussian wave packet: ψ = exp(-(l-l0)²/2w²) · e^{ikl}.
    // Records sign(l0) as the launch side for the transmission measurement.
    function launch(args) {
      args = args || {};
      var l0 = (args.l0 != null) ? args.l0 : 8;
      var width = (args.width != null) ? args.width : 1.5;
      var k = (args.k != null) ? args.k : 4;
      var w2 = 2 * width * width;

      // Honor the m argument if the caller passes one. Previously launch({m})
      // silently ignored it — m only took effect via solver.setM(), a footgun
      // for any caller (batch jobs, accuracy harness) that launched with {m}
      // and expected it to stick. Now the two paths agree.
      if (args.m != null) setM(args.m);

      var j, l, env, phase;
      for (j = 0; j < n; j++) {
        l = lGrid[j];
        env = Math.exp(-((l - l0) * (l - l0)) / w2);
        phase = k * l;
        psi[j * 2] = env * Math.cos(phase);
        psi[j * 2 + 1] = env * Math.sin(phase);
        psiOld[j * 2] = psi[j * 2];
        psiOld[j * 2 + 1] = psi[j * 2 + 1];
      }
      // Record the launch side. l0 > 0 ⇒ side A (+l), l0 < 0 ⇒ side B (-l).
      launchSide = (l0 >= 0) ? 1 : -1;
      peakT = 0;
      stepCount = 0;
      pending = { l0: l0, w2: w2, k: k };
      refreshAmplitude();
      launchTotal = 0;
      for (j = 0; j < n; j++) launchTotal += amplitude[j];
    }

    // The wave equation is second order, so a launch needs two time levels. Using
    // psiOld = psi means zero initial velocity, and d'Alembert then splits the
    // packet in half: one half goes to the throat, the other straight into the
    // wall behind it. A packet moving toward the throat is psi(l,t) = psi0(l + side*t),
    // so its previous level is psi0(l - side*dt).
    function setInboundHistory(dt) {
      var j, l, env;
      for (j = 0; j < n; j++) {
        l = lGrid[j] - launchSide * dt;
        env = Math.exp(-((l - pending.l0) * (l - pending.l0)) / pending.w2);
        psiOld[j * 2] = env * Math.cos(pending.k * l);
        psiOld[j * 2 + 1] = env * Math.sin(pending.k * l);
      }
      pending = null;
    }

    function refreshAmplitude() {
      var j, re, im;
      for (j = 0; j < n; j++) {
        re = psi[j * 2];
        im = psi[j * 2 + 1];
        amplitude[j] = re * re + im * im;
      }
    }

    // One leapfrog wave step over dt with `substeps` internal iterations.
    //   ψ_tt = ψ_ll − V·ψ , dt default 0.02, absorbing 30-cell edge ramp.
    function step(dt, r0, substeps) {
      dt = (dt != null) ? dt : 0.02;
      substeps = (substeps != null) ? substeps : 5;
      // The angular index m to evolve with is set via solver.setM(m) by the
      // integrator (it already calls solver.potential(r0,m) for the panel).
      // _Vcache rebuilds the potential only when r0 or m changes.
      var V = _Vcache(r0);
      var s, j;
      var dt2 = dt * dt;
      var edge = 30;
      if (pending) setInboundHistory(dt);

      for (s = 0; s < substeps; s++) {
        var nextRe, nextIm, lapRe, lapIm;
        // Interior update (leapfrog / Verlet on the wave equation).
        // Use a scratch row so we don't clobber psi mid-sweep.
        var newPsi = _scratch;
        for (j = 1; j < n - 1; j++) {
          lapRe = (psi[(j + 1) * 2] - 2 * psi[j * 2] + psi[(j - 1) * 2]) / dl2;
          lapIm = (psi[(j + 1) * 2 + 1] - 2 * psi[j * 2 + 1] + psi[(j - 1) * 2 + 1]) / dl2;
          nextRe = 2 * psi[j * 2] - psiOld[j * 2] + dt2 * (lapRe - V[j] * psi[j * 2]);
          nextIm = 2 * psi[j * 2 + 1] - psiOld[j * 2 + 1] + dt2 * (lapIm - V[j] * psi[j * 2 + 1]);
          newPsi[j * 2] = nextRe;
          newPsi[j * 2 + 1] = nextIm;
        }
        // Fixed (clamped) boundaries.
        newPsi[0] = 0; newPsi[1] = 0;
        newPsi[(n - 1) * 2] = 0; newPsi[(n - 1) * 2 + 1] = 0;

        // Absorbing edge ramp (30 cells each side).
        var d, damp;
        for (d = 0; d < edge; d++) {
          damp = 0.95 + 0.05 * (d / edge);
          newPsi[d * 2] *= damp;
          newPsi[d * 2 + 1] *= damp;
          newPsi[(n - 1 - d) * 2] *= damp;
          newPsi[(n - 1 - d) * 2 + 1] *= damp;
        }

        // Roll the time levels. The ramp has to damp BOTH levels: damping only the
        // new one reads as a velocity kick, and the edge then reflects ~80 % of
        // the packet instead of absorbing it.
        for (d = 0; d < edge; d++) {
          damp = 0.95 + 0.05 * (d / edge);
          psi[d * 2] *= damp;
          psi[d * 2 + 1] *= damp;
          psi[(n - 1 - d) * 2] *= damp;
          psi[(n - 1 - d) * 2 + 1] *= damp;
        }
        psiOld.set(psi);
        psi.set(newPsi);
      }
      refreshAmplitude();
      stepCount++;
      // Update peak-hold transmission from the freshly-evolved field.
      updatePeak();
    }

    // Compute the current opposite-side energy fraction and fold it into the
    // running peak. Only the energy that is STILL on the grid counts toward the
    // total, so once the transmitted lobe is partly absorbed the instantaneous
    // fraction can drop — but the peak we already recorded does not.
    function updatePeak() {
      var inst = instantaneousT();
      if (inst.total > 1e-9 && inst.T > peakT) peakT = inst.T;
    }

    function instantaneousT() {
      var leftE = 0, rightE = 0, total = 0;
      var j, a;
      for (j = 0; j < n; j++) {
        a = amplitude[j];
        total += a;
        if (lGrid[j] < 0) leftE += a; else rightE += a;
      }
      var oppositeE, sameE;
      if (launchSide >= 0) { oppositeE = leftE; sameE = rightE; }
      else { oppositeE = rightE; sameE = leftE; }
      // Fractions of what was LAUNCHED. Dividing by what is still on the grid made
      // T + R = 1 by construction, so it could never show energy going missing.
      if (launchTotal < 1e-12) return { T: 0, R: 0, total: 0 };
      return { T: oppositeE / launchTotal, R: sameE / launchTotal, total: total };
    }

    // Potential cache keyed by r0 and the solver's current m. m is set by
    // potential() being the source of truth; we keep a tiny cache so step()
    // doesn't rebuild V each substep. The integrator calls potential(r0,m)
    // for the panel anyway; here we recompute when r0 or m changes.
    var _Vr0 = null, _Vm = null, _Varr = null;
    var _m = 0;
    function setM(m) { _m = m; }
    function _Vcache(r0) {
      if (_Varr && _Vr0 === r0 && _Vm === _m) return _Varr;
      _Varr = potential(r0, _m);
      _Vr0 = r0;
      _Vm = _m;
      return _Varr;
    }

    var _scratch = new Float32Array(n * 2);

    // Transmission / reflection from the ACTUAL launch side (fixes the
    // hardcoded-left bug). T = energy on the side OPPOSITE the recorded launch
    // side / total. sum = T + R, an energy-conservation sanity number.
    // The HEADLINE number is the peak-hold transmission: the maximum fraction
    // of energy that ever reached the far side. This is the honest answer to
    // "did the packet pass the angular-momentum barrier?" — it does not flicker
    // as the transmitted lobe sloshes or gets absorbed at the boundary.
    //   • m=0: peakT climbs to ≈1.0 and holds — "m=0 passes" reads as ≥90%.
    //   • m=5: peakT caps at the tiny tunneling fraction (~0.07) — "high m
    //     reflects" reads honestly.
    // We report R = 1 − T so the displayed T+R is exactly 1 (the partition is a
    // definition: everything that didn't transmit is reflected). The separate
    // `sumLive` field carries the true on-grid energy ratio for anyone wanting
    // the raw conservation check; the self-test uses `sumLive`.
    //
    // `instT` exposes the raw instantaneous opposite-side fraction for callers
    // that genuinely want the live (sloshing) value.
    function getTransmission() {
      var inst = instantaneousT();
      // Fold the latest frame into the peak even if step() wasn't the caller
      // (e.g. immediately after launch with no steps yet).
      if (inst.total > 1e-9 && inst.T > peakT) peakT = inst.T;

      var T = peakT;
      if (T < 0) T = 0; else if (T > 1) T = 1;
      var R = 1 - T;
      return {
        T: T,
        R: R,
        sum: T + R,            // exactly 1 by construction (T + (1−T))
        sumLive: inst.total > 1e-12 ? (inst.T + inst.R) : 0,  // raw on-grid ratio
        instT: inst.T,         // live sloshing value (for debug / sonification)
        instR: inst.R,
        settled: stepCount >= 40
      };
    }

    return {
      n: n,
      lGrid: lGrid,
      amplitude: amplitude,
      potential: potential,
      setM: setM,             // tell the solver which m to evolve with
      launch: launch,
      step: step,
      getTransmission: getTransmission
    };
  }

  // -------------------------------------------------------------------------
  // stability — PEDAGOGICAL TOY. Label it everywhere.
  // The static Ellis throat is genuinely unstable
  // (González–Guzmán–Sarbach 2009). This invented-force ODE is a teaching
  // device only, in the spirit of stability.py.
  // -------------------------------------------------------------------------

  function stabilityStep(s, exotic, collapseRate, dt) {
    var F = exotic / (s.r0 * s.r0 + 0.01) - collapseRate * s.r0;
    s.v += F * dt;
    s.v *= 0.99;             // damping
    s.r0 += s.v * dt;
    if (s.r0 < 0.05) { s.r0 = 0.05; s.v = 0; }
    if (s.r0 > 3) { s.r0 = 3; s.v = 0; }
    return s;
  }

  // -------------------------------------------------------------------------
  // SI instruments — exotic-matter budget (the Jupiter counter / 46-order gap at r0 = 1 m)
  // -------------------------------------------------------------------------

  function budget(r0_m) {
    var c = C.c, G = C.G;
    var c2 = c * c;
    var c4 = c2 * c2;

    var rho_J_m3 = c4 / (8 * PI * G * r0_m * r0_m);   // J/m³ (magnitude; ρ<0)
    var rho_kg_m3 = rho_J_m3 / c2;                    // kg/m³ via explicit /c²
    var totalE_J = (PI * c4 * r0_m) / (2 * G);        // ≈ 1.90e44 · (r0_m/1m)
    var jupiters = totalE_J / (C.M_JUP * c2);         // ≈ 1.11 per meter
    var gapOrders = Math.log10(rho_J_m3 / C.CASIMIR_J_M3);

    return {
      rho_J_m3: rho_J_m3,
      rho_kg_m3: rho_kg_m3,
      totalE_J: totalE_J,
      jupiters: jupiters,
      gapOrders: gapOrders
    };
  }

  // -------------------------------------------------------------------------
  // SI instruments — tidal survivability for a traveler of height xi.
  // -------------------------------------------------------------------------

  function tidal(r0_m, vFrac, xi) {
    xi = (xi != null) ? xi : 2.0;
    var c = C.c;
    var beta2 = vFrac * vFrac;
    if (beta2 >= 1) beta2 = 0.999999;            // guard γ
    var gamma2 = 1 / (1 - beta2);
    var v = vFrac * c;

    var accel_ms2 = gamma2 * (v * v) * xi / (r0_m * r0_m);
    var accel_g = accel_ms2 / C.g0;
    // Minimum throat radius for ≤ g0 of tidal acceleration on a height-xi body:
    //   g0 = γ²(vc)²·xi / r0²  ⇒  r0 = γ·vc·sqrt(xi/g0)
    var gamma = Math.sqrt(gamma2);
    var minComfortR0_m = gamma * v * Math.sqrt(xi / C.g0);

    return {
      accel_ms2: accel_ms2,
      accel_g: accel_g,
      minComfortR0_m: minComfortR0_m,
      radialTidal: 0   // exactly 0 for Φ=0 Ellis — display the fact
    };
  }

  // -------------------------------------------------------------------------
  // THE DOUGHNUT — mascot test object crossing the throat.
  // -------------------------------------------------------------------------

  // RK4 derivative of the doughnut's timelike geodesic state (l, p, phiTL).
  // Φ=0 Ellis ⇒ conserved E and L; default send L=0 (clean radial crossing).
  //   dl/dτ     =  p
  //   dp/dτ     = +(L*L) * l / (l*l + r0*r0)^2     (angular barrier: pushes outward)
  //   From the constraint p² = E² − 1 − L²/r², d/dτ gives p' = +L² l / r⁴, the same sign as
  //   the null case. (It read −L² l / r⁴, which pulled bodies into the throat.)
  //   dphiTL/dτ =  L / (l*l + r0*r0)
  function timelikeDeriv(l, p, L, r0) {
    var rr = l * l + r0 * r0;
    return [
      p,
      (L * L) * l / (rr * rr),
      L / rr
    ];
  }

  function doughnutStepTimelike(s, r0, dTau, opts) {
    opts = opts || {};
    var L = (opts.L != null) ? opts.L : 0;
    // E is conserved; used only for the self-check below (not in the ODE).
    var E = (opts.E != null) ? opts.E : 1;

    var l = s.l, p = s.p;
    var phiTL = (s.phiTL != null) ? s.phiTL : 0;

    var k1 = timelikeDeriv(l, p, L, r0);
    var k2 = timelikeDeriv(l + 0.5 * dTau * k1[0], p + 0.5 * dTau * k1[1], L, r0);
    var k3 = timelikeDeriv(l + 0.5 * dTau * k2[0], p + 0.5 * dTau * k2[1], L, r0);
    var k4 = timelikeDeriv(l + dTau * k3[0], p + dTau * k3[1], L, r0);

    s.l = l + (dTau / 6) * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]);
    s.p = p + (dTau / 6) * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1]);
    s.phiTL = phiTL + (dTau / 6) * (k1[2] + 2 * k2[2] + 2 * k3[2] + k4[2]);
    s.tau = (s.tau != null ? s.tau : 0) + dTau;

    // Self-check constraint (not enforced): p² = E² − (1 + L²/r²).
    // Available for callers who want to verify conservation; we don't mutate.
    s._E = E;
    return s;
  }

  // Turning point of the radial motion. For the timelike normalization
  //   p² = E² − (1 + L²/r²)  ,  r² = l² + r0² ,
  // the motion stalls where p = 0:  E² − 1 = L²/r²  ⇒  r² = L²/(E²−1).
  // Then l_turn² = r² − r0² = L²/(E²−1) − r0².
  //   • If E ≤ 1 (not enough energy) there is no inward-then-out turning point
  //     in the usual sense — but with L=0 the object simply falls through.
  //   • null  ⇒ the doughnut TRAVERSES (no barrier it can't pass).
  //   • else  ⇒ it stalls at sqrt(L²/(E²−1) − r0²) and bounces (the massive-
  //     object analogue of the m-mode wave filter).
  function doughnutTurningPoint(r0, E, L) {
    if (L === 0) return null;            // radial — always traverses
    var denom = E * E - 1;
    if (denom <= 0) {
      // E ≤ 1 with L>0: bound/marginal. The centrifugal barrier l²+r0² ≥ r0²
      // means r²_turn = L²/denom is non-physical (denom ≤ 0); object cannot
      // even reach the throat region radially — treat as a turning point at
      // the launch side (reflects). Use the smallest l where p²<0 begins.
      // With denom ≤ 0, p² = E²−1 − L²/r² < 0 everywhere ⇒ never a valid
      // timelike crossing; report a turning point at the throat boundary.
      return 0;  // stalls/bounces immediately at the throat scale
    }
    var rTurn2 = (L * L) / denom;
    var lTurn2 = rTurn2 - r0 * r0;
    if (lTurn2 <= 0) {
      // Turning radius is inside the throat ⇒ no real barrier; traverses.
      return null;
    }
    return Math.sqrt(lTurn2);
  }

  // Dimensionless tidal strain factors used DIRECTLY by the GL torus deform.
  //   Φ = 0 Ellis: nothing pulls along the motion, so radial = 1 exactly. Across it,
  //   geodesic deviation gives d²ξ/dτ² = +γ²v²·(r''/r)·ξ with r''/r = r0²/r⁴ > 0:
  //   neighbours are pushed apart. The body gets wider, not longer.
  //   lateral = 1 + K·γ²·(vFrac·c)²·ξ_dough·r0²/r(l)⁴
  //   Peaks at the throat, where it equals tidal()'s γ²v²ξ/r0².
  var XI_DOUGH = 0.1;        // doughnut size scale [m]
  // Tune K so that at r0=1 (interpreted with the doughnut's local accel) and
  // vFrac=0.01, the strain contribution K·a_local ≈ 1 at the throat (l=0).
  //   a_local(l=0) = γ²(vc)²·ξ / r0²  ;  at v=0.01c, r0=1: γ²≈1,
  //   (vc)² = (0.01·c)² ≈ (2.998e6)² ≈ 8.988e12 ; ·ξ(0.1) = 8.988e11 ; /1 = 8.988e11.
  //   K = 1 / 8.988e11 ≈ 1.1125e-12 so K·a_local ≈ 1.
  var K_STRAIN = 1 / (Math.pow(0.01 * C.c, 2) * XI_DOUGH);

  function doughnutTidalStrain(l, vFrac, r0) {
    var beta2 = vFrac * vFrac;
    if (beta2 >= 1) beta2 = 0.999999;
    var gamma2 = 1 / (1 - beta2);
    var v = vFrac * C.c;
    var r = rFromL(l, r0);
    var aLocal = gamma2 * (v * v) * XI_DOUGH * r0 * r0 / (r * r * r * r);
    var s = K_STRAIN * Math.abs(aLocal);
    return {
      radial: 1,
      lateral: 1 + s
    };
  }

  // Survival verdict for a body of size xi crossing now. Powers the HUD for
  // both the doughnut (xi=0.1) AND a human (xi=2.0). Gated 1g comfort / 10g
  // survival. Small throat ⇒ 'lethal'.
  function doughnutSurvival(r0_m, vFrac, xi) {
    var t = tidal(r0_m, vFrac, xi);
    var verdict;
    if (t.accel_g <= 1) verdict = 'comfortable';
    else if (t.accel_g <= 10) verdict = 'survivable';
    else verdict = 'lethal';
    return {
      accel_g: t.accel_g,
      verdict: verdict,
      minComfortR0_m: t.minComfortR0_m
    };
  }

  // -------------------------------------------------------------------------
  // self test — run at startup; the integrator logs PASS/FAIL lines.
  // -------------------------------------------------------------------------

  function selfTest() {
    var results = [];

    function approx(a, b, tol) { return Math.abs(a - b) <= tol; }

    // 1. Straight-line limit: a nearly-flat throat (r0=0.001) should barely
    //    deflect a ray aimed INWARD (theta near π) from l0=8. theta is measured
    //    from the +l axis, which points OUTWARD at the camera, so an inward ray
    //    (toward the throat) has theta near π. A small impact parameter through
    //    a flat throat sweeps ≈π total and exits ⇒ deflection ≈ 0.
    (function () {
      // Aim an inward ray (theta near π) with a clear impact parameter b=4
      // through a nearly-flat throat (r0=0.001). Since the geometry is almost
      // flat, the integrated geodesic must coincide with the flat straight-line
      // sweep ⇒ deflection ≈ 0.
      var r0 = 0.001;
      var rCam = rFromL(8, r0);
      var theta = PI - Math.asin(4 / rCam);
      var r = traceRay(8, theta, r0, { steps: 8000, recordPath: false });
      var degDeflect = Math.abs(r.deflection) * 180 / PI;
      results.push({
        name: 'straight-line limit (r0=0.001) deflection < 0.1°',
        expected: '< 0.1°',
        actual: degDeflect.toFixed(4) + '°',
        pass: degDeflect < 0.1
      });
    })();

    // 2. Critical threshold: b = r0(1 ± 0.02) at r0=1 must straddle the photon
    //    orbit, and each ray must land in the SPECIFIC universe the geometry
    //    dictates. traceRay labels the exit side by the sign of l: the camera
    //    sits at l0=+8, so 'A' is the near (camera) universe and 'B' is the far
    //    one. A sub-critical ray (b<r0) clears the throat and exits at l<0 ⇒ 'B';
    //    a super-critical ray (b>r0) turns around before the throat and exits
    //    back at l>0 ⇒ 'A'. "They merely differ" would also pass if the labels
    //    were swapped, so both sides are asserted explicitly.
    (function () {
      var r0 = 1;
      // theta chosen so b = r0 * sin(theta), aimed INWARD (theta near π).
      var rCam = rFromL(8, r0);
      var thetaLow = PI - Math.asin((r0 * 0.98) / rCam);   // b<r0, inward
      var thetaHigh = PI - Math.asin((r0 * 1.02) / rCam);  // b>r0, inward
      var rLow = traceRay(8, thetaLow, r0, { steps: 4000, recordPath: false });
      var rHigh = traceRay(8, thetaHigh, r0, { steps: 4000, recordPath: false });
      var subCriticalReachesFar = (rLow.universe === 'B');
      var superCriticalReturnsNear = (rHigh.universe === 'A');
      results.push({
        name: 'critical threshold b≈r0: b<r0 reaches far universe B, b>r0 returns to near universe A',
        expected: 'low(b<r0)=B, high(b>r0)=A',
        actual: 'low(b<r0)=' + rLow.universe + ' high(b>r0)=' + rHigh.universe,
        pass: subCriticalReachesFar && superCriticalReturnsNear
      });
    })();

    // 3. Weak-field lensing: for an impact parameter well outside the throat the
    //    Ellis deflection has the closed-form leading term
    //        α ≈ (π/4)·(r0/b)²        (Chetouani & Clément 1984; Nakajima & Asada 2012)
    //    — note the b⁻² fall-off, not Schwarzschild's b⁻¹, because the Ellis
    //    drainhole has zero ADM mass. At b = 10·r0 the next term is O((r0/b)⁴)
    //    and the finite start/exit radii of the integration contribute well
    //    under 1 %, so the integrator must reproduce the closed form to 3 %.
    //    This is a genuine invariant of the metric: RK4 drift, a wrong sign in
    //    nullDeriv, or a broken flat-arc subtraction all break it.
    (function () {
      var r0 = 1;
      var l0 = 20;
      var b = 10 * r0;
      var rCam = rFromL(l0, r0);
      var theta = PI - Math.asin(b / rCam);          // b = 10·r0, aimed inward
      var r = traceRay(l0, theta, r0, { steps: 1500, recordPath: false });
      var weakField = (PI / 4) * (r0 * r0) / (b * b);
      var rel = Math.abs(r.deflection - weakField) / weakField;
      var TOL = 0.03;
      var pass = isFinite(r.deflection) && r.universe === 'A' && rel <= TOL;
      results.push({
        name: 'weak-field lensing (b=10·r0) matches α=(π/4)(r0/b)² to 3 %',
        expected: '≈' + weakField.toFixed(6) + ' rad (±3 %), exits to A',
        actual: r.deflection.toFixed(6) + ' rad (' + (rel * 100).toFixed(2) + '% off), univ=' + r.universe,
        pass: pass
      });
    })();

    // 4. m=0 PASSES: peak-hold transmission for an m=0 packet must reach the
    //    brand claim (T_peak ≥ 0.9 — "the shell sails through"), and on-grid
    //    energy must be conserved before absorption (sumLive ∈ [0.95, 1.0])
    //    sampled mid-flight while the packet is still on the grid.
    (function () {
      var solver = makeWaveSolver({ n: 400, lMin: -12, lMax: 12 });
      solver.launch({ l0: 8, width: 1.5, k: 4, m: 0 });   // m honored via launch
      var k, sumLiveMid = 1;
      for (k = 0; k < 250; k++) {
        solver.step(0.02, 1.0, 5);                        // 1250 substeps
        if (k === 30) sumLiveMid = solver.getTransmission().sumLive; // pre-absorption
      }
      var tr = solver.getTransmission();
      var passes = tr.T >= 0.9;                            // m=0 sails through
      var conserved = sumLiveMid >= 0.95 && sumLiveMid <= 1.0001;
      results.push({
        name: 'm=0 PASSES (peak T ≥ 0.90) & energy conserved on grid',
        expected: 'peakT ≥ 0.90, mid-flight sumLive ∈ [0.95, 1.0]',
        actual: 'peakT=' + tr.T.toFixed(3) + ' (m=0 sails through), ' +
          'sumLive@step30=' + sumLiveMid.toFixed(3),
        pass: passes && conserved
      });
    })();

    // 4b. HIGH-m REFLECTS: an m=5 packet at the same default launch must be
    //     mostly reflected — peak transmission ≤ 0.10 (the angular-momentum
    //     filter). This is the other half of the signature contrast.
    (function () {
      var solver = makeWaveSolver({ n: 400, lMin: -12, lMax: 12 });
      solver.launch({ l0: 8, width: 1.5, k: 4, m: 5 });
      var k;
      for (k = 0; k < 200; k++) solver.step(0.02, 1.0, 5);
      var tr = solver.getTransmission();
      results.push({
        name: 'high-m REFLECTS (m=5 peak T ≤ 0.10)',
        expected: 'peakT ≤ 0.10',
        actual: 'peakT=' + tr.T.toFixed(3) + ' (m=5 piles up & reflects)',
        pass: tr.T <= 0.10
      });
    })();

    // 4c. PHOTON ORBIT: the throat orbit is unstable at one e-fold per radian, so
    //     aiming 10x closer to b = r0 buys exactly ln(10)/2pi = 0.3665 more turns.
    (function () {
      var rCam = rFromL(8, 1);
      function turnsAt(d) {
        return traceRay(8, PI - Math.asin((1 + d) / rCam), 1, { steps: 8000, h: 0.1, recordPath: false }).turns;
      }
      var gain = turnsAt(1e-4) - turnsAt(1e-3), want = Math.LN10 / TWO_PI;
      results.push({
        name: 'photon orbit: 10x closer aim adds ln(10)/2pi turns (1 %)',
        expected: want.toFixed(4) + ' turns',
        actual: gain.toFixed(4) + ' turns',
        pass: Math.abs(gain - want) <= 0.01 * want
      });
    })();

    // 5. Isometric embedding: z(0)=0 and slope sanity (dz/dl|0 = 1 since
    //    asinh'(0)=1 and the r0 prefactor cancels: d/dl[r0·asinh(l/r0)] = 1/√(1+(l/r0)²)).
    (function () {
      var z0 = embeddingZ(0, 1);
      var eps = 1e-5;
      var slope0 = (embeddingZ(eps, 1) - embeddingZ(-eps, 1)) / (2 * eps);
      var pass = approx(z0, 0, 1e-12) && approx(slope0, 1, 1e-4);
      results.push({
        name: 'isometric embedding z(0)=0, slope(0)=1',
        expected: 'z=0, dz/dl=1',
        actual: 'z=' + z0.toExponential(2) + ', slope=' + slope0.toFixed(5),
        pass: pass
      });
    })();

    // 6. Doughnut: L=0 traverses (turning point null); strain peaks at throat.
    (function () {
      var tp = doughnutTurningPoint(1, 1.0, 0);
      var strThroat = doughnutTidalStrain(0, 0.1, 1).lateral;
      var strFar = doughnutTidalStrain(8, 0.1, 1).lateral;
      var pass = (tp === null) && (strThroat > strFar) && (strFar > 1) &&
        (doughnutTidalStrain(0, 0.1, 1).radial === 1);
      results.push({
        name: 'doughnut L=0 traverses & widens most at throat',
        expected: 'turningPoint=null, radial=1, lateral(0)>lateral(8)>1',
        actual: 'tp=' + tp + ', w(0)=' + strThroat.toFixed(4) +
          ', w(8)=' + strFar.toFixed(4),
        pass: pass
      });
    })();

    var passed = results.every(function (r) { return r.pass; });
    return { passed: passed, results: results };
  }

  // -------------------------------------------------------------------------
  // export — exactly one window-global.
  // -------------------------------------------------------------------------

  var WormholePhysics = {
    VERSION: '1.0.0',
    C: C,
    H_STEP: H_STEP,

    rFromL: rFromL,
    energyDensityGeom: energyDensityGeom,
    embeddingZ: embeddingZ,

    criticalImpact: criticalImpact,
    traceRay: traceRay,

    makeWaveSolver: makeWaveSolver,

    stabilityStep: stabilityStep,

    budget: budget,
    tidal: tidal,

    doughnutStepTimelike: doughnutStepTimelike,
    doughnutTurningPoint: doughnutTurningPoint,
    doughnutTidalStrain: doughnutTidalStrain,
    doughnutSurvival: doughnutSurvival,

    selfTest: selfTest
  };

  // Browser global.
  if (typeof window !== 'undefined') {
    window.WormholePhysics = WormholePhysics;
  }
  // node / headless test harness.
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = WormholePhysics;
  }
})();

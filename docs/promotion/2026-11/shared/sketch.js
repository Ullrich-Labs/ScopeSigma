/* ScopeΣ sketch kit: hand-drawn line illustrations for promotional pages.
 * Rendered as vector SVG with Rough.js (MIT, vendor/rough.js). Every shape takes the next
 * fixed seed, so a page renders identically on every build. Text stays real text.
 * Usage: var k = new SDSketch(svgElement, firstSeed); k.person(...); k.laptop(...);
 */
(function () {
  "use strict";
  var NS = "http://www.w3.org/2000/svg";
  var C = {
    ink: "#1e2a38", gray: "#5f6b7a", hatch: "#aeb8c6", hatchDark: "#8592a3", paper: "#ffffff",
    blue: "#235ac7", blueFill: "#e0e9f9", blueMid: "#9fb8ea",
    amber: "#b5700b", yellow: "#ffd35e", red: "#a3262b", green: "#2c7a51", greenFill: "#e1f0e7"
  };
  /* Inter before the generic family: it covers glyphs Patrick Hand lacks (Greek Σ) with a
   * shipped font instead of a platform fallback such as Comic Sans or Times. */
  var HAND = "'Patrick Hand', Inter, cursive";
  var SANS = "Inter, sans-serif";

  function K(svg, seed) { this.svg = svg; this.rc = rough.svg(svg); this.seed = seed || 1; this.layer = svg; }
  var P = K.prototype;
  K.C = C; K.HAND = HAND; K.SANS = SANS;

  P.o = function (x) {
    return Object.assign({ stroke: C.ink, strokeWidth: 1.8, roughness: 0.55, bowing: 0.45,
      disableMultiStroke: true, disableMultiStrokeFill: true, fillWeight: 0.75, hachureGap: 6.5,
      hachureAngle: -45, seed: this.seed++ }, x || {});
  };
  P.add = function (n) { this.layer.appendChild(n); return n; };
  P.g = function (tf, fn) {
    var g = document.createElementNS(NS, "g");
    if (tf) g.setAttribute("transform", tf);
    this.layer.appendChild(g);
    var prev = this.layer; this.layer = g;
    if (fn) fn.call(this);
    this.layer = prev;
    return g;
  };

  /* Rough primitives */
  P.line = function (x1, y1, x2, y2, o) { return this.add(this.rc.line(x1, y1, x2, y2, this.o(o))); };
  P.path = function (d, o) { return this.add(this.rc.path(d, this.o(o))); };
  P.rect = function (x, y, w, h, o) { return this.add(this.rc.rectangle(x, y, w, h, this.o(o))); };
  P.ellipse = function (cx, cy, w, h, o) { return this.add(this.rc.ellipse(cx, cy, w, h, this.o(o))); };
  P.circle = function (cx, cy, d, o) { return this.add(this.rc.circle(cx, cy, d, this.o(o))); };
  P.poly = function (pts, o) { return this.add(this.rc.polygon(pts, this.o(o))); };
  P.fillWhite = function (o) { return Object.assign({ fill: C.paper, fillStyle: "solid" }, o || {}); };
  P.hatched = function (o) { return Object.assign({ fill: C.hatch, fillStyle: "hachure" }, o || {}); };

  /* Crisp pen strokes for small details (faces, ticks, arrowheads). */
  P.pen = function (d, w, color, extra) {
    var e = document.createElementNS(NS, "path");
    e.setAttribute("d", d);
    e.setAttribute("fill", (extra && extra.fill) || "none");
    e.setAttribute("stroke", color || C.ink);
    e.setAttribute("stroke-width", w || 1.6);
    e.setAttribute("stroke-linecap", "round");
    e.setAttribute("stroke-linejoin", "round");
    if (extra && extra.dash) e.setAttribute("stroke-dasharray", extra.dash);
    return this.add(e);
  };
  P.dot = function (x, y, r, color) {
    var e = document.createElementNS(NS, "circle");
    e.setAttribute("cx", x); e.setAttribute("cy", y); e.setAttribute("r", r); e.setAttribute("fill", color || C.ink);
    return this.add(e);
  };
  P.text = function (x, y, str, o) {
    o = o || {};
    var lines = Array.isArray(str) ? str : String(str).split("\n");
    var size = o.size || 16, lh = o.lh || size * 1.1;
    var e = document.createElementNS(NS, "text");
    e.setAttribute("x", x); e.setAttribute("y", y);
    e.setAttribute("text-anchor", o.anchor || "start");
    if (o.rotate) e.setAttribute("transform", "rotate(" + o.rotate + " " + x + " " + y + ")");
    e.setAttribute("style", "font-family:" + (o.family || HAND) + ";font-size:" + size + "px;fill:" + (o.color || C.ink) +
      ";font-weight:" + (o.weight || 400) + (o.ls ? ";letter-spacing:" + o.ls : "") +
      ";font-variant-numeric:tabular-nums" + (o.css ? ";" + o.css : ""));
    lines.forEach(function (ln, i) {
      var s = document.createElementNS(NS, "tspan");
      s.setAttribute("x", x); if (i) s.setAttribute("dy", lh);
      s.textContent = ln; e.appendChild(s);
    });
    return this.add(e);
  };

  /* Arrows: a hand-drawn quadratic curve with an open head. bend > 0 bows to the left of travel. */
  P.arrow = function (x1, y1, x2, y2, o) {
    o = o || {};
    var bend = o.bend == null ? 0.15 : o.bend;
    var mx = (x1 + x2) / 2, my = (y1 + y2) / 2, dx = x2 - x1, dy = y2 - y1;
    var cx = mx - dy * bend, cy = my + dx * bend;
    var col = o.color || C.ink, w = o.width || 1.7;
    var ro = { stroke: col, strokeWidth: w, roughness: 0.45, bowing: 0.2 };
    if (o.dash) ro.strokeLineDash = o.dash;
    this.path("M" + x1 + " " + y1 + " Q" + cx + " " + cy + " " + x2 + " " + y2, ro);
    var ang = Math.atan2(y2 - cy, x2 - cx), L = o.head || 9, a = 0.48;
    this.pen("M" + (x2 - L * Math.cos(ang - a)) + " " + (y2 - L * Math.sin(ang - a)) + " L" + x2 + " " + y2 +
      " L" + (x2 - L * Math.cos(ang + a)) + " " + (y2 - L * Math.sin(ang + a)), w, col);
  };
  P.badge = function (x, y, n, r) {
    r = r || 11;
    this.dot(x, y, r, C.ink);
    this.text(x, y + r * 0.37, String(n), { family: SANS, size: r * 1.02, weight: 700, color: "#fff", anchor: "middle" });
  };
  P.header = function (x, y, n, title) {
    this.badge(x + 11, y, n, 11);
    this.text(x + 30, y + 4.6, title, { family: SANS, size: 12.6, weight: 700, ls: "0.14em", color: C.ink });
  };
  /* Highlighter pen behind an existing text element: three translucent strokes (the manual's tip
   * style) sized from the rendered text, covering its full height. Call after k.text(...). */
  var MARK = [
    ["M2.5 6.5C45 3 118 4.5 197.5 5.5c1.6 9 1.2 19-.4 28.5C130 37 58 36.5 1.8 34.5c-1.2-9-1.3-18.5.7-28z", "#ffe34d", 0.78],
    ["M5 3.5C72 1.5 150 2.5 195 4.2l.8 15.5C122 22.5 52 21 4.2 22.8z", "#ffd21f", 0.42],
    ["M3 24.5c62-2.2 128-1.2 194 1.3l-.6 8.4C130 37 62 36.2 3.4 34.6z", "#ffd21f", 0.3]
  ];
  P.highlightText = function (textEl, padX, padY) {
    var b = textEl.getBBox(), size = parseFloat(textEl.style.fontSize) || 16;
    var px = padX == null ? size * 0.4 : padX, py = padY == null ? size * 0.04 : padY;
    var x = b.x - px, y = b.y - py, w = b.width + 2 * px, h = b.height + 2 * py;
    var g = document.createElementNS(NS, "g");
    g.setAttribute("transform", "translate(" + x + " " + y + ") scale(" + w / 200 + " " + h / 40 + ")");
    MARK.forEach(function (m) {
      var p = document.createElementNS(NS, "path");
      p.setAttribute("d", m[0]); p.setAttribute("fill", m[1]); p.setAttribute("fill-opacity", m[2]);
      g.appendChild(p);
    });
    textEl.parentNode.insertBefore(g, textEl);
    return g;
  };
  P.check = function (x, y, s, color) {
    s = s || 1;
    this.pen("M" + x + " " + (y + 5 * s) + " l" + 4.5 * s + " " + 4.5 * s + " l" + 9 * s + " " + -11 * s, 2.1 * Math.min(s, 1.3), color || C.green);
  };

  /* People: a bust in a 140 x 150 box, facing right by default.
   * o: { facing: "left"|"right", hair: "short"|"bun", glasses, cut: torso bottom (local y), arm: "raise" } */
  P.person = function (x, y, s, o) {
    o = o || {};
    var k = this, flip = o.facing === "left";
    var tf = "translate(" + x + "," + y + ") " + (flip ? "translate(" + 140 * s + ",0) scale(" + -s + "," + s + ")" : "scale(" + s + ")");
    var ang = flip ? 45 : -45;
    return this.g(tf, function () {
      var hatch = { fill: C.hatch, fillStyle: "hachure", hachureAngle: ang, hachureGap: 6.5, fillWeight: 0.7 };
      // torso and collar
      var b = o.cut || 152;  // local y where the torso ends (hidden behind a desk when seated)
      k.path("M12 " + b + " C14 121 31 106 55 99 L66 110 L77 99 C101 106 118 121 120 " + b + " Z", hatch);
      k.path("M58 82 L57 100", {}); k.path("M75 82 L76 100", {});
      k.path("M55 99 L66 113 L77 99", { strokeWidth: 1.6 });
      if (o.hair === "bun") k.circle(47, 20, 17, Object.assign({}, hatch, { hachureGap: 4.5 }));
      // head
      k.path("M66 24 C83 24 91 36 91 50 C91 64 84 79 70 81 C55 83 43 72 42 55 C41 37 51 24 66 24 Z", k.fillWhite());
      // hair
      if (o.hair === "bun") {
        k.path("M43 55 C40 34 51 22 66 22 C80 22 89 30 89 40 C80 34 69 33 59 37 C52 40 47 47 47 57 Z", Object.assign({}, hatch, { hachureGap: 4.5 }));
      } else {
        k.path("M42 54 C39 32 51 20 67 20 C82 20 91 28 90 41 C84 35 74 33 63 35 C55 37 49 44 48 55 Z", Object.assign({}, hatch, { hachureGap: 4.5 }));
      }
      // ear, face
      k.pen("M49 50 C42 49 42 62 50 62", 1.7);
      k.dot(78.5, 51, 1.9);
      k.pen("M74.5 44.5 q4 -2.2 8.5 -0.4", 1.5);
      k.pen("M89.5 49 q5 5.6 0.6 9.4", 1.6);
      k.pen("M76 67.5 q5.5 3.2 10 -1.2", 1.6);
      if (o.glasses) {
        k.pen("M71.5 51 a7 6.5 0 1 0 14 0 a7 6.5 0 1 0 -14 0", 1.5);
        k.pen("M71.5 50 L51 48.5", 1.4);
      }
      if (o.arm === "raise") {
        k.path("M101 122 C109 121 115 113 117 103 L124 104 C122 117 114 129 104 132", k.fillWhite({ strokeWidth: 1.6 }));
        k.pen("M117 103 q-1 -8 2 -9 M120 102 q0 -9 3 -9.5 M123 103 q2 -7 4.5 -6.5 M125 106 q4 -3 6 -1", 1.5);
      }
    });
  };

  P.desk = function (x, y, w, o) {
    o = o || {};
    this.rect(x, y, w, 11, this.hatched({ hachureGap: 5.5 }));
    var leg = o.leg || 34;
    this.line(x + 16, y + 11, x + 16, y + 11 + leg);
    this.line(x + w - 16, y + 11, x + w - 16, y + 11 + leg);
  };

  /* Laptop seen from the front; screenFn(x, y, w, h) draws the screen content. */
  P.laptop = function (x, y, w, h, screenFn) {
    this.rect(x, y, w, h, this.fillWhite({ strokeWidth: 2 }));
    this.rect(x + 7, y + 7, w - 14, h - 15, { strokeWidth: 1.3 });
    if (screenFn) screenFn.call(this, x + 7, y + 7, w - 14, h - 15);
    this.poly([[x - 2, y + h], [x + w + 2, y + h], [x + w + 13, y + h + 10], [x - 13, y + h + 10]], this.fillWhite({ strokeWidth: 1.8 }));
    this.pen("M" + (x + 6) + " " + (y + h + 5) + " L" + (x + w - 6) + " " + (y + h + 5), 1.1, C.hatchDark, { dash: "3 3.5" });
  };
  P.monitor = function (x, y, w, h, screenFn) {
    var cx = x + w / 2;
    this.poly([[cx - 10, y + h - 2], [cx + 10, y + h - 2], [cx + 14, y + h + 20], [cx - 14, y + h + 20]], this.fillWhite({ strokeWidth: 1.6 }));
    this.rect(cx - 38, y + h + 20, 76, 7, this.hatched({ hachureGap: 4 }));
    this.rect(x, y, w, h, this.fillWhite({ strokeWidth: 2.1 }));
    this.rect(x + 8, y + 8, w - 16, h - 16, { strokeWidth: 1.3 });
    if (screenFn) screenFn.call(this, x + 8, y + 8, w - 16, h - 16);
  };

  /* Paper with a folded corner. */
  P.paper = function (x, y, w, h, o) {
    o = o || {};
    var f = o.fold == null ? 12 : o.fold;
    this.path("M" + x + " " + y + " L" + (x + w - f) + " " + y + " L" + (x + w) + " " + (y + f) + " L" + (x + w) + " " + (y + h) + " L" + x + " " + (y + h) + " Z",
      this.fillWhite({ strokeWidth: o.stroke || 1.8 }));
    if (f) this.path("M" + (x + w - f) + " " + y + " L" + (x + w - f) + " " + (y + f) + " L" + (x + w) + " " + (y + f), { strokeWidth: 1.3 });
  };
  /* Text lines on a paper, drawn as light strokes. */
  P.lines = function (x, y, w, n, gap, color) {
    for (var i = 0; i < n; i++) {
      var ww = w * (i % 3 === 2 ? 0.62 : i % 2 ? 0.86 : 1);
      this.pen("M" + x + " " + (y + i * gap) + " L" + (x + ww) + " " + (y + i * gap), 1.3, color || C.hatchDark);
    }
  };
  /* Spreadsheet: grid with a filled header row. */
  P.grid = function (x, y, w, h, rows, cols) {
    var rh = h / rows, cw = w / cols;
    this.rect(x, y, w, rh, { stroke: "none", fill: C.blueFill, fillStyle: "solid", roughness: 0.3 });
    for (var r = 1; r < rows; r++) this.pen("M" + x + " " + (y + r * rh) + " L" + (x + w) + " " + (y + r * rh), 0.9, C.hatchDark);
    for (var c = 1; c < cols; c++) this.pen("M" + (x + c * cw) + " " + y + " L" + (x + c * cw) + " " + (y + h), 0.9, C.hatchDark);
    this.rect(x, y, w, h, { strokeWidth: 1.2, stroke: C.hatchDark });
  };

  P.lock = function (cx, y, s, color) {
    s = s || 1;
    this.pen("M" + (cx - 5.5 * s) + " " + (y + 9 * s) + " L" + (cx - 5.5 * s) + " " + (y + 5 * s) + " C" + (cx - 5.5 * s) + " " + (y - 2.5 * s) + " " +
      (cx + 5.5 * s) + " " + (y - 2.5 * s) + " " + (cx + 5.5 * s) + " " + (y + 5 * s) + " L" + (cx + 5.5 * s) + " " + (y + 9 * s), 1.8);
    this.rect(cx - 9 * s, y + 9 * s, 18 * s, 13 * s, { fill: color || C.amber, fillStyle: "solid", strokeWidth: 1.6, roughness: 0.35 });
    this.dot(cx, y + 14.5 * s, 1.7 * s, "#fff");
    this.pen("M" + cx + " " + (y + 15 * s) + " L" + cx + " " + (y + 18.5 * s), 1.6 * s, "#fff");
  };

  P.magnifier = function (cx, cy, r) {
    this.circle(cx, cy, 2 * r, { fill: "rgba(255,255,255,.55)", fillStyle: "solid", strokeWidth: 2.2 });
    var a = Math.PI / 4, x1 = cx + r * Math.cos(a), y1 = cy + r * Math.sin(a);
    this.path("M" + x1 + " " + y1 + " L" + (x1 + r * 0.9) + " " + (y1 + r * 0.9), { strokeWidth: 4.5, roughness: 0.3 });
  };

  /* Speech bubble with a tail pointing to (tx, ty). */
  P.bubble = function (cx, cy, w, h, tx, ty, lines, size) {
    var ang = Math.atan2(ty - cy, tx - cx);
    var bx = cx + (w / 2 - 6) * Math.cos(ang), by = cy + (h / 2 - 6) * Math.sin(ang);
    var nx = -Math.sin(ang) * 9, ny = Math.cos(ang) * 9;
    this.poly([[bx + nx, by + ny], [tx, ty], [bx - nx, by - ny]], this.fillWhite({ strokeWidth: 1.7 }));
    this.ellipse(cx, cy, w, h, this.fillWhite({ strokeWidth: 1.8 }));
    var sz = size || 18;
    var n = lines.length;
    var self = this;
    lines.forEach(function (ln, i) {
      self.text(cx, cy + sz * 0.36 + (i - (n - 1) / 2) * sz * 1.08, ln, { size: sz, anchor: "middle" });
    });
  };

  window.SDSketch = K;
})();

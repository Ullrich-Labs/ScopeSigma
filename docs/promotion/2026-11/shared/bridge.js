/* ScopeΣ bridge chart.
 * A horizontal waterfall on a zero-based "change from Baseline A" axis, so no axis is
 * truncated: Baseline A sits on the zero line, each change type floats from the running
 * total, and Baseline B's bar is the net change B − A.
 * Values: invented illustration only (300 to 336 hours), independent of workbook
 * data and the application demo. Contributions reconcile exactly to 36 hours.
 */
(function () {
  "use strict";
  var DATA = {
    unit: "h",
    a: { label: "Baseline A", value: 300.0 },
    b: { label: "Baseline B", value: 336.0 },
    rows: [
      { label: "New work packages", delta: 21.0 },
      { label: "Removed work packages", delta: -13.0 },
      { label: "Changed estimate inputs", delta: 12.0 },
      { label: "Several estimate changes together", delta: 10.0 },
      { label: "Changed manual adjustment", delta: 6.0 },
    ],
  };
  var MINUS = "−";
  var NS = "http://www.w3.org/2000/svg";

  // Exact one-decimal arithmetic on integers (tenths), so the check line never shows float noise.
  function tenths(v) { return Math.round(v * 10); }
  function fmt(v, signed) {
    var t = tenths(v), s = (Math.abs(t) / 10).toFixed(1);
    if (!signed) return s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return (t > 0 ? "+" : t < 0 ? MINUS : "±") + s;
  }
  function el(name, attrs, text) {
    var n = document.createElementNS(NS, name);
    for (var k in attrs) n.setAttribute(k, attrs[k]);
    if (text != null) n.textContent = text;
    return n;
  }

  function check() {
    var sum = DATA.rows.reduce(function (s, r) { return s + tenths(r.delta); }, 0);
    var diff = tenths(DATA.b.value) - tenths(DATA.a.value);
    if (sum !== diff) throw new Error("Bridge data does not reconcile: " + sum + " vs " + diff);
    return sum / 10;
  }

  /* o: { id, axisMax, ticks, rowH, barFrac, labelGap, valueW, top, tickLabels, tickFmt,
   *      axisTitle, rowRules, netLabel, colors: { up, down, total, axis, grid, connector } } */
  function render(host, o) {
    var net = check();
    var W = Math.floor(host.clientWidth);
    var rows = [{ kind: "a", label: DATA.a.label, value: fmt(DATA.a.value) }]
      .concat(DATA.rows.map(function (r) { return { kind: "c", label: r.label, delta: r.delta, value: fmt(r.delta, true) }; }))
      .concat([{ kind: "b", label: DATA.b.label, value: fmt(DATA.b.value) }]);
    var top = o.top || 0, rowH = o.rowH, bottom = o.bottom || 0;
    var H = top + rows.length * rowH + bottom;
    var svg = el("svg", { viewBox: "0 0 " + W + " " + H, width: W, height: H, role: "img", class: "bridge-svg",
      "aria-label": "Bridge from Baseline A, 300.0 hours, to Baseline B, 336.0 hours: new work packages plus 21.0, removed work packages minus 13.0, changed estimate inputs plus 12.0, several estimate changes together plus 10.0, changed manual adjustment plus 6.0; net change plus 36.0 hours." });
    host.innerHTML = "";
    host.appendChild(svg);

    // Measure labels and values with the page's own CSS before placing the plot.
    var labelW = 0, valueW = 0;
    rows.forEach(function (r) {
      var cls = r.kind === "c" ? "contrib" : "total";
      var t1 = el("text", { class: "label " + cls, x: 0, y: -100 }, r.label);
      var t2 = el("text", { class: "value " + cls, x: 0, y: -100 }, r.value);
      svg.appendChild(t1); svg.appendChild(t2);
      labelW = Math.max(labelW, t1.getComputedTextLength());
      valueW = Math.max(valueW, t2.getComputedTextLength());
      svg.removeChild(t1); svg.removeChild(t2);
    });
    var x0 = Math.ceil(labelW + (o.labelGap || 16));
    var x1 = W - Math.ceil(Math.max(valueW, o.valueW || 0) + (o.valueGap || 16));
    var max = o.axisMax || 40;
    var sx = function (v) { return x0 + (v / max) * (x1 - x0); };
    var c = o.colors;
    var hatchId = (o.id || "bridge") + "-hatch";
    var defs = el("defs", {});
    var pat = el("pattern", { id: hatchId, width: o.hatchGap || 3.2, height: o.hatchGap || 3.2, patternUnits: "userSpaceOnUse", patternTransform: "rotate(45)" });
    pat.appendChild(el("line", { x1: 0, y1: 0, x2: 0, y2: o.hatchGap || 3.2, stroke: c.down, "stroke-width": o.hatchW || 1.1 }));
    defs.appendChild(pat);
    svg.appendChild(defs);

    var plotTop = top, plotBottom = top + rows.length * rowH;
    (o.ticks || [0, 10, 20, 30, 40]).forEach(function (t) {
      var x = sx(t);
      svg.appendChild(el("line", { x1: x, y1: plotTop, x2: x, y2: plotBottom, class: t === 0 ? "axis" : "grid",
        stroke: t === 0 ? c.axis : c.grid, "stroke-width": t === 0 ? (o.axisW || 1) : (o.gridW || 0.6),
        "stroke-dasharray": t === 0 ? "none" : (o.gridDash || "none") }));
      if (o.tickLabels) svg.appendChild(el("text", { x: x, y: plotTop - (o.tickGap || 6), "text-anchor": "middle", class: "tick" },
        o.tickFmt ? o.tickFmt(t) : (t === 0 ? "0" : "+" + t)));
    });
    if (o.axisTitle) svg.appendChild(el("text", { x: x1, y: plotTop - (o.tickGap || 6) - (o.axisTitleGap || 12), "text-anchor": "end", class: "axis-title" }, o.axisTitle));

    var run = 0, prevEnd = null;
    rows.forEach(function (r, i) {
      var yMid = top + i * rowH + rowH / 2;
      var bh = rowH * (o.barFrac || 0.46);
      var yb = yMid - bh / 2;
      var cls = r.kind === "c" ? "contrib" : "total";
      if (r.kind === "a") {
        svg.appendChild(el("rect", { x: sx(0) - (o.markW || 2) / 2, y: yb, width: o.markW || 2, height: bh, fill: c.total, class: "bar total" }));
        prevEnd = { x: sx(0), y: yb + bh };
      } else if (r.kind === "c") {
        var from = run, to = run + r.delta;
        run = Math.round(to * 10) / 10;
        var xa = sx(Math.min(from, to)), xb = sx(Math.max(from, to));
        if (prevEnd && Math.abs(prevEnd.x - sx(from)) < 0.5 && i > 1)
          svg.appendChild(el("line", { x1: sx(from), y1: prevEnd.y, x2: sx(from), y2: yb, stroke: c.connector, "stroke-width": o.connectorW || 0.8, "stroke-dasharray": o.connectorDash || "2 2", class: "connector" }));
        if (r.delta >= 0) svg.appendChild(el("rect", { x: xa, y: yb, width: xb - xa, height: bh, fill: c.up, class: "bar up" }));
        else svg.appendChild(el("rect", { x: xa + 0.5, y: yb + 0.5, width: xb - xa - 1, height: bh - 1, fill: "url(#" + hatchId + ")", stroke: c.down, "stroke-width": o.downStroke || 1, class: "bar down" }));
        prevEnd = { x: sx(to), y: yb + bh };
      } else {
        svg.appendChild(el("line", { x1: sx(run), y1: prevEnd.y, x2: sx(run), y2: yb, stroke: c.connector, "stroke-width": o.connectorW || 0.8, "stroke-dasharray": o.connectorDash || "2 2", class: "connector" }));
        svg.appendChild(el("rect", { x: sx(0), y: yb, width: sx(run) - sx(0), height: bh, fill: c.total, class: "bar total" }));
        if (o.netLabel) svg.appendChild(el("text", o.netInside
          ? { x: sx(run) - (o.netGap || 8), y: yMid, "dominant-baseline": "central", "text-anchor": "end", class: "net inside" }
          : { x: sx(run) + (o.netGap || 8), y: yMid, "dominant-baseline": "central", class: "net" },
          "B " + MINUS + " A = " + fmt(net, true) + " " + DATA.unit));
      }
      svg.appendChild(el("text", { x: 0, y: yMid, "dominant-baseline": "central", class: "label " + cls }, r.label));
      svg.appendChild(el("text", { x: W, y: yMid, "dominant-baseline": "central", "text-anchor": "end", class: "value " + cls }, r.value));
      if (o.rowRules && i < rows.length - 1) svg.appendChild(el("line", { x1: 0, y1: top + (i + 1) * rowH, x2: W, y2: top + (i + 1) * rowH, class: "row-rule" }));
    });
    return { net: net, x0: x0, x1: x1 };
  }

  window.SDBridge = { DATA: DATA, render: render, fmt: fmt, check: check, MINUS: MINUS };
})();

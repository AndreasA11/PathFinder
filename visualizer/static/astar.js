// Project 1: A* and Heap Services visualizer built on the course bridge.
"use strict";

const bridge = new Bridge();
watchConnection(bridge);

const canvas = document.getElementById("view");
const ctx = canvas.getContext("2d");
const replyEl = document.getElementById("reply");
const planStatusEl = document.getElementById("planStatus");
const heapStatusEl = document.getElementById("heapStatus");
const hoverInfoEl = document.getElementById("hoverInfo");

const state = {
  width: 4,
  height: 3,
  resolution: 0.5,
  ox: -1.0,
  oy: 2.0,
  data: [0, 0, 100, 0, 0, 50, 0, 0, 0, 0, 0, -1],
  start: { x: -0.75, y: 2.25 },
  goal: { x: 0.25, y: 3.25 },
  path: [],
  mode: "toggle",
  dirty: false,
  dragging: false,
  dragValue: 100,
  lastDragCell: null,
  hoverCell: null,
  layout: null,
};

function showReply(value) {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  replyEl.textContent = text.length > 6000 ? text.slice(0, 6000) + "\n... (cut at 6000 characters)" : text;
}

function setPlanStatus(text, isError = false) {
  planStatusEl.textContent = text;
  planStatusEl.className = isError ? "muted bad" : "muted ok";
}

function setHeapStatus(text, isError = false) {
  heapStatusEl.textContent = text;
  heapStatusEl.className = isError ? "muted bad" : "muted ok";
}

function cellCenter(cx, cy) {
  return {
    x: state.ox + (cx + 0.5) * state.resolution,
    y: state.oy + (cy + 0.5) * state.resolution,
  };
}

function worldToCell(wx, wy) {
  const cx = Math.floor((wx - state.ox) / state.resolution);
  const cy = Math.floor((wy - state.oy) / state.resolution);
  return { cx, cy };
}

function syncInputsFromState() {
  document.getElementById("mapWidth").value = String(state.width);
  document.getElementById("mapHeight").value = String(state.height);
  document.getElementById("mapRes").value = String(state.resolution);
  document.getElementById("mapOx").value = String(state.ox);
  document.getElementById("mapOy").value = String(state.oy);
  document.getElementById("startX").value = String(Number(state.start.x.toFixed(4)));
  document.getElementById("startY").value = String(Number(state.start.y.toFixed(4)));
  document.getElementById("goalX").value = String(Number(state.goal.x.toFixed(4)));
  document.getElementById("goalY").value = String(Number(state.goal.y.toFixed(4)));
}

function syncEndpointsFromInputs() {
  const sx = Number(document.getElementById("startX").value);
  const sy = Number(document.getElementById("startY").value);
  const gx = Number(document.getElementById("goalX").value);
  const gy = Number(document.getElementById("goalY").value);
  if (Number.isFinite(sx) && Number.isFinite(sy)) state.start = { x: sx, y: sy };
  if (Number.isFinite(gx) && Number.isFinite(gy)) state.goal = { x: gx, y: gy };
}

function loadDefaultMap() {
  state.width = 4;
  state.height = 3;
  state.resolution = 0.5;
  state.ox = -1.0;
  state.oy = 2.0;
  state.data = [0, 0, 100, 0, 0, 50, 0, 0, 0, 0, 0, -1];
  state.start = cellCenter(0, 0);
  state.goal = cellCenter(2, 2);
  state.path = [];
  state.dirty = true;
  syncInputsFromState();
  setPlanStatus("Loaded default 4x3 map.");
  draw();
}

function loadDemoMap() {
  state.width = 12;
  state.height = 9;
  state.resolution = 0.5;
  state.ox = -3.0;
  state.oy = -2.25;
  state.data = new Array(12 * 9).fill(0);
  for (let y = 1; y < 7; y += 1) {
    state.data[y * 12 + 4] = 100;
  }
  for (let y = 2; y < 9; y += 1) {
    state.data[y * 12 + 8] = 100;
  }
  state.start = cellCenter(0, 0);
  state.goal = cellCenter(11, 8);
  state.path = [];
  state.dirty = true;
  syncInputsFromState();
  setPlanStatus("Loaded demo 12x9 map.");
  draw();
}

function applyGridDimensions() {
  const w = Number.parseInt(document.getElementById("mapWidth").value, 10);
  const h = Number.parseInt(document.getElementById("mapHeight").value, 10);
  const res = Number.parseFloat(document.getElementById("mapRes").value);
  const ox = Number.parseFloat(document.getElementById("mapOx").value);
  const oy = Number.parseFloat(document.getElementById("mapOy").value);
  if (!Number.isInteger(w) || w < 1 || w > 100 || !Number.isInteger(h) || h < 1 || h > 100 ||
      !Number.isFinite(res) || res <= 0 || !Number.isFinite(ox) || !Number.isFinite(oy)) {
    setPlanStatus("Invalid map dimensions or metadata.", true);
    return;
  }
  state.width = w;
  state.height = h;
  state.resolution = res;
  state.ox = ox;
  state.oy = oy;
  state.data = new Array(w * h).fill(0);
  state.start = cellCenter(0, 0);
  state.goal = cellCenter(w - 1, h - 1);
  state.path = [];
  state.dirty = true;
  syncInputsFromState();
  setPlanStatus("Resized grid. Publish /map or click Plan Path.");
  draw();
}

function occupancyGridMsg() {
  return {
    header: header("map"),
    info: {
      resolution: state.resolution,
      width: state.width,
      height: state.height,
      origin: {
        position: { x: state.ox, y: state.oy, z: 0.0 },
        orientation: { x: 0.0, y: 0.0, z: 0.0, w: 1.0 },
      },
    },
    data: state.data.slice(),
  };
}

function poseStampedMsg(pt) {
  return {
    header: header("map"),
    pose: {
      position: { x: pt.x, y: pt.y, z: 0.0 },
      orientation: { x: 0.0, y: 0.0, z: 0.0, w: 1.0 },
    },
  };
}

async function publishCurrentMap() {
  setPlanStatus("Publishing /map...");
  try {
    await bridge.publish("/map", "nav_msgs/OccupancyGrid", occupancyGridMsg(), 1);
    state.dirty = false;
    setPlanStatus(`Published ${state.width}x${state.height} map to /map.`);
    return true;
  } catch (error) {
    setPlanStatus(String(error), true);
    showReply(String(error));
    return false;
  }
}

async function callPlanPath() {
  syncEndpointsFromInputs();
  const autoPub = document.getElementById("autoPublish").checked;
  if (autoPub) {
    const ok = await publishCurrentMap();
    if (!ok) return;
  }
  const tol = Number.parseFloat(document.getElementById("tolerance").value);
  const tolerance = Number.isFinite(tol) ? tol : 0.0;
  setPlanStatus("Calling /plan_path...");
  try {
    const reply = await bridge.call("/plan_path", {
      start: poseStampedMsg(state.start),
      goal: poseStampedMsg(state.goal),
      tolerance,
    });
    showReply(reply);
    if (reply.result && reply.values && reply.values.plan && Array.isArray(reply.values.plan.poses)) {
      state.path = reply.values.plan.poses.map((p) => ({
        x: p.pose.position.x,
        y: p.pose.position.y,
      }));
      const steps = Math.max(0, state.path.length - 1);
      setPlanStatus(`Path found: ${state.path.length} poses (${steps} moves).`);
    } else {
      state.path = [];
      setPlanStatus(`No path found${reply.status ? ": " + reply.status : "."}`, true);
    }
    draw();
  } catch (error) {
    setPlanStatus(String(error), true);
    showReply(String(error));
  }
}

function parseHeapNumbers() {
  const raw = document.getElementById("heapInput").value.trim();
  if (!raw) return [];
  const parts = raw.split(",").map((s) => s.trim()).filter((s) => s.length > 0);
  const nums = [];
  for (const part of parts) {
    const n = Number(part);
    if (!Number.isFinite(n)) throw new Error(`Invalid number: "${part}"`);
    nums.push(n);
  }
  return nums;
}

function isMinHeap(arr) {
  for (let i = 0; i < arr.length; i += 1) {
    const l = 2 * i + 1;
    const r = 2 * i + 2;
    if (l < arr.length && arr[i] > arr[l]) return false;
    if (r < arr.length && arr[i] > arr[r]) return false;
  }
  return true;
}

function isSortedAsc(arr) {
  for (let i = 1; i < arr.length; i += 1) {
    if (arr[i] < arr[i - 1]) return false;
  }
  return true;
}

async function callHeapService(service) {
  try {
    const numbers = parseHeapNumbers();
    const args = service === "/heapify" ? { values: numbers } : { numbers };
    setHeapStatus(`Calling ${service}...`);
    const reply = await bridge.call(service, args);
    showReply(reply);
    if (!reply.result) {
      setHeapStatus(`${service} returned result=false.`, true);
      return;
    }
    if (service === "/heapify") {
      const heap = (reply.values && reply.values.heap) || [];
      const valid = Array.isArray(heap) && heap.length === numbers.length && isMinHeap(heap);
      setHeapStatus(valid ? `/heapify valid min-heap (${heap.length} items).` : `/heapify invariant failed!`, !valid);
    } else {
      const sorted = (reply.values && reply.values.sorted) || [];
      const valid = Array.isArray(sorted) && sorted.length === numbers.length && isSortedAsc(sorted);
      setHeapStatus(valid ? `/heap_sort valid ascending (${sorted.length} items).` : `/heap_sort ordering failed!`, !valid);
    }
  } catch (error) {
    setHeapStatus(String(error), true);
    showReply(String(error));
  }
}

function computeLayout() {
  const padLeft = 48;
  const padRight = 18;
  const padTop = 18;
  const padBottom = 34;
  const availW = Math.max(10, canvas.width - padLeft - padRight);
  const availH = Math.max(10, canvas.height - padTop - padBottom);
  const cellSize = Math.min(availW / state.width, availH / state.height);
  const gridW = cellSize * state.width;
  const gridH = cellSize * state.height;
  const left = padLeft + (availW - gridW) / 2;
  const top = padTop + (availH - gridH) / 2;
  state.layout = { left, top, cellSize, gridW, gridH };
  return state.layout;
}

function worldToCanvas(wx, wy, layout) {
  const cx = (wx - state.ox) / state.resolution;
  const cy = (wy - state.oy) / state.resolution;
  return {
    px: layout.left + cx * layout.cellSize,
    py: layout.top + (state.height - cy) * layout.cellSize,
  };
}

function cellColor(occ) {
  if (occ < 0) return "#94a3b8";
  if (occ >= 50) return "#1e293b";
  if (occ === 0) return "#f8fafc";
  const shade = Math.round(248 - (occ / 49) * 55);
  return `rgb(${shade}, ${shade + 2}, ${Math.min(255, shade + 6)})`;
}

function draw() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const layout = computeLayout();
  const { left, top, cellSize, gridW, gridH } = layout;

  for (let cy = 0; cy < state.height; cy += 1) {
    for (let cx = 0; cx < state.width; cx += 1) {
      const occ = state.data[cy * state.width + cx];
      const px = left + cx * cellSize;
      const py = top + (state.height - 1 - cy) * cellSize;
      ctx.fillStyle = cellColor(occ);
      ctx.fillRect(px, py, cellSize, cellSize);
      ctx.strokeStyle = "#cbd5e1";
      ctx.lineWidth = 1;
      ctx.strokeRect(px, py, cellSize, cellSize);

      if (cellSize >= 28 && occ !== 0) {
        ctx.fillStyle = occ >= 50 ? "#f8fafc" : "#1e293b";
        ctx.font = "11px monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(occ), px + cellSize / 2, py + cellSize / 2);
      }
    }
  }

  if (state.hoverCell && state.hoverCell.cx >= 0 && state.hoverCell.cx < state.width &&
      state.hoverCell.cy >= 0 && state.hoverCell.cy < state.height) {
    const px = left + state.hoverCell.cx * cellSize;
    const py = top + (state.height - 1 - state.hoverCell.cy) * cellSize;
    ctx.strokeStyle = "#eab308";
    ctx.lineWidth = 2;
    ctx.strokeRect(px + 1, py + 1, Math.max(1, cellSize - 2), Math.max(1, cellSize - 2));
  }

  if (state.path.length > 0) {
    ctx.strokeStyle = "#0284c7";
    ctx.lineWidth = Math.max(2, Math.min(6, cellSize * 0.16));
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    state.path.forEach((pt, idx) => {
      const c = worldToCanvas(pt.x, pt.y, layout);
      if (idx === 0) ctx.moveTo(c.px, c.py);
      else ctx.lineTo(c.px, c.py);
    });
    ctx.stroke();

    const dotR = Math.max(3, Math.min(7, cellSize * 0.14));
    state.path.forEach((pt, idx) => {
      const c = worldToCanvas(pt.x, pt.y, layout);
      ctx.fillStyle = "#0284c7";
      ctx.beginPath();
      ctx.arc(c.px, c.py, dotR, 0, Math.PI * 2);
      ctx.fill();
      if (cellSize >= 26) {
        ctx.fillStyle = "#0f172a";
        ctx.font = "10px monospace";
        ctx.textAlign = "left";
        ctx.textBaseline = "bottom";
        ctx.fillText(String(idx), c.px + dotR + 2, c.py - 2);
      }
    });
  }

  const drawMarker = (pt, fill, label) => {
    const c = worldToCanvas(pt.x, pt.y, layout);
    const r = Math.max(6, Math.min(14, cellSize * 0.28));
    ctx.fillStyle = fill;
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(c.px, c.py, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#fff";
    ctx.font = "bold 10px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, c.px, c.py + 0.5);
  };

  drawMarker(state.start, "#16a34a", "S");
  drawMarker(state.goal, "#ea580c", "G");

  ctx.strokeStyle = "#64748b";
  ctx.lineWidth = 1.5;
  ctx.strokeRect(left, top, gridW, gridH);

  ctx.fillStyle = "#475569";
  ctx.font = "11px monospace";
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText(`(${state.ox}, ${state.oy})`, left, top + gridH + 6);
  ctx.textAlign = "right";
  const maxX = Number((state.ox + state.width * state.resolution).toFixed(3));
  const maxY = Number((state.oy + state.height * state.resolution).toFixed(3));
  ctx.fillText(`(${maxX}, ${maxY})`, left + gridW, top + gridH + 6);
  ctx.textAlign = "right";
  ctx.textBaseline = "bottom";
  ctx.fillText(`+y`, left - 6, top + 12);
}

function eventToCell(event) {
  if (!state.layout) return null;
  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / rect.width;
  const scaleY = canvas.height / rect.height;
  const px = (event.clientX - rect.left) * scaleX;
  const py = (event.clientY - rect.top) * scaleY;
  const { left, top, cellSize } = state.layout;
  const cx = Math.floor((px - left) / cellSize);
  const cy = state.height - 1 - Math.floor((py - top) / cellSize);
  if (cx < 0 || cx >= state.width || cy < 0 || cy >= state.height) return null;
  return { cx, cy };
}

function applyCellEdit(cx, cy, isInitialClick) {
  const idx = cy * state.width + cx;
  if (state.mode === "start") {
    state.start = cellCenter(cx, cy);
    state.path = [];
    syncInputsFromState();
    setPlanStatus(`Start set to cell (${cx}, ${cy}) -> (${state.start.x}, ${state.start.y}).`);
    draw();
    return;
  }
  if (state.mode === "goal") {
    state.goal = cellCenter(cx, cy);
    state.path = [];
    syncInputsFromState();
    setPlanStatus(`Goal set to cell (${cx}, ${cy}) -> (${state.goal.x}, ${state.goal.y}).`);
    draw();
    return;
  }

  let nextVal = state.data[idx];
  if (state.mode === "toggle") {
    if (isInitialClick) {
      state.dragValue = state.data[idx] >= 50 || state.data[idx] < 0 ? 0 : 100;
    }
    nextVal = state.dragValue;
  } else if (state.mode === "obstacle") {
    nextVal = 100;
  } else if (state.mode === "unknown") {
    nextVal = -1;
  } else if (state.mode === "free") {
    nextVal = 0;
  }

  if (state.data[idx] !== nextVal) {
    state.data[idx] = nextVal;
    state.path = [];
    state.dirty = true;
    setPlanStatus("Map edited locally. Publish /map or click Plan Path.");
    draw();
  }
}

canvas.addEventListener("pointerdown", (event) => {
  const cell = eventToCell(event);
  if (!cell) return;
  state.dragging = true;
  state.lastDragCell = `${cell.cx},${cell.cy}`;
  canvas.setPointerCapture(event.pointerId);
  applyCellEdit(cell.cx, cell.cy, true);
});

canvas.addEventListener("pointermove", (event) => {
  const cell = eventToCell(event);
  state.hoverCell = cell;
  if (cell) {
    const c = cellCenter(cell.cx, cell.cy);
    const occ = state.data[cell.cy * state.width + cell.cx];
    hoverInfoEl.textContent = `Cell (${cell.cx}, ${cell.cy}) | center (${c.x.toFixed(3)}, ${c.y.toFixed(3)}) | occ=${occ}`;
    if (state.dragging) {
      const key = `${cell.cx},${cell.cy}`;
      if (key !== state.lastDragCell) {
        state.lastDragCell = key;
        applyCellEdit(cell.cx, cell.cy, false);
      }
    }
  } else {
    hoverInfoEl.textContent = "Hover over the grid to inspect cell and world coordinates.";
  }
  draw();
});

canvas.addEventListener("pointerup", () => {
  state.dragging = false;
  state.lastDragCell = null;
});

canvas.addEventListener("pointerleave", () => {
  state.hoverCell = null;
  state.dragging = false;
  state.lastDragCell = null;
  hoverInfoEl.textContent = "Hover over the grid to inspect cell and world coordinates.";
  draw();
});

document.querySelectorAll("#modeButtons button").forEach((btn) => {
  btn.onclick = () => {
    state.mode = btn.dataset.mode;
    document.querySelectorAll("#modeButtons button").forEach((b) => {
      b.classList.toggle("active", b === btn);
    });
  };
});

document.getElementById("example").onclick = async () => {
  replyEl.textContent = "calling...";
  try {
    const reply = await bridge.call("/heap_sort", { numbers: [3, -1, 2.5, 0] });
    showReply(reply);
  } catch (error) {
    showReply(String(error));
  }
};

document.getElementById("presetDefault").onclick = loadDefaultMap;
document.getElementById("presetDemo").onclick = loadDemoMap;
document.getElementById("clearObstacles").onclick = () => {
  state.data.fill(0);
  state.path = [];
  state.dirty = true;
  setPlanStatus("Obstacles cleared.");
  draw();
};
document.getElementById("applyGrid").onclick = applyGridDimensions;
document.getElementById("publishMap").onclick = publishCurrentMap;
document.getElementById("planPath").onclick = callPlanPath;
document.getElementById("callHeapify").onclick = () => callHeapService("/heapify");
document.getElementById("callHeapSort").onclick = () => callHeapService("/heap_sort");

["startX", "startY", "goalX", "goalY"].forEach((id) => {
  document.getElementById(id).addEventListener("change", () => {
    syncEndpointsFromInputs();
    draw();
  });
});

// Subscribe to live /map and /path messages from the runtime or external tests.
bridge.subscribe("/map", "nav_msgs/OccupancyGrid", (msg) => {
  if (!msg || !msg.info || !Array.isArray(msg.data)) return;
  const w = Number(msg.info.width);
  const h = Number(msg.info.height);
  const res = Number(msg.info.resolution);
  const pos = msg.info.origin && msg.info.origin.position;
  if (!Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0 || !Number.isFinite(res) || res <= 0 || !pos) return;
  if (msg.data.length !== w * h) return;

  state.width = w;
  state.height = h;
  state.resolution = res;
  state.ox = Number(pos.x) || 0;
  state.oy = Number(pos.y) || 0;
  state.data = msg.data.map((v) => Number(v));
  state.dirty = false;

  const sc = worldToCell(state.start.x, state.start.y);
  const gc = worldToCell(state.goal.x, state.goal.y);
  if (sc.cx < 0 || sc.cx >= w || sc.cy < 0 || sc.cy >= h) state.start = cellCenter(0, 0);
  if (gc.cx < 0 || gc.cx >= w || gc.cy < 0 || gc.cy >= h) state.goal = cellCenter(w - 1, h - 1);
  syncInputsFromState();
  setPlanStatus(`Received /map (${w}x${h}, res=${res}).`);
  draw();
});

bridge.subscribe("/path", "nav_msgs/Path", (msg) => {
  if (!msg || !Array.isArray(msg.poses)) return;
  state.path = msg.poses
    .filter((p) => p && p.pose && p.pose.position)
    .map((p) => ({ x: Number(p.pose.position.x), y: Number(p.pose.position.y) }));
  setPlanStatus(`Received /path (${state.path.length} poses).`);
  draw();
});

syncInputsFromState();
draw();

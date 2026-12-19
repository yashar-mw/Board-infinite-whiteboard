(() => {
  'use strict';

  /* ============================================================
     Shared helpers and elements
     ============================================================ */

  const clampValue = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max));
  const distance = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by);
  const isEditableTarget = (target) => {
    if (!(target instanceof Element)) return false;
    return Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));
  };

  const app = document.getElementById('app');
  const canvas = document.getElementById('board-canvas');
  const ctx = canvas.getContext('2d');
  const textLayer = document.getElementById('text-layer');
  const emptyState = document.getElementById('empty-state');
  const toolbar = document.getElementById('toolbar');
  const toolButtons = document.querySelectorAll('.tool-btn[data-tool]');
  const sizeControl = document.getElementById('size-control');
  const sizeRange = document.getElementById('size-range');
  const sizeLabel = document.getElementById('size-label');
  const sizeOutput = document.getElementById('size-output');
  const clearBoardButton = document.getElementById('clear-board');
  const toggleCalculatorButton = document.getElementById('toggle-calculator');
  const toolHint = document.getElementById('tool-hint');
  const boardCursor = document.getElementById('board-cursor');
  const zoomOutButton = document.getElementById('zoom-out');
  const zoomInButton = document.getElementById('zoom-in');
  const zoomLevelButton = document.getElementById('zoom-level');
  const shapeToggle = document.getElementById('shape-toggle');
  const shapeButton = shapeToggle.querySelector('[data-tool="shape"]');
  const shapePicker = document.getElementById('shape-picker');
  const shapeTypeButtons = document.querySelectorAll('.shape-btn[data-shape]');

  const calculator = document.getElementById('calculator');
  const userControl = document.getElementById('user-control');
  const logoutButton = document.getElementById('logout-button');
  const saveStatus = document.getElementById('save-status');

  /* ============================================================
     Authentication and board persistence
     ============================================================ */

  const API_BASE = '';
  const SAVE_DELAY_MS = 500;

  let currentUser = null;        // { id, username, name }
  let boardLoaded = false;       // first load hydrates state; later changes save
  let saveTimeout = null;
  let saving = false;
  let savePending = false;       // a change arrived while a save was in flight
  let savePromise = null;
  let saveStatusTimeout = null;
  const calcHandle = document.getElementById('calc-drag-handle');
  const calcResizeHandle = document.getElementById('calc-resize');
  const hideCalculatorButton = document.getElementById('hide-calculator');
  const displayValue = document.getElementById('display-value');
  const displayExpression = document.getElementById('display-expression');
  const keypad = document.querySelector('.keypad');
  const operatorButtons = document.querySelectorAll('[data-action="operator"]');

  /* ============================================================
     Whiteboard state
     ============================================================ */

  const INK_COLOR = '#1f2937';
  const SELECT_TOLERANCE = 8;
  const GRID_SIZE = 26;
  const MIN_ZOOM = 0.25;
  const MAX_ZOOM = 4;
  const ZOOM_BUTTON_STEP = 1.25;
  const MIN_CALC_SCALE = 0.6;
  const MAX_CALC_SCALE = 1.8;
  const MAX_UNDO_STEPS = 20;
  const SHAPE_TYPES = ['arrow', 'rect', 'circle', 'line'];
  const TOOL_HINTS = {
    select: 'Drag drawings or text to move them. Double-click text to edit. Hold Space or use Pan to explore.',
    pan: 'Drag to move around the board. Scroll to pan, Ctrl + scroll to zoom, and press ~ to reset the view.',
    pen: 'Drag on the board to draw. Hold Space and drag to pan; Ctrl + scroll to zoom.',
    eraser: 'Drag over ink to erase just where you touch. Hold Space to pan; Ctrl + scroll to zoom.',
    shape: 'Drag on the board to draw a shape. Choose arrow, rectangle, circle, or line above.',
    text: 'Click the board and type. Press Esc to finish and return to Move.'
  };

  let viewportWidth = window.innerWidth;
  let viewportHeight = window.innerHeight;
  let strokes = [];
  let shapes = [];
  let texts = [];
  let nextId = 1;
  let activeTool = 'pen';
  let selected = null;            // { type: 'stroke' | 'text', id }
  let editing = null;             // { el, isNew, id, x, y }
  let gesture = null;             // Active pointer drag on the board
  let panning = null;             // Active board pan gesture
  let spaceHeld = false;
  let zoom = 1;
  let panX = 0;
  let panY = 0;
  let penSize = 4;
  let eraserSize = 28;
  let shapeType = 'arrow';
  let shapeSize = 5;
  let clearArmed = false;

  // Board data loaded from the server. Hydrated on first load, then synced on
  // every change.
  let serverBoard = null;
  let clearTimer = null;
  let undoStack = [];
  const cursorState = { x: 0, y: 0, visible: false };
  const textElements = new Map();

  function screenToWorld(clientX, clientY) {
    return { x: (clientX - panX) / zoom, y: (clientY - panY) / zoom };
  }

  function worldToScreen(x, y) {
    return { x: x * zoom + panX, y: y * zoom + panY };
  }

  function pointFromEvent(event) {
    return screenToWorld(event.clientX, event.clientY);
  }

  /* ============================================================
     View transform (infinite board: pan + zoom)
     ============================================================ */

  function updateZoomUi() {
    const percent = Math.round(zoom * 100);
    zoomLevelButton.textContent = `${percent}%`;
    zoomLevelButton.setAttribute(
      'aria-label',
      zoom === 1 && panX === 0 && panY === 0
        ? 'View is at default 100%'
        : `Reset view to 100% (currently ${percent}%)`
    );
    zoomOutButton.disabled = zoom <= MIN_ZOOM + 1e-6;
    zoomInButton.disabled = zoom >= MAX_ZOOM - 1e-6;
  }

  function updateBoardGrid() {
    const spacing = GRID_SIZE * zoom;
    const dot = clampValue(1.1 * Math.sqrt(zoom), 0.75, 1.7);
    app.style.backgroundImage =
      `radial-gradient(circle, #d7dfeb ${dot}px, transparent ${dot + 0.15}px)`;
    app.style.backgroundSize = `${spacing}px ${spacing}px`;
    app.style.backgroundPosition = `${panX}px ${panY}px`;
  }

  function applyView() {
    updateBoardGrid();
    textLayer.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
    updateZoomUi();
    redrawBoard();
  }

  function zoomBy(factor, anchorClientX = viewportWidth / 2, anchorClientY = viewportHeight / 2) {
    const nextZoom = clampValue(zoom * factor, MIN_ZOOM, MAX_ZOOM);
    if (Math.abs(nextZoom - zoom) < 1e-9) return;

    const anchor = screenToWorld(anchorClientX, anchorClientY);
    zoom = nextZoom;
    panX = anchorClientX - anchor.x * zoom;
    panY = anchorClientY - anchor.y * zoom;
    applyView();
    scheduleSave();
  }

  function resetView() {
    zoom = 1;
    panX = 0;
    panY = 0;
    applyView();
    scheduleSave();
  }

  /* ============================================================
     Canvas rendering
     ============================================================ */

  function resizeCanvas() {
    viewportWidth = window.innerWidth;
    viewportHeight = window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(viewportWidth * dpr));
    canvas.height = Math.max(1, Math.round(viewportHeight * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
  }

  function drawStroke(stroke, color, lineWidth) {
    const points = stroke.points;
    if (!points.length) return;

    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (points.length === 1) {
      ctx.beginPath();
      ctx.arc(points[0].x, points[0].y, lineWidth / 2, 0, Math.PI * 2);
      ctx.fill();
      return;
    }

    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);

    if (points.length === 2) {
      ctx.lineTo(points[1].x, points[1].y);
    } else {
      for (let i = 1; i < points.length - 1; i += 1) {
        const midX = (points[i].x + points[i + 1].x) / 2;
        const midY = (points[i].y + points[i + 1].y) / 2;
        ctx.quadraticCurveTo(points[i].x, points[i].y, midX, midY);
      }
      const last = points[points.length - 1];
      ctx.lineTo(last.x, last.y);
    }

    ctx.stroke();
  }

  function redrawBoard() {
    ctx.clearRect(0, 0, viewportWidth, viewportHeight);
    ctx.save();
    ctx.translate(panX, panY);
    ctx.scale(zoom, zoom);

    strokes.forEach((stroke) => {
      if (selected && selected.type === 'stroke' && selected.id === stroke.id) {
        drawStroke(stroke, 'rgba(59, 130, 246, 0.24)', stroke.size + 12 / zoom);
      }
      drawStroke(stroke, INK_COLOR, stroke.size);
    });

    shapes.forEach((shape) => {
      if (selected && selected.type === 'shape' && selected.id === shape.id) {
        drawShape(shape, 'rgba(59, 130, 246, 0.24)', shape.size + 12 / zoom);
      }
      drawShape(shape, INK_COLOR, shape.size);
    });

    ctx.restore();
  }

  function addStrokePoint(stroke, x, y) {
    const points = stroke.points;
    const last = points[points.length - 1];
    if (!last || distance(x, y, last.x, last.y) >= 1.4 / zoom) {
      points.push({ x, y });
    }
  }

  function shapeBounds(shape) {
    return {
      left: Math.min(shape.x1, shape.x2),
      top: Math.min(shape.y1, shape.y2),
      right: Math.max(shape.x1, shape.x2),
      bottom: Math.max(shape.y1, shape.y2)
    };
  }

  function shapeArrowHead(shape) {
    const dx = shape.x2 - shape.x1;
    const dy = shape.y2 - shape.y1;
    const length = Math.hypot(dx, dy);
    if (length < 0.001) return { length, left: null, right: null };

    const head = Math.min(length * 0.4, Math.max(shape.size * 4.5, 1));
    const angle = Math.atan2(dy, dx);
    const spread = 0.45;

    return {
      length,
      left: {
        x: shape.x2 - head * Math.cos(angle - spread),
        y: shape.y2 - head * Math.sin(angle - spread)
      },
      right: {
        x: shape.x2 - head * Math.cos(angle + spread),
        y: shape.y2 - head * Math.sin(angle + spread)
      }
    };
  }

  function drawShape(shape, color, lineWidth) {
    const bounds = shapeBounds(shape);
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    ctx.beginPath();
    if (shape.type === 'rect') {
      ctx.rect(
        bounds.left,
        bounds.top,
        Math.max(bounds.right - bounds.left, 0.01),
        Math.max(bounds.bottom - bounds.top, 0.01)
      );
    } else if (shape.type === 'circle') {
      const cx = (bounds.left + bounds.right) / 2;
      const cy = (bounds.top + bounds.bottom) / 2;
      ctx.ellipse(
        cx,
        cy,
        Math.max((bounds.right - bounds.left) / 2, 0.01),
        Math.max((bounds.bottom - bounds.top) / 2, 0.01),
        0,
        0,
        Math.PI * 2
      );
    } else if (shape.type === 'line') {
      ctx.moveTo(shape.x1, shape.y1);
      ctx.lineTo(shape.x2, shape.y2);
    } else {
      ctx.moveTo(shape.x1, shape.y1);
      ctx.lineTo(shape.x2, shape.y2);
      const head = shapeArrowHead(shape);
      if (head.left && head.right) {
        ctx.moveTo(shape.x2, shape.y2);
        ctx.lineTo(head.left.x, head.left.y);
        ctx.moveTo(shape.x2, shape.y2);
        ctx.lineTo(head.right.x, head.right.y);
      }
    }
    ctx.stroke();
  }

  /* ============================================================
     Undo history (drawing and erasing, up to 20 moves)
     ============================================================ */

  function snapshotBoardState() {
    return {
      strokes: strokes.map((stroke) => ({
        id: stroke.id,
        size: stroke.size,
        points: stroke.points.map((point) => ({ x: point.x, y: point.y }))
      })),
      shapes: shapes.map((shape) => ({ ...shape })),
      texts: texts.map((text) => ({ ...text })),
      nextId
    };
  }

  function pushUndoSnapshot(snapshot = snapshotBoardState()) {
    if (undoStack.length >= MAX_UNDO_STEPS) undoStack.shift();
    undoStack.push(snapshot);
  }

  function undoLastMove() {
    if (gesture || panning || editing || !undoStack.length) return false;

    const snapshot = undoStack.pop();
    strokes = snapshot.strokes;
    shapes = snapshot.shapes;
    texts = snapshot.texts;
    nextId = snapshot.nextId;
    selected = null;
    renderTexts();
    redrawBoard();
    updateEmptyState();
    scheduleSave();
    return true;
  }

  /* ============================================================
     Stroke geometry (selection + erasing)
     ============================================================ */

  function distanceToSegment(px, py, a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lengthSq = dx * dx + dy * dy;
    if (lengthSq === 0) return distance(px, py, a.x, a.y);

    let t = ((px - a.x) * dx + (py - a.y) * dy) / lengthSq;
    t = Math.max(0, Math.min(1, t));
    return distance(px, py, a.x + t * dx, a.y + t * dy);
  }

  function pointOnSegment(a, b, t) {
    if (t <= 0) return { x: a.x, y: a.y };
    if (t >= 1) return { x: b.x, y: b.y };
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  }

  function samePoint(a, b) {
    return Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;
  }

  // Returns the parts of segment a-b, as [startT, endT] ranges, that lie
  // outside the eraser circle.
  function segmentOutsideCircle(a, b, cx, cy, radius) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const fx = a.x - cx;
    const fy = a.y - cy;
    const lengthSq = dx * dx + dy * dy;

    if (lengthSq === 0) {
      return fx * fx + fy * fy >= radius * radius ? [[0, 1]] : [];
    }

    const bCoeff = 2 * (fx * dx + fy * dy);
    const cCoeff = fx * fx + fy * fy - radius * radius;
    const discriminant = bCoeff * bCoeff - 4 * lengthSq * cCoeff;

    if (discriminant <= 0) return [[0, 1]];

    const root = Math.sqrt(discriminant);
    const t1 = (-bCoeff - root) / (2 * lengthSq);
    const t2 = (-bCoeff + root) / (2 * lengthSq);
    const insideStart = Math.max(0, t1);
    const insideEnd = Math.min(1, t2);

    if (insideStart >= insideEnd) return [[0, 1]];

    const intervals = [];
    if (insideStart > 1e-6) intervals.push([0, insideStart]);
    if (insideEnd < 1 - 1e-6) intervals.push([insideEnd, 1]);
    return intervals;
  }

  // Clips a stroke against the eraser circle, splitting it into separate runs
  // for the parts that remain outside the circle.
  function splitStrokeOutsideCircle(stroke, cx, cy, radius) {
    const points = stroke.points;

    if (!points.length) return { runs: [], changed: false };

    if (points.length === 1) {
      const keep = distance(points[0].x, points[0].y, cx, cy) >= radius;
      return { runs: keep ? [[points[0]]] : [], changed: !keep };
    }

    const runs = [];
    let current = null;
    let changed = false;

    for (let i = 0; i < points.length - 1; i += 1) {
      const a = points[i];
      const b = points[i + 1];
      const intervals = segmentOutsideCircle(a, b, cx, cy, radius);
      const fullSegment =
        intervals.length === 1 && intervals[0][0] === 0 && intervals[0][1] === 1;

      if (!fullSegment) changed = true;

      intervals.forEach(([startT, endT]) => {
        const start = pointOnSegment(a, b, startT);
        const end = pointOnSegment(a, b, endT);

        if (current && samePoint(current[current.length - 1], start)) {
          current.push(end);
        } else {
          if (current) runs.push(current);
          current = [start, end];
        }
      });

      if (intervals.length === 0 && current) {
        runs.push(current);
        current = null;
      }
    }

    if (current) runs.push(current);
    return { runs, changed };
  }

  function distanceToStroke(point, stroke) {
    const points = stroke.points;
    if (points.length === 1) {
      return distance(point.x, point.y, points[0].x, points[0].y);
    }

    let nearest = Infinity;
    for (let i = 0; i < points.length - 1; i += 1) {
      const d = distanceToSegment(point.x, point.y, points[i], points[i + 1]);
      if (d < nearest) nearest = d;
    }
    return nearest;
  }

  function hitStroke(point, extra = 0) {
    for (let i = strokes.length - 1; i >= 0; i -= 1) {
      const stroke = strokes[i];
      if (distanceToStroke(point, stroke) <= stroke.size / 2 + extra) {
        return stroke;
      }
    }
    return null;
  }

  function shapeOutlineSegments(shape) {
    const bounds = shapeBounds(shape);

    if (shape.type === 'rect') {
      return [
        [{ x: bounds.left, y: bounds.top }, { x: bounds.right, y: bounds.top }],
        [{ x: bounds.right, y: bounds.top }, { x: bounds.right, y: bounds.bottom }],
        [{ x: bounds.right, y: bounds.bottom }, { x: bounds.left, y: bounds.bottom }],
        [{ x: bounds.left, y: bounds.bottom }, { x: bounds.left, y: bounds.top }]
      ];
    }

    if (shape.type === 'circle') {
      const cx = (bounds.left + bounds.right) / 2;
      const cy = (bounds.top + bounds.bottom) / 2;
      const rx = Math.max((bounds.right - bounds.left) / 2, 0.001);
      const ry = Math.max((bounds.bottom - bounds.top) / 2, 0.001);
      const steps = 64;
      const segments = [];
      let previous = { x: cx + rx, y: cy };
      for (let i = 1; i <= steps; i += 1) {
        const angle = (i / steps) * Math.PI * 2;
        const point = { x: cx + Math.cos(angle) * rx, y: cy + Math.sin(angle) * ry };
        segments.push([previous, point]);
        previous = point;
      }
      return segments;
    }

    if (shape.type === 'line') {
      return [[{ x: shape.x1, y: shape.y1 }, { x: shape.x2, y: shape.y2 }]];
    }

    const head = shapeArrowHead(shape);
    const segments = [[{ x: shape.x1, y: shape.y1 }, { x: shape.x2, y: shape.y2 }]];
    if (head.left && head.right) {
      segments.push([{ x: shape.x2, y: shape.y2 }, head.left]);
      segments.push([{ x: shape.x2, y: shape.y2 }, head.right]);
    }
    return segments;
  }

  function shapeDistance(point, shape) {
    let nearest = Infinity;
    shapeOutlineSegments(shape).forEach(([a, b]) => {
      nearest = Math.min(nearest, distanceToSegment(point.x, point.y, a, b));
    });
    return nearest;
  }

  function pointInShape(point, shape) {
    const bounds = shapeBounds(shape);
    if (
      point.x < bounds.left ||
      point.x > bounds.right ||
      point.y < bounds.top ||
      point.y > bounds.bottom
    ) {
      return false;
    }
    if (shape.type === 'rect') return true;
    if (shape.type === 'circle') {
      const cx = (bounds.left + bounds.right) / 2;
      const cy = (bounds.top + bounds.bottom) / 2;
      const rx = Math.max((bounds.right - bounds.left) / 2, 0.001);
      const ry = Math.max((bounds.bottom - bounds.top) / 2, 0.001);
      const nx = (point.x - cx) / rx;
      const ny = (point.y - cy) / ry;
      return nx * nx + ny * ny <= 1;
    }
    return false;
  }

  function hitShape(point, extra = 0) {
    for (let i = shapes.length - 1; i >= 0; i -= 1) {
      const shape = shapes[i];
      const padding = shape.size / 2 + extra;
      if ((shape.type === 'rect' || shape.type === 'circle') && pointInShape(point, shape)) {
        return shape;
      }
      if (shapeDistance(point, shape) <= padding) {
        return shape;
      }
    }
    return null;
  }

  function shapeTouchesCircle(shape, cx, cy, radius) {
    const point = { x: cx, y: cy };
    const padding = radius + shape.size / 2;
    // Erasing a filled shape should also trigger when the eraser center
    // sits inside the shape (not just within reach of its outline).
    if (pointInShape(point, shape)) return true;
    return shapeDistance(point, shape) <= padding;
  }

  function strokeBounds(stroke) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    stroke.points.forEach((point) => {
      if (point.x < minX) minX = point.x;
      if (point.y < minY) minY = point.y;
      if (point.x > maxX) maxX = point.x;
      if (point.y > maxY) maxY = point.y;
    });

    const pad = stroke.size / 2;
    return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
  }

  function circleHitsRect(cx, cy, radius, rect) {
    const nearestX = clampValue(cx, rect.left, rect.right);
    const nearestY = clampValue(cy, rect.top, rect.bottom);
    return distance(cx, cy, nearestX, nearestY) <= radius;
  }

  function circleHitsBounds(cx, cy, radius, bounds) {
    const nearestX = clampValue(cx, bounds.minX, bounds.maxX);
    const nearestY = clampValue(cy, bounds.minY, bounds.maxY);
    return distance(cx, cy, nearestX, nearestY) <= radius;
  }

  function setSelected(next) {
    selected = next;
    textElements.forEach((element, id) => {
      element.classList.toggle(
        'is-selected',
        Boolean(next && next.type === 'text' && next.id === id)
      );
    });
    redrawBoard();
  }

  /* ============================================================
     Board text objects
     ============================================================ */

  function updateEmptyState() {
    const isEmpty = strokes.length === 0 && shapes.length === 0 && texts.length === 0 && !editing;
    emptyState.classList.toggle('is-hidden', !isEmpty);
  }

  function renderTexts() {
    textLayer.querySelectorAll('.board-text').forEach((element) => element.remove());
    textElements.clear();

    texts.forEach((text) => {
      if (editing && !editing.isNew && editing.id === text.id) return;

      const element = document.createElement('div');
      element.className = 'board-text';
      element.dataset.id = String(text.id);
      element.textContent = text.text;
      element.style.left = `${text.x}px`;
      element.style.top = `${text.y}px`;

      if (activeTool === 'select' && !editing) {
        element.classList.add('is-interactive');
      }
      if (selected && selected.type === 'text' && selected.id === text.id) {
        element.classList.add('is-selected');
      }

      textLayer.appendChild(element);
      textElements.set(text.id, element);
    });
  }

  function placeCaretAtEnd(element) {
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function onEditorKeyDown(event) {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      finishEditing();
      setTool('select');
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      finishEditing();
    }
  }

  function onEditorBlur() {
    finishEditing();
  }

  function onEditorPaste(event) {
    event.preventDefault();
    const clipboard = event.clipboardData || window.clipboardData;
    const plain = clipboard ? clipboard.getData('text/plain') : '';
    if (plain) {
      document.execCommand('insertText', false, plain);
    }
  }

  function beginEditing(existing, x, y) {
    const element = document.createElement('div');
    element.className = 'text-editor';
    element.contentEditable = 'true';
    element.spellcheck = false;
    element.setAttribute('role', 'textbox');
    element.setAttribute('aria-label', 'Whiteboard text');
    element.setAttribute('aria-multiline', 'true');
    element.dataset.placeholder = 'Type here…';
    element.style.left = `${x}px`;
    element.style.top = `${y}px`;
    if (existing) element.textContent = existing.text;

    editing = {
      el: element,
      isNew: !existing,
      id: existing ? existing.id : null,
      x,
      y
    };

    if (existing) {
      setSelected({ type: 'text', id: existing.id });
    } else {
      setSelected(null);
    }

    textLayer.appendChild(element);
    renderTexts();
    updateEmptyState();

    element.addEventListener('keydown', onEditorKeyDown);
    element.addEventListener('blur', onEditorBlur);
    element.addEventListener('paste', onEditorPaste);
    element.focus({ preventScroll: true });
    placeCaretAtEnd(element);
  }

  function startNewText(worldX, worldY) {
    if (editing) finishEditing();
    const offset = 8 / zoom;
    beginEditing(null, worldX - offset, worldY - offset);
  }

  function startEditingText(existing) {
    if (editing) finishEditing();
    beginEditing(existing, existing.x, existing.y);
  }

  function finishEditing() {
    if (!editing) return;

    const session = editing;
    editing = null;

    const element = session.el;
    element.removeEventListener('keydown', onEditorKeyDown);
    element.removeEventListener('blur', onEditorBlur);
    element.removeEventListener('paste', onEditorPaste);

    const raw = (element.innerText || element.textContent || '')
      .replace(/\u00a0/g, ' ')
      .replace(/\r/g, '');
    const value = raw.trim();
    element.remove();

    let resultId = null;

    if (session.isNew) {
      if (value) {
        const text = { id: nextId, x: session.x, y: session.y, text: value };
        nextId += 1;
        texts.push(text);
        resultId = text.id;
      }
    } else {
      const existing = texts.find((text) => text.id === session.id);
      if (existing) {
        if (value) {
          existing.text = value;
          resultId = existing.id;
        } else {
          texts = texts.filter((text) => text.id !== session.id);
          if (selected && selected.type === 'text' && selected.id === session.id) {
            selected = null;
          }
        }
      }
    }

    if (resultId !== null && activeTool === 'select') {
      selected = { type: 'text', id: resultId };
    }

    renderTexts();
    updateEmptyState();
    redrawBoard();
    scheduleSave();
  }

  /* ============================================================
     Erasing
     ============================================================ */

  function eraseAt(x, y) {
    const radius = eraserSize / 2 / zoom;
    let strokesChanged = false;
    const nextStrokes = [];

    strokes.forEach((stroke) => {
      const eraseRadius = radius + stroke.size / 2;
      const bounds = strokeBounds(stroke);

      if (!circleHitsBounds(x, y, radius, bounds)) {
        nextStrokes.push(stroke);
        return;
      }

      const { runs, changed } = splitStrokeOutsideCircle(stroke, x, y, eraseRadius);
      if (!changed) {
        nextStrokes.push(stroke);
        return;
      }

      strokesChanged = true;
      if (selected && selected.type === 'stroke' && selected.id === stroke.id) {
        selected = null;
      }

      runs.forEach((points) => {
        nextStrokes.push({ id: nextId, points, size: stroke.size });
        nextId += 1;
      });
    });

    if (strokesChanged) strokes = nextStrokes;
    const changed = strokesChanged;

    let shapesChanged = false;
    const remainingShapes = shapes.filter((shape) => {
      if (!shapeTouchesCircle(shape, x, y, radius)) return true;
      shapesChanged = true;
      if (selected && selected.type === 'shape' && selected.id === shape.id) {
        selected = null;
      }
      return false;
    });
    if (shapesChanged) shapes = remainingShapes;

    let textChanged = false;
    const remainingTexts = texts.filter((text) => {
      const element = textElements.get(text.id);
      if (!element) return true;
      const bounds = {
        left: text.x,
        top: text.y,
        right: text.x + element.offsetWidth,
        bottom: text.y + element.offsetHeight
      };
      const hit = circleHitsRect(x, y, radius, bounds);
      if (hit) {
        textChanged = true;
        if (selected && selected.type === 'text' && selected.id === text.id) {
          selected = null;
        }
      }
      return !hit;
    });

    if (textChanged) {
      texts = remainingTexts;
      renderTexts();
    }

    if (changed || shapesChanged || textChanged) {
      redrawBoard();
      updateEmptyState();
    }

    return changed || shapesChanged || textChanged;
  }

  function eraseAlong(from, to) {
    const step = Math.max(1, (eraserSize / zoom) / 3);
    const length = distance(from.x, from.y, to.x, to.y);
    const steps = Math.max(1, Math.ceil(length / step));
    let changed = false;
    for (let i = 1; i <= steps; i += 1) {
      if (eraseAt(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps)) {
        changed = true;
      }
    }
    return changed;
  }

  /* ============================================================
     Brush / eraser size cursor
     ============================================================ */

  function isCircularTool() {
    return activeTool === 'pen' || activeTool === 'eraser';
  }

  function positionBoardCursor(x, y) {
    const size = activeTool === 'eraser' ? eraserSize : penSize;
    boardCursor.style.width = `${size}px`;
    boardCursor.style.height = `${size}px`;
    boardCursor.style.transform = `translate3d(${x - size / 2}px, ${y - size / 2}px, 0)`;
  }

  function hideBoardCursor() {
    cursorState.visible = false;
    boardCursor.classList.remove('is-visible');
  }

  function refreshBoardCursor() {
    if (!isCircularTool()) {
      hideBoardCursor();
      return;
    }
    if (!cursorState.visible) return;

    boardCursor.classList.toggle('is-pen', activeTool === 'pen');
    boardCursor.classList.toggle('is-eraser', activeTool === 'eraser');
    positionBoardCursor(cursorState.x, cursorState.y);
  }

  function updateBoardCursor(event) {
    if (!isCircularTool() || event.pointerType === 'touch' || spaceHeld || panning) {
      hideBoardCursor();
      return;
    }

    const activeBoardGesture =
      gesture &&
      gesture.pointerId === event.pointerId &&
      (gesture.type === 'draw' || gesture.type === 'erase');
    const underPointer =
      typeof document.elementFromPoint === 'function'
        ? document.elementFromPoint(event.clientX, event.clientY)
        : null;

    if (underPointer !== canvas && !activeBoardGesture) {
      hideBoardCursor();
      return;
    }

    cursorState.x = event.clientX;
    cursorState.y = event.clientY;
    cursorState.visible = true;
    boardCursor.classList.toggle('is-pen', activeTool === 'pen');
    boardCursor.classList.toggle('is-eraser', activeTool === 'eraser');
    positionBoardCursor(event.clientX, event.clientY);
    boardCursor.classList.add('is-visible');
  }

  /* ============================================================
     Pointer gestures on the board
     ============================================================ */

  function capturePointer(element, pointerId) {
    try {
      element.setPointerCapture(pointerId);
    } catch (error) {
      // Pointer capture is a convenience; window listeners still handle the drag.
    }
  }

  function startPan(event) {
    panning = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originPanX: panX,
      originPanY: panY
    };
    document.body.classList.add('is-panning');
    hideBoardCursor();
    capturePointer(canvas, event.pointerId);
  }

  function onBoardPointerDown(event) {
    const isMouse = event.pointerType === 'mouse';
    if (isMouse && event.button !== 0 && event.button !== 1) return;

    updateBoardCursor(event);
    if (clearArmed) disarmClear();

    const wantsPan =
      event.button === 1 ||
      (event.button === 0 && (activeTool === 'pan' || spaceHeld));

    if (wantsPan) {
      event.preventDefault();
      if (editing) finishEditing();
      startPan(event);
      return;
    }
    if (isMouse && event.button !== 0) return;
    if (editing) finishEditing();

    const point = pointFromEvent(event);

    if (activeTool === 'pen') {
      pushUndoSnapshot();
      const stroke = {
        id: nextId,
        points: [{ x: point.x, y: point.y }],
        size: penSize / zoom
      };
      nextId += 1;
      strokes.push(stroke);
      gesture = { type: 'draw', pointerId: event.pointerId, stroke };
      capturePointer(canvas, event.pointerId);
      updateEmptyState();
      redrawBoard();
    } else if (activeTool === 'eraser') {
      gesture = {
        type: 'erase',
        pointerId: event.pointerId,
        last: { ...point },
        snapshot: snapshotBoardState(),
        changed: false
      };
      capturePointer(canvas, event.pointerId);
      if (eraseAt(point.x, point.y)) gesture.changed = true;
    } else if (activeTool === 'shape') {
      const snapshot = snapshotBoardState();
      const shape = {
        id: nextId,
        type: shapeType,
        x1: point.x,
        y1: point.y,
        x2: point.x,
        y2: point.y,
        size: shapeSize / zoom
      };
      nextId += 1;
      shapes.push(shape);
      gesture = { type: 'draw-shape', pointerId: event.pointerId, shape, snapshot };
      capturePointer(canvas, event.pointerId);
      updateEmptyState();
      redrawBoard();
    } else if (activeTool === 'text') {
      // Keep the browser's default mousedown focus change from blurring
      // the editor that is about to be opened.
      event.preventDefault();
      startNewText(point.x, point.y);
    } else if (activeTool === 'select') {
      const shapeHit = hitShape(point, SELECT_TOLERANCE / zoom);
      if (shapeHit) {
        setSelected({ type: 'shape', id: shapeHit.id });
        gesture = {
          type: 'move-shape',
          pointerId: event.pointerId,
          shape: shapeHit,
          origin: { x1: shapeHit.x1, y1: shapeHit.y1, x2: shapeHit.x2, y2: shapeHit.y2 },
          startX: point.x,
          startY: point.y
        };
        capturePointer(canvas, event.pointerId);
        return;
      }

      const hit = hitStroke(point, SELECT_TOLERANCE / zoom);
      if (!hit) {
        setSelected(null);
        return;
      }

      setSelected({ type: 'stroke', id: hit.id });
      gesture = {
        type: 'move-stroke',
        pointerId: event.pointerId,
        stroke: hit,
        origin: hit.points.map((p) => ({ x: p.x, y: p.y })),
        startX: point.x,
        startY: point.y
      };
      capturePointer(canvas, event.pointerId);
    }
  }

  function onTextLayerPointerDown(event) {
    if (activeTool !== 'select' || editing) return;

    const element = event.target.closest('.board-text');
    if (!element) return;

    const isMouse = event.pointerType === 'mouse';
    const wantsPan = event.button === 1 || (event.button === 0 && spaceHeld);
    if (wantsPan) {
      event.preventDefault();
      if (clearArmed) disarmClear();
      startPan(event);
      return;
    }
    if (isMouse && event.button !== 0) return;

    const id = Number(element.dataset.id);
    const text = texts.find((item) => item.id === id);
    if (!text) return;

    setSelected({ type: 'text', id });
    const point = pointFromEvent(event);
    gesture = {
      type: 'move-text',
      pointerId: event.pointerId,
      id,
      el: element,
      offsetX: point.x - text.x,
      offsetY: point.y - text.y
    };
    element.classList.add('is-dragging');
    capturePointer(element, event.pointerId);
  }

  function onTextLayerDoubleClick(event) {
    if (activeTool !== 'select' || editing) return;
    const element = event.target.closest('.board-text');
    if (!element) return;

    const text = texts.find((item) => item.id === Number(element.dataset.id));
    if (text) startEditingText(text);
  }

  function onPointerMove(event) {
    if (panning && event.pointerId === panning.pointerId) {
      panX = panning.originPanX + (event.clientX - panning.startX);
      panY = panning.originPanY + (event.clientY - panning.startY);
      applyView();
      scheduleSave();
      return;
    }

    if (!gesture || event.pointerId !== gesture.pointerId) return;

    if (gesture.type === 'draw') {
      const coalesced = typeof event.getCoalescedEvents === 'function' ? event.getCoalescedEvents() : [];
      const samples = coalesced.length ? coalesced : [event];
      samples.forEach((sample) => {
        const point = screenToWorld(sample.clientX, sample.clientY);
        addStrokePoint(gesture.stroke, point.x, point.y);
      });
      redrawBoard();
      return;
    }

    const point = pointFromEvent(event);

    if (gesture.type === 'draw-shape') {
      gesture.shape.x2 = point.x;
      gesture.shape.y2 = point.y;
      redrawBoard();
      return;
    }

    if (gesture.type === 'erase') {
      if (eraseAlong(gesture.last, point)) gesture.changed = true;
      gesture.last = point;
      return;
    }

    if (gesture.type === 'move-shape') {
      const { shape, origin, startX, startY } = gesture;
      const dx = point.x - startX;
      const dy = point.y - startY;
      shape.x1 = origin.x1 + dx;
      shape.y1 = origin.y1 + dy;
      shape.x2 = origin.x2 + dx;
      shape.y2 = origin.y2 + dy;
      redrawBoard();
      return;
    }

    if (gesture.type === 'move-stroke') {
      const { origin, startX, startY, stroke } = gesture;
      const dx = point.x - startX;
      const dy = point.y - startY;
      stroke.points = origin.map((p) => ({ x: p.x + dx, y: p.y + dy }));
      redrawBoard();
      return;
    }

    if (gesture.type === 'move-text') {
      const text = texts.find((item) => item.id === gesture.id);
      if (!text) return;

      const element = gesture.el;
      text.x = point.x - gesture.offsetX;
      text.y = point.y - gesture.offsetY;
      element.style.left = `${text.x}px`;
      element.style.top = `${text.y}px`;
    }
  }

  function endGesture(event, cancelled) {
    if (panning && event.pointerId === panning.pointerId) {
      const pointerId = panning.pointerId;
      panning = null;
      document.body.classList.remove('is-panning');
      try {
        if (canvas.hasPointerCapture(pointerId)) {
          canvas.releasePointerCapture(pointerId);
        }
      } catch (error) {
        // Nothing to release.
      }
      updateBoardCursor(event);
      return;
    }

    if (!gesture || event.pointerId !== gesture.pointerId) return;

    const current = gesture;
    gesture = null;

    if (current.type === 'draw' && !cancelled) {
      const point = screenToWorld(event.clientX, event.clientY);
      addStrokePoint(current.stroke, point.x, point.y);
      redrawBoard();
    }

    if (current.type === 'draw-shape') {
      if (cancelled) {
        shapes = shapes.filter((shape) => shape.id !== current.shape.id);
      } else {
        const point = screenToWorld(event.clientX, event.clientY);
        current.shape.x2 = point.x;
        current.shape.y2 = point.y;
        const widthPx = Math.abs(current.shape.x2 - current.shape.x1) * zoom;
        const heightPx = Math.abs(current.shape.y2 - current.shape.y1) * zoom;
        if (Math.max(widthPx, heightPx) < 4) {
          shapes = shapes.filter((shape) => shape.id !== current.shape.id);
        } else {
          pushUndoSnapshot(current.snapshot);
        }
      }
      redrawBoard();
    }

    if (current.type === 'erase' && current.changed && current.snapshot) {
      pushUndoSnapshot(current.snapshot);
    }

    if (current.type === 'move-text' && current.el) {
      current.el.classList.remove('is-dragging');
    }

    const captureTarget = current.type === 'move-text' ? current.el : canvas;
    try {
      if (captureTarget && captureTarget.hasPointerCapture(current.pointerId)) {
        captureTarget.releasePointerCapture(current.pointerId);
      }
    } catch (error) {
      // Nothing to release.
    }

    updateEmptyState();
    updateBoardCursor(event);
    scheduleSave();
  }

  /* ============================================================
     Tools, size control and clearing
     ============================================================ */

  function syncSizeControl() {
    if (activeTool === 'pen') {
      sizeLabel.textContent = 'Pen size';
      sizeRange.disabled = false;
      sizeRange.min = '1';
      sizeRange.max = '24';
      sizeRange.value = String(penSize);
      sizeOutput.textContent = String(penSize);
    } else if (activeTool === 'eraser') {
      sizeLabel.textContent = 'Eraser size';
      sizeRange.disabled = false;
      sizeRange.min = '8';
      sizeRange.max = '80';
      sizeRange.value = String(eraserSize);
      sizeOutput.textContent = String(eraserSize);
    } else if (activeTool === 'shape') {
      sizeLabel.textContent = 'Shape size';
      sizeRange.disabled = false;
      sizeRange.min = '1';
      sizeRange.max = '24';
      sizeRange.value = String(shapeSize);
      sizeOutput.textContent = String(shapeSize);
    } else {
      sizeLabel.textContent = 'Size';
      sizeRange.disabled = true;
      sizeRange.value = '0';
      sizeOutput.textContent = '–';
    }
    refreshBoardCursor();
  }

  function setTool(tool) {
    if (!Object.prototype.hasOwnProperty.call(TOOL_HINTS, tool)) return;
    if (editing) finishEditing();

    activeTool = tool;
    if (tool !== 'select') selected = null;
    document.body.dataset.tool = tool;
    const showingShapePicker = tool === 'shape';
    shapeButton.hidden = showingShapePicker;
    shapePicker.hidden = !showingShapePicker;

    toolButtons.forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.tool === tool));
    });

    textElements.forEach((element) => {
      element.classList.toggle('is-interactive', tool === 'select' && !editing);
    });
    textElements.forEach((element, id) => {
      element.classList.toggle(
        'is-selected',
        Boolean(selected && selected.type === 'text' && selected.id === id)
      );
    });

    toolHint.textContent = TOOL_HINTS[tool];
    disarmClear();
    syncSizeControl();
    redrawBoard();
  }

  function setShapeType(type) {
    if (!SHAPE_TYPES.includes(type)) return;
    shapeType = type;
    shapeTypeButtons.forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.shape === type));
    });
  }

  function deleteSelected() {
    if (!selected) return false;

    if (selected.type === 'stroke') {
      strokes = strokes.filter((stroke) => stroke.id !== selected.id);
    } else if (selected.type === 'shape') {
      shapes = shapes.filter((shape) => shape.id !== selected.id);
    } else {
      texts = texts.filter((text) => text.id !== selected.id);
      renderTexts();
    }

    selected = null;
    updateEmptyState();
    redrawBoard();
    scheduleSave();
    return true;
  }

  function disarmClear() {
    clearArmed = false;
    window.clearTimeout(clearTimer);
    clearTimer = null;
    clearBoardButton.classList.remove('is-armed');
    clearBoardButton.querySelector('span').textContent = 'Clear';
    clearBoardButton.title = 'Clear board';
    clearBoardButton.setAttribute('aria-label', 'Clear board');
  }

  function clearBoard() {
    if (editing) finishEditing();
    strokes = [];
    shapes = [];
    texts = [];
    selected = null;
    undoStack = [];
    renderTexts();
    redrawBoard();
    updateEmptyState();
    scheduleSave();
  }

  /* ============================================================
     Board persistence (load + auto-save to the server)
     ============================================================ */

  function buildBoardPayload() {
    return {
      version: 1,
      strokes: strokes.map((stroke) => ({
        id: stroke.id,
        size: stroke.size,
        points: stroke.points.map((point) => ({ x: point.x, y: point.y }))
      })),
      shapes: shapes.map((shape) => ({ ...shape })),
      texts: texts.map((text) => ({ ...text })),
      nextId,
      camera: { zoom, panX, panY }
    };
  }

  function setSaveStatus(text, state) {
    if (!saveStatus) return;
    if (saveStatusTimeout !== null) {
      window.clearTimeout(saveStatusTimeout);
      saveStatusTimeout = null;
    }
    saveStatus.textContent = text;
    saveStatus.dataset.state = state;
    saveStatus.hidden = false;
    if (state === 'saved') {
      saveStatusTimeout = window.setTimeout(() => {
        saveStatusTimeout = null;
        saveStatus.hidden = true;
      }, 1800);
    }
  }

  function scheduleSave() {
    if (!currentUser || !boardLoaded) return;
    savePending = true;
    if (saving) return;
    if (saveTimeout !== null) window.clearTimeout(saveTimeout);
    saveTimeout = window.setTimeout(() => {
      saveTimeout = null;
      saveBoard();
    }, SAVE_DELAY_MS);
  }

  function saveBoard() {
    if (saveTimeout !== null) {
      window.clearTimeout(saveTimeout);
      saveTimeout = null;
    }
    if (!currentUser || !boardLoaded) return Promise.resolve();
    if (saving) {
      savePending = true;
      return savePromise || Promise.resolve();
    }
    if (!savePending) return Promise.resolve();

    saving = true;
    savePending = false;
    setSaveStatus('Saving…', 'saving');

    savePromise = (async () => {
      try {
        const response = await fetch(`${API_BASE}/api/board`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          credentials: 'include',
          body: JSON.stringify({ board: buildBoardPayload() })
        });
        if (response.status === 401) {
          currentUser = null;
          window.location.href = '/login';
          return;
        }
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        if (!savePending) setSaveStatus('Saved', 'saved');
      } catch (error) {
        // eslint-disable-next-line no-console
        console.error('Board save error:', error);
        savePending = true;
        setSaveStatus('Not saved — retrying', 'error');
        if (saveTimeout === null) {
          saveTimeout = window.setTimeout(() => {
            saveTimeout = null;
            saveBoard();
          }, 2000);
        }
      } finally {
        saving = false;
        savePromise = null;
        if (savePending && saveTimeout === null) {
          saveTimeout = window.setTimeout(() => {
            saveTimeout = null;
            saveBoard();
          }, SAVE_DELAY_MS);
        }
      }
    })();

    return savePromise;
  }

  async function flushBoard() {
    if (!currentUser || !boardLoaded) return;
    if (saveTimeout !== null) {
      window.clearTimeout(saveTimeout);
      saveTimeout = null;
    }
    if (saving && savePromise) {
      try {
        await savePromise;
      } catch (error) {
        // A final attempt is made below.
      }
    }
    if (!currentUser || !boardLoaded) return;

    savePending = false;
    try {
      const response = await fetch(`${API_BASE}/api/board`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        credentials: 'include',
        body: JSON.stringify({ board: buildBoardPayload() })
      });
      if (response.status === 401) {
        currentUser = null;
        window.location.href = '/login';
        return;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      setSaveStatus('Saved', 'saved');
    } catch (error) {
      savePending = true;
      // eslint-disable-next-line no-console
      console.error('Board flush error:', error);
      setSaveStatus('Not saved', 'error');
    }
  }

  function flushBoardKeepalive() {
    if (!currentUser || !boardLoaded) return;
    if (saveTimeout !== null) {
      window.clearTimeout(saveTimeout);
      saveTimeout = null;
    }
    try {
      fetch(`${API_BASE}/api/board`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        credentials: 'include',
        keepalive: true,
        body: JSON.stringify({ board: buildBoardPayload() })
      }).catch(() => {});
    } catch (error) {
      // Nothing else can be done while the page is unloading.
    }
  }

  async function loadBoard() {
    try {
      const response = await fetch(`${API_BASE}/api/board`, {
        method: 'GET',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        credentials: 'include'
      });
      if (response.status === 401) {
        currentUser = null;
        window.location.href = '/login';
        return false;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      if (!data || !data.ok || !data.board) throw new Error('Malformed board response.');
      applyLoadedBoard(data.board);
      return true;
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('Board load error:', error);
      boardLoaded = false;
      return false;
    }
  }

  function showBoardLoadError() {
    if (document.getElementById('board-load-error')) return;
    const overlay = document.createElement('div');
    overlay.className = 'board-load-error';
    overlay.id = 'board-load-error';
    overlay.innerHTML = [
      '<div class="board-load-error-card" role="alert">',
      '  <h2>Couldn’t load your board</h2>',
      '  <p>Your saved board was not loaded, so editing is disabled to avoid overwriting it.</p>',
      '  <button type="button" id="board-load-retry">Reload</button>',
      '</div>'
    ].join('');
    document.body.appendChild(overlay);
    overlay.querySelector('#board-load-retry').addEventListener('click', () => {
      window.location.reload();
    });
  }

  function applyLoadedBoard(board) {
    serverBoard = board;

    strokes = (board.strokes || []).map((stroke) => ({
      id: stroke.id,
      size: stroke.size,
      points: stroke.points.map((point) => ({ x: point.x, y: point.y }))
    }));
    shapes = (board.shapes || []).map((shape) => ({ ...shape }));
    texts = (board.texts || []).map((text) => ({ ...text }));
    nextId = board.nextId || 1;

    const camera = board.camera || {};
    const loadedZoom = Number(camera.zoom);
    zoom = Number.isFinite(loadedZoom) ? clampValue(loadedZoom, MIN_ZOOM, MAX_ZOOM) : 1;
    panX = Number.isFinite(Number(camera.panX)) ? Number(camera.panX) : 0;
    panY = Number.isFinite(Number(camera.panY)) ? Number(camera.panY) : 0;

    boardLoaded = true;
  }

  function onClearBoardClick() {
    if (!clearArmed) {
      clearArmed = true;
      clearBoardButton.classList.add('is-armed');
      clearBoardButton.querySelector('span').textContent = 'Confirm?';
      clearBoardButton.title = 'Click again to clear the board';
      clearBoardButton.setAttribute('aria-label', 'Confirm clear board');
      clearTimer = window.setTimeout(disarmClear, 3000);
      return;
    }

    disarmClear();
    clearBoard();
  }

  /* ============================================================
     Calculator logic
     ============================================================ */

  const MAX_DIGITS = 12;

  let current = '0';
  let accumulator = null;
  let operator = null;
  let expression = '';
  let overwrite = true;
  let waiting = false;
  let justEvaluated = false;
  let lastOperator = null;
  let lastOperand = null;
  let hasError = false;
  let calcX = 0;
  let calcY = 0;
  let calcDrag = null;
  let calcResize = null;
  let calcScale = 1;
  let calcPositioned = false;

  function formatNumber(value) {
    if (value === 0) return '0';

    const abs = Math.abs(value);
    if (abs >= 1e12 || abs < 1e-9) {
      return value
        .toExponential(8)
        .replace(/\.?0+e/, 'e')
        .replace('e+', 'e');
    }

    // Rounding to 12 significant digits removes floating-point noise,
    // such as 0.1 + 0.2 producing 0.30000000000000004.
    return Number(value.toPrecision(12)).toString();
  }

  function calculate(a, b, op) {
    switch (op) {
      case '+': return a + b;
      case '−': return a - b;
      case '×': return a * b;
      case '÷': return b === 0 ? null : a / b;
      default: return b;
    }
  }

  function render() {
    displayValue.textContent = current;
    displayExpression.textContent = expression || '\u00A0';

    displayValue.classList.toggle('is-error', hasError);
    displayValue.classList.toggle('is-medium', !hasError && current.length > 9 && current.length <= 13);
    displayValue.classList.toggle('is-small', !hasError && current.length > 13);

    operatorButtons.forEach((button) => {
      const active = !hasError && button.dataset.value === operator;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    });
  }

  function resetCalculator() {
    current = '0';
    accumulator = null;
    operator = null;
    expression = '';
    overwrite = true;
    waiting = false;
    justEvaluated = false;
    lastOperator = null;
    lastOperand = null;
    hasError = false;
    render();
  }

  function startFreshEntry() {
    accumulator = null;
    operator = null;
    expression = '';
    overwrite = true;
    waiting = false;
    justEvaluated = false;
    lastOperator = null;
    lastOperand = null;
  }

  function fail(message) {
    current = 'Error';
    accumulator = null;
    operator = null;
    expression = message;
    overwrite = true;
    waiting = false;
    justEvaluated = false;
    lastOperator = null;
    lastOperand = null;
    hasError = true;
    render();
  }

  function digitCount(value) {
    return (value.match(/\d/g) || []).length;
  }

  function inputDigit(digit) {
    if (hasError) resetCalculator();
    if (justEvaluated) startFreshEntry();

    if (overwrite) {
      current = digit;
      overwrite = false;
    } else if (current === '0') {
      current = digit;
    } else if (current === '-0') {
      current = '-' + digit;
    } else if (digitCount(current) < MAX_DIGITS) {
      current += digit;
    }

    waiting = false;
    render();
  }

  function inputDecimal() {
    if (hasError) resetCalculator();
    if (justEvaluated) startFreshEntry();

    if (overwrite) {
      current = '0.';
      overwrite = false;
    } else if (!current.includes('.')) {
      current += '.';
    }

    waiting = false;
    render();
  }

  function toggleSign() {
    if (hasError) return;

    if (justEvaluated) {
      const value = parseFloat(current);
      if (value !== 0) current = formatNumber(-value);
      startFreshEntry();
      render();
      return;
    }

    if (waiting) {
      current = '-0';
      overwrite = false;
      waiting = false;
      render();
      return;
    }

    const value = parseFloat(current);
    if (overwrite) {
      if (value !== 0) current = formatNumber(-value);
    } else if (current.startsWith('-')) {
      current = current.slice(1);
    } else if (current !== '0') {
      current = '-' + current;
    }

    render();
  }

  function inputPercent() {
    if (hasError) return;
    if (justEvaluated) startFreshEntry();

    const value = parseFloat(current);
    const result = operator && accumulator !== null
      ? (accumulator * value) / 100
      : value / 100;

    if (!Number.isFinite(result)) {
      fail('Result is out of range');
      return;
    }

    current = formatNumber(result);
    overwrite = true;
    waiting = false;
    render();
  }

  function pressOperator(nextOperator) {
    if (hasError) return;

    if (justEvaluated) {
      const value = parseFloat(current);
      accumulator = value;
      operator = nextOperator;
      expression = `${formatNumber(value)} ${nextOperator}`;
      overwrite = true;
      waiting = true;
      justEvaluated = false;
      lastOperator = null;
      lastOperand = null;
      render();
      return;
    }

    if (operator && waiting) {
      operator = nextOperator;
      expression = expression.slice(0, -1) + nextOperator;
      render();
      return;
    }

    const value = parseFloat(current);

    if (accumulator === null) {
      accumulator = value;
      expression = `${formatNumber(value)} ${nextOperator}`;
    } else {
      const result = calculate(accumulator, value, operator);

      if (result === null || !Number.isFinite(result)) {
        fail(operator === '÷' && value === 0 ? 'Cannot divide by zero' : 'Result is out of range');
        return;
      }

      accumulator = result;
      current = formatNumber(result);
      expression = `${expression} ${formatNumber(value)} ${nextOperator}`;
    }

    operator = nextOperator;
    overwrite = true;
    waiting = true;
    lastOperator = null;
    lastOperand = null;
    render();
  }

  function equals() {
    if (hasError) return;

    if (operator && accumulator !== null) {
      const operand = parseFloat(current);
      const result = calculate(accumulator, operand, operator);

      if (result === null || !Number.isFinite(result)) {
        fail(operator === '÷' && operand === 0 ? 'Cannot divide by zero' : 'Result is out of range');
        return;
      }

      expression = `${expression} ${formatNumber(operand)} =`;
      lastOperator = operator;
      lastOperand = operand;
      current = formatNumber(result);
      accumulator = null;
      operator = null;
      overwrite = true;
      waiting = false;
      justEvaluated = true;
      render();
      return;
    }

    if (justEvaluated && lastOperator !== null) {
      const left = parseFloat(current);
      const result = calculate(left, lastOperand, lastOperator);

      if (result === null || !Number.isFinite(result)) {
        fail(lastOperator === '÷' && lastOperand === 0 ? 'Cannot divide by zero' : 'Result is out of range');
        return;
      }

      expression = `${formatNumber(left)} ${lastOperator} ${formatNumber(lastOperand)} =`;
      current = formatNumber(result);
      overwrite = true;
      waiting = false;
      render();
    }
  }

  function backspace() {
    if (hasError) {
      resetCalculator();
      return;
    }

    if (overwrite || waiting || justEvaluated) return;

    current = current.slice(0, -1);
    if (current === '' || current === '-') current = '0';
    render();
  }

  function handleCalculatorAction(button) {
    const { action, value } = button.dataset;

    switch (action) {
      case 'digit': inputDigit(value); break;
      case 'decimal': inputDecimal(); break;
      case 'clear': resetCalculator(); break;
      case 'backspace': backspace(); break;
      case 'percent': inputPercent(); break;
      case 'sign': toggleSign(); break;
      case 'operator': pressOperator(value); break;
      case 'equals': equals(); break;
    }
  }

  function handleCalculatorKey(event) {
    if (calculator.hidden || isEditableTarget(event.target)) return false;

    const key = event.key;

    if (/^[0-9]$/.test(key)) {
      inputDigit(key);
    } else if (key === '.' || key === ',') {
      inputDecimal();
    } else if (key === '+' || key === '-' || key === '−') {
      pressOperator(key === '-' ? '−' : key);
    } else if (key === '*' || key === 'x' || key === 'X' || key === '×') {
      pressOperator('×');
    } else if (key === '/' || key === '÷') {
      pressOperator('÷');
    } else if (key === 'Enter' || key === '=') {
      equals();
    } else if (key === 'Backspace') {
      backspace();
    } else if (key === 'Escape' || key === 'Delete' || key === 'c' || key === 'C') {
      resetCalculator();
    } else if (key === '%') {
      inputPercent();
    } else {
      return false;
    }

    return true;
  }

  /* ============================================================
     Calculator position, dragging and visibility
     ============================================================ */

  function setCalcPosition(left, top) {
    if (calculator.hidden) return;

    const rect = calculator.getBoundingClientRect();
    const maxLeft = Math.max(8, viewportWidth - rect.width - 8);
    const maxTop = Math.max(8, viewportHeight - rect.height - 8);
    calcX = clampValue(left, 8, maxLeft);
    calcY = clampValue(top, 8, maxTop);
    calculator.style.left = `${calcX}px`;
    calculator.style.top = `${calcY}px`;
    calculator.style.right = 'auto';
  }

  function maxCalcFitScale() {
    const baseWidth = calculator.offsetWidth || 1;
    const baseHeight = calculator.offsetHeight || 1;
    return Math.max(
      0.2,
      Math.min((viewportWidth - 16) / baseWidth, (viewportHeight - 16) / baseHeight)
    );
  }

  function clampCalcScale(scale) {
    const maxFit = maxCalcFitScale();
    const lower = Math.min(MIN_CALC_SCALE, maxFit);
    const upper = Math.max(lower, Math.min(MAX_CALC_SCALE, maxFit));
    return clampValue(scale, lower, upper);
  }

  function applyCalcScale(scale) {
    const next = clampCalcScale(scale);
    calcScale = next;
    calculator.style.transform = Math.abs(next - 1) < 1e-4 ? '' : `scale(${next})`;
    return next;
  }

  function positionCalculatorInitially() {
    const card = calculator.getBoundingClientRect();
    const bar = toolbar.getBoundingClientRect();
    let left;
    let top;

    if (viewportWidth >= 820) {
      left = viewportWidth - card.width - 32;
      top = Math.max(bar.bottom + 24, Math.round((viewportHeight - card.height) / 2));
    } else {
      left = Math.round((viewportWidth - card.width) / 2);
      top = bar.bottom + 14;
      if (top + card.height > viewportHeight - 12) {
        top = Math.round((viewportHeight - card.height) / 2);
      }
    }

    setCalcPosition(left, top);
  }

  function setCalculatorVisible(visible) {
    calculator.hidden = !visible;

    if (!visible) {
      calcDrag = null;
      calcResize = null;
      calculator.classList.remove('is-dragging', 'is-resizing');
    } else {
      applyCalcScale(calcScale);
      if (!calcPositioned) {
        positionCalculatorInitially();
        calcPositioned = true;
      } else {
        setCalcPosition(calcX, calcY);
      }
      calculator.focus({ preventScroll: true });
    }

    const label = visible ? 'Hide calculator' : 'Show calculator';
    toggleCalculatorButton.setAttribute('aria-pressed', String(visible));
    toggleCalculatorButton.setAttribute('aria-label', label);
    toggleCalculatorButton.title = label;
  }

  function onCalcResizeStart(event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;

    event.preventDefault();
    event.stopPropagation();
    const rect = calculator.getBoundingClientRect();
    calcResize = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originScale: calcScale,
      startWidth: Math.max(1, rect.width),
      startHeight: Math.max(1, rect.height)
    };
    calculator.classList.add('is-resizing');
    capturePointer(calcResizeHandle, event.pointerId);
  }

  function onCalcResizeMove(event) {
    if (!calcResize || event.pointerId !== calcResize.pointerId) return;

    event.preventDefault();
    const dx = event.clientX - calcResize.startX;
    const dy = event.clientY - calcResize.startY;
    const widthRatio = Math.max(0.05, (calcResize.startWidth + dx) / calcResize.startWidth);
    const heightRatio = Math.max(0.05, (calcResize.startHeight + dy) / calcResize.startHeight);
    const ratio = (widthRatio + heightRatio) / 2;
    applyCalcScale(calcResize.originScale * ratio);
    setCalcPosition(calcX, calcY);
  }

  function onCalcResizeEnd(event) {
    if (!calcResize || event.pointerId !== calcResize.pointerId) return;

    const pointerId = calcResize.pointerId;
    calcResize = null;
    calculator.classList.remove('is-resizing');
    try {
      if (calcResizeHandle.hasPointerCapture(pointerId)) {
        calcResizeHandle.releasePointerCapture(pointerId);
      }
    } catch (error) {
      // Nothing to release.
    }
  }

  function onCalcDragStart(event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (event.target.closest('button')) return;

    event.preventDefault();
    const rect = calculator.getBoundingClientRect();
    calcX = rect.left;
    calcY = rect.top;
    calcDrag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: calcX,
      originY: calcY
    };
    calculator.classList.add('is-dragging');
    capturePointer(calcHandle, event.pointerId);
  }

  function onCalcDragMove(event) {
    if (!calcDrag || event.pointerId !== calcDrag.pointerId) return;
    const dx = event.clientX - calcDrag.startX;
    const dy = event.clientY - calcDrag.startY;
    setCalcPosition(calcDrag.originX + dx, calcDrag.originY + dy);
  }

  function onCalcDragEnd(event) {
    if (!calcDrag || event.pointerId !== calcDrag.pointerId) return;
    const pointerId = calcDrag.pointerId;
    calcDrag = null;
    calculator.classList.remove('is-dragging');
    try {
      if (calcHandle.hasPointerCapture(pointerId)) {
        calcHandle.releasePointerCapture(pointerId);
      }
    } catch (error) {
      // Nothing to release.
    }
  }

  /* ============================================================
     Event wiring
     ============================================================ */

  canvas.addEventListener('pointerdown', onBoardPointerDown);
  textLayer.addEventListener('pointerdown', onTextLayerPointerDown);
  textLayer.addEventListener('dblclick', onTextLayerDoubleClick);
  window.addEventListener('pointermove', (event) => {
    updateBoardCursor(event);
    onPointerMove(event);
  });
  window.addEventListener('pointerup', (event) => endGesture(event, false));
  window.addEventListener('pointercancel', (event) => endGesture(event, true));
  document.documentElement.addEventListener('pointerleave', hideBoardCursor);

  function releaseSpacePan() {
    if (!spaceHeld) return;
    spaceHeld = false;
    document.body.classList.remove('is-space-pan');
  }

  function onSpaceKeyDown(event) {
    if (event.code !== 'Space' || event.ctrlKey || event.metaKey || event.altKey) return;
    if (
      event.target instanceof Element &&
      event.target.closest('button, a, input, textarea, select, [contenteditable="true"], .text-editor')
    ) {
      return;
    }

    event.preventDefault();
    if (gesture || panning) return;
    if (!spaceHeld) {
      spaceHeld = true;
      document.body.classList.add('is-space-pan');
      hideBoardCursor();
    }
  }

  function onSpaceKeyUp(event) {
    if (event.code === 'Space') releaseSpacePan();
  }

  document.addEventListener('keydown', onSpaceKeyDown);
  document.addEventListener('keyup', onSpaceKeyUp);

  window.addEventListener('blur', () => {
    releaseSpacePan();
    hideBoardCursor();
  });

  function onWheel(event) {
    if (
      event.target instanceof Element &&
      event.target.closest('#calculator, #toolbar, #zoom-hud, .text-editor')
    ) {
      return;
    }
    if (gesture || panning) return;

    event.preventDefault();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewportHeight : 1;

    if (event.ctrlKey || event.metaKey) {
      const delta = clampValue(event.deltaY * unit, -320, 320);
      const factor = Math.exp(-delta * 0.002);
      zoomBy(factor, event.clientX, event.clientY);
      return;
    }

    let dx = event.deltaX * unit;
    let dy = event.deltaY * unit;
    if (event.shiftKey && Math.abs(dx) < 0.01) {
      dx = dy;
      dy = 0;
    }
    panX -= dx;
    panY -= dy;
    applyView();
    scheduleSave();
  }

  window.addEventListener('wheel', onWheel, { passive: false });

  // Touch browsers can suppress the synthesized click when a tap follows a
  // touch drag on the board. Activate buttons on pointerup for non-mouse
  // pointers and ignore the duplicate click if one still arrives.
  function bindTap(element, handler) {
    let press = null;

    element.addEventListener('pointerdown', (event) => {
      if (event.pointerType === 'mouse' || event.button !== 0) return;
      // Keeping focus on the board avoids leaving toolbar buttons focused
      // (and intercepting Space/Enter) after a touch tap.
      event.preventDefault();
      press = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    });

    element.addEventListener('pointerup', (event) => {
      if (event.pointerType === 'mouse' || !press || press.pointerId !== event.pointerId) return;
      const moved = Math.hypot(event.clientX - press.x, event.clientY - press.y);
      press = null;
      if (moved > 14) return;
      element.dataset.tapActivated = 'true';
      window.setTimeout(() => {
        if (element.dataset.tapActivated === 'true') delete element.dataset.tapActivated;
      }, 600);
      handler(event);
    });

    element.addEventListener('pointercancel', () => {
      press = null;
    });

    element.addEventListener('click', (event) => {
      if (element.dataset.tapActivated === 'true') {
        delete element.dataset.tapActivated;
        return;
      }
      handler(event);
    });
  }

  function shouldBlurAfterActivation(event) {
    return event.detail > 0 || event.type === 'pointerup';
  }

  bindTap(zoomOutButton, (event) => {
    zoomBy(1 / ZOOM_BUTTON_STEP);
    if (shouldBlurAfterActivation(event)) zoomOutButton.blur();
  });
  bindTap(zoomInButton, (event) => {
    zoomBy(ZOOM_BUTTON_STEP);
    if (shouldBlurAfterActivation(event)) zoomInButton.blur();
  });
  bindTap(zoomLevelButton, (event) => {
    resetView();
    if (shouldBlurAfterActivation(event)) zoomLevelButton.blur();
  });

  toolButtons.forEach((button) => {
    bindTap(button, (event) => {
      setTool(button.dataset.tool);
      if (shouldBlurAfterActivation(event)) button.blur();
    });
  });

  shapeTypeButtons.forEach((button) => {
    bindTap(button, (event) => {
      setShapeType(button.dataset.shape);
      if (shouldBlurAfterActivation(event)) button.blur();
    });
  });

  sizeRange.addEventListener('input', () => {
    const value = Number(sizeRange.value);
    if (activeTool === 'pen') {
      penSize = clampValue(value, 1, 24);
    } else if (activeTool === 'eraser') {
      eraserSize = clampValue(value, 8, 80);
    } else if (activeTool === 'shape') {
      shapeSize = clampValue(value, 1, 24);
    }
    syncSizeControl();
  });

  sizeRange.addEventListener('pointerup', () => sizeRange.blur());

  bindTap(clearBoardButton, (event) => {
    onClearBoardClick();
    if (shouldBlurAfterActivation(event)) clearBoardButton.blur();
  });

  bindTap(toggleCalculatorButton, () => {
    const showing = calculator.hidden;
    setCalculatorVisible(showing);
    if (showing) {
      // Touch taps may focus the button after pointerup; keep calculator keys
      // (including Enter) targeted at the calculator once it opens.
      window.setTimeout(() => {
        if (!calculator.hidden && document.activeElement !== calculator) {
          calculator.focus({ preventScroll: true });
        }
      }, 0);
    }
  });

  bindTap(hideCalculatorButton, (event) => {
    setCalculatorVisible(false);
    if (shouldBlurAfterActivation(event)) toggleCalculatorButton.focus({ preventScroll: true });
  });

  keypad.querySelectorAll('button[data-action]').forEach((button) => {
    bindTap(button, (event) => {
      if (calculator.hidden) return;
      handleCalculatorAction(button);
      if (shouldBlurAfterActivation(event)) button.blur();
    });
  });

  calcHandle.addEventListener('pointerdown', onCalcDragStart);
  calcHandle.addEventListener('pointermove', onCalcDragMove);
  calcHandle.addEventListener('pointerup', onCalcDragEnd);
  calcHandle.addEventListener('pointercancel', onCalcDragEnd);

  calcResizeHandle.addEventListener('pointerdown', onCalcResizeStart);
  calcResizeHandle.addEventListener('pointermove', onCalcResizeMove);
  calcResizeHandle.addEventListener('pointerup', onCalcResizeEnd);
  calcResizeHandle.addEventListener('pointercancel', onCalcResizeEnd);

  function onDocumentKeyDown(event) {
    if (event.isComposing) return;

    const inTextEntry =
      event.target instanceof Element &&
      Boolean(
        event.target.closest(
          '.text-editor, [contenteditable="true"], textarea, input:not([type="range"])'
        )
      );

    // Ctrl+Z / Cmd+Z steps back through the last 20 drawing and erasing moves.
    // Leave native undo untouched while typing in text fields or notes.
    const isUndoShortcut =
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      !event.shiftKey &&
      (event.key === 'z' || event.key === 'Z');
    if (isUndoShortcut) {
      if (inTextEntry) return;
      event.preventDefault();
      undoLastMove();
      return;
    }

    if (event.ctrlKey || event.metaKey || event.altKey) return;

    // Escape always returns to the Move tool first: it finishes text editing
    // (handled by the editor itself), switches the active tool to Move, or
    // clears the current selection before falling through to calculator keys.
    if (event.key === 'Escape') {
      const targetInEditor =
        event.target instanceof Element && event.target.closest('.text-editor, [contenteditable="true"]');
      if (targetInEditor) return;

      if (activeTool !== 'select' || selected) {
        event.preventDefault();
        if (activeTool !== 'select') setTool('select');
        else setSelected(null);
        return;
      }
    }

    // "~" (and the plain backquote key) returns the camera to the default view.
    if (!inTextEntry && (event.key === '~' || event.key === '`' || event.code === 'Backquote')) {
      event.preventDefault();
      resetView();
      return;
    }

    if (isEditableTarget(event.target)) return;

    // Let Enter activate a focused toolbar/button control instead of also
    // sending "=" to the calculator. Calculator keys keep their normal focus.
    if (
      event.key === 'Enter' &&
      event.target instanceof Element &&
      event.target.closest('button, a') &&
      !event.target.closest('#calculator')
    ) {
      return;
    }

    if (selected) {
      if (event.key === 'Delete' || (event.key === 'Backspace' && calculator.hidden)) {
        if (deleteSelected()) {
          event.preventDefault();
          return;
        }
      }
    }

    if (handleCalculatorKey(event)) {
      event.preventDefault();
    }
  }

  document.addEventListener('keydown', onDocumentKeyDown);

  let resizeFrame = null;

  function onWindowResize() {
    if (resizeFrame !== null) return;

    resizeFrame = window.requestAnimationFrame(() => {
      resizeFrame = null;
      viewportWidth = window.innerWidth;
      viewportHeight = window.innerHeight;

      hideBoardCursor();
      resizeCanvas();
      renderTexts();
      applyView();

      if (!calculator.hidden) {
        applyCalcScale(calcScale);
        setCalcPosition(calcX, calcY);
      }
    });
  }

  window.addEventListener('resize', onWindowResize);

  /* ============================================================
     Initial state
     ============================================================ */

  function checkAuth() {
    return fetch(`${API_BASE}/api/me`, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      credentials: 'include'
    }).then((response) => {
      if (response.status === 401) {
        window.location.href = '/login';
        return null;
      }
      if (!response.ok) {
        window.location.href = '/login';
        return null;
      }
      return response.json();
    }).then((data) => {
      if (!data || !data.ok || !data.user) {
        window.location.href = '/login';
        return null;
      }
      currentUser = data.user;
      updateUserUI(currentUser);
      return currentUser;
    }).catch((error) => {
      // eslint-disable-next-line no-console
      console.error('Auth check error:', error);
      window.location.href = '/login';
      return null;
    });
  }

  function updateUserUI(user) {
    if (!userControl) return;
    userControl.hidden = false;
  }

  (async () => {
    const user = await checkAuth();
    if (!user) return;

    const loaded = await loadBoard();
    if (!loaded) {
      showBoardLoadError();
      return;
    }

    setShapeType(shapeType);
    setTool('pen');
    resizeCanvas();
    renderTexts();
    render();
    applyView();
    setCalculatorVisible(false);
    updateEmptyState();
  })();

  window.addEventListener('pagehide', flushBoardKeepalive);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushBoardKeepalive();
  });

  logoutButton.addEventListener('click', async () => {
    // Give the debounced save a chance to finish before the session ends.
    try {
      await Promise.race([
        flushBoard(),
        new Promise((resolve) => window.setTimeout(resolve, 1500))
      ]);
    } catch (error) {
      // Continue with logout even if the final save failed.
    }
    try {
      await fetch(`${API_BASE}/api/logout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        credentials: 'include'
      });
    } catch (error) {
      // Ignore network errors on logout; still redirect.
    }
    window.location.href = '/login';
  });
})();

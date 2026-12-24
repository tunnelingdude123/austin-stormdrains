/* ==========================================================================
   Map: line and point drawing, hit testing and selection
   ========================================================================== */

let basemapLayer = null;
let satelliteLayer = null;
let streetLayer = null;

/*
 * Lines are painted on a canvas that reaches past the edges of the map. While
 * the map pans or zooms, the finished picture only moves and stretches, which
 * the browser does smoothly. A sharp picture for the new view is painted on a
 * second canvas, a few milliseconds per frame, and swapped in when complete.
 */
const PAN_MARGIN = 0.3; // extra canvas on each side, as a share of the map size
const FRAME_BUDGET = 8; // milliseconds of painting per frame
const PATHS_PER_BATCH = 1500;
const POINT_ZOOM = 15; // headers, manholes and inlets appear from this zoom level

let front = null; // the picture on screen: { canvas, ctx, view }
let back = null; // the picture being painted
let paintJob = null;
let paintFrame = 0;
let zoomAnimating = false;
let selectionLayer = null;

const POINT_STYLES = {
  headers: { label: 'Header', color: '#dc2626', toggle: 'showHeaders' },
  manholes: { label: 'Manhole', color: '#2563eb', toggle: 'showManholes' },
  inlets: { label: 'Inlet', color: '#16a34a', toggle: 'showInlets' },
  otherInlets: { label: 'Inlet', color: '#d97706', toggle: 'showOtherInlets' },
};
const POINT_LABELS = {
  HEADER_TYPE: 'Type',
  MANHOLE_TYPE: 'Type',
  KIND: 'Kind',
  STATUS: 'Status',
  INLET_TYPE: 'Type',
  OWNERSHIP: 'Owner',
  MAINTENANCE: 'Maintenance',
  YEAR_BUILT: 'Year built',
  STRUC_SHAPE: 'Shape',
  MATERIAL: 'Material',
  WIDTH: 'Width (in)',
  HEIGHT: 'Height (in)',
  COVER_DIAM: 'Cover diameter (in)',
  DEPTH_TO_BOTTOM: 'Depth to bottom (in)',
  COMMENTS: 'Comments',
};
const POINT_VALUES = {
  DRAINPIPE_DN: 'Drain pipe, downstream end',
  DRAINPIPE_UP: 'Drain pipe, upstream end',
  CULVERT_DN: 'Culvert, downstream end',
  CULVERT_UP: 'Culvert, upstream end',
  MANHOLE: 'Manhole',
  JUNCBOX: 'Junction box',
  CLEANOUT: 'Cleanout',
  SPLITTER: 'Splitter',
};

function initMap() {
  const pad = 0.2;
  map = L.map('map', {
    zoomControl: true,
    minZoom: 9,
    maxZoom: 20,
    zoomSnap: 0.5,
    wheelPxPerZoomLevel: 90,
    maxBounds: [
      [META.bounds[0] - pad, META.bounds[1] - pad],
      [META.bounds[2] + pad, META.bounds[3] + pad],
    ],
    maxBoundsViscosity: 0.8,
  });

  const tiles = { maxZoom: 20, keepBuffer: 4, updateWhenZooming: false };
  satelliteLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
    ...tiles,
    maxNativeZoom: 19,
    attribution: 'Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community',
  });
  streetLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', {
    ...tiles,
    maxNativeZoom: 17,
    attribution: 'Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ, TomTom, Intermap, iPC, USGS, FAO, NPS, NRCAN, GeoBase, Kadaster NL, Ordnance Survey, Esri Japan, METI, Esri China (Hong Kong), and the GIS User Community',
  });
  basemapLayer = satelliteLayer.addTo(map);

  const pipePane = map.createPane('pipes');
  pipePane.style.zIndex = 420;
  pipePane.style.pointerEvents = 'none';
  const selectionPane = map.createPane('selection');
  selectionPane.style.zIndex = 430;
  selectionPane.style.pointerEvents = 'none';
  front = createPicture(pipePane);
  back = createPicture(pipePane);

  const dataBounds = [[META.bounds[0], META.bounds[1]], [META.bounds[2], META.bounds[3]]];
  map.fitBounds(dataBounds, { padding: [24, 24], animate: false });

  map.on('zoomanim', (event) => {
    zoomAnimating = true;
    placePicture(front, event.zoom, map._getNewPixelOrigin(event.center, event.zoom));
  });
  map.on('zoom viewreset', () => placePicture(front, map.getZoom(), map.getPixelOrigin()));
  map.on('zoomend', () => { zoomAnimating = false; });
  map.on('move', () => { if (!pictureCovers(0)) paintSoon(); });
  map.on('moveend', () => { if (!pictureCovers(PAN_MARGIN / 2)) paintSoon(); });
  map.on('resize', redrawPipes);
  map.on('click', onMapClick);
  map.on('mousemove', L.Util.throttle(updateCursor, 40));
  map.on('moveend', saveLink);

  const basemap = $('#basemap');
  basemap.value = 'satellite';
  basemap.addEventListener('change', () => {
    map.removeLayer(basemapLayer);
    basemapLayer = basemap.value === 'street' ? streetLayer : satelliteLayer;
    basemapLayer.addTo(map);
  });

  buildPoints();
}

/* -------------------------------------------------------------------------- */
/* Placing the painted picture                                                */
/* -------------------------------------------------------------------------- */

function createPicture(pane) {
  const canvas = L.DomUtil.create('canvas', 'pipe-canvas leaflet-zoom-animated', pane);
  canvas.hidden = true;
  return { canvas, ctx: canvas.getContext('2d'), view: null };
}

/** Moves and scales a picture so that it lines up with the given map view. */
function placePicture(picture, zoom, pixelOrigin) {
  const { view, canvas } = picture;
  if (!view) return;
  const scale = map.getZoomScale(zoom, view.zoom);
  const position = view.topLeft.multiplyBy(scale).subtract(pixelOrigin);
  L.DomUtil.setTransform(canvas, position, scale);
}

/** Whether the picture is sharp and still reaches past the map by a margin. */
function pictureCovers(margin) {
  const { view } = front;
  if (!view || view.zoom !== map.getZoom()) return false;
  const size = map.getSize();
  const shown = map.getPixelBounds();
  const spareX = size.x * margin;
  const spareY = size.y * margin;
  return shown.min.x - spareX >= view.topLeft.x && shown.min.y - spareY >= view.topLeft.y
    && shown.max.x + spareX <= view.topLeft.x + view.width
    && shown.max.y + spareY <= view.topLeft.y + view.height;
}

/* -------------------------------------------------------------------------- */
/* Painting                                                                   */
/* -------------------------------------------------------------------------- */

/** Repaints after a change to what is shown, dropping any unfinished picture. */
function redrawPipes() {
  if (!map) return;
  paintJob = null;
  paintSoon();
}

function paintSoon() {
  if (!paintFrame) paintFrame = requestAnimationFrame(paint);
}

function paint() {
  paintFrame = 0;
  const size = map.getSize();
  if (!size.x || !size.y) return;
  if (zoomAnimating) {
    paintSoon();
    return;
  }
  if (!paintJob || paintJob.zoom !== map.getZoom()) paintJob = beginPicture(size);

  const deadline = performance.now() + FRAME_BUDGET;
  let step;
  do {
    step = paintJob.steps.next();
  } while (!step.done && performance.now() < deadline);
  if (!step.done) {
    paintSoon();
    return;
  }

  paintJob = null;
  placePicture(back, map.getZoom(), map.getPixelOrigin());
  back.canvas.hidden = false;
  front.canvas.hidden = true;
  [front, back] = [back, front];
  // The map may have moved on while this picture was being painted.
  if (!pictureCovers(0)) paintSoon();
}

function beginPicture(size) {
  const zoom = map.getZoom();
  const margin = L.point(size.x * PAN_MARGIN, size.y * PAN_MARGIN).ceil();
  const width = size.x + margin.x * 2;
  const height = size.y + margin.y * 2;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const { canvas, ctx } = back;
  // Setting the size also clears the canvas.
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  back.view = { zoom, topLeft: map.getPixelBounds().min.subtract(margin).round(), width, height };
  return { zoom, steps: paintSteps(ctx, back.view) };
}

/** Paints one picture, pausing between batches so the page stays responsive. */
function* paintSteps(ctx, view) {
  const { zoom, topLeft, width, height } = view;
  const world = 256 * 2 ** zoom;
  const lineWidth = zoom >= 16 ? 3.2 : zoom >= 14 ? 2.6 : zoom >= 12 ? 1.9 : 1.4;
  const { entries, codes } = currentColoring();

  // Zoomed out, thousands of pipes are smaller than a pixel and pile up on the
  // same spot. Those become dots, one for each pixel.
  const taken = new Uint8Array(width * height);
  const batches = entries.map(() => []);
  const edge = lineWidth / world;
  const left = topLeft.x / world;
  const top = topLeft.y / world;

  eachVisible(left - edge, top - edge, left + width / world + edge, top + height / world + edge, (i) => {
    const at = i * 4;
    const code = codes[i];
    const batchList = batches[code];
    let batch = batchList[batchList.length - 1];
    if (!batch || batch.size >= PATHS_PER_BATCH) {
      batch = { lines: new Path2D(), dots: new Path2D(), casing: new Path2D(), size: 0 };
      batchList.push(batch);
    }

    const spanX = (LINE_BOUNDS[at + 2] - LINE_BOUNDS[at]) * world;
    const spanY = (LINE_BOUNDS[at + 3] - LINE_BOUNDS[at + 1]) * world;
    if (spanX < 1 && spanY < 1) {
      const x = (LINE_BOUNDS[at] - left) * world;
      const y = (LINE_BOUNDS[at + 1] - top) * world;
      const cell = Math.floor(y) * width + Math.floor(x);
      if (x >= 0 && y >= 0 && x < width && y < height) {
        if (taken[cell]) return;
        taken[cell] = 1;
      }
      batch.dots.rect(x - lineWidth / 2, y - lineWidth / 2, lineWidth, lineWidth);
      batch.casing.rect(x - 0.8 - lineWidth / 2, y - 0.8 - lineWidth / 2, lineWidth + 1.6, lineWidth + 1.6);
      batch.size += 1;
      return;
    }

    const last = LINE_START[i + 1] - 1;
    let x = (LINE_X[LINE_START[i]] - left) * world;
    let y = (LINE_Y[LINE_START[i]] - top) * world;
    batch.lines.moveTo(x, y);
    for (let v = LINE_START[i] + 1; v <= last; v += 1) {
      const nextX = (LINE_X[v] - left) * world;
      const nextY = (LINE_Y[v] - top) * world;
      // Skip vertices that would not move the line by a visible amount.
      if (v < last && Math.abs(nextX - x) < 0.8 && Math.abs(nextY - y) < 0.8) continue;
      x = nextX;
      y = nextY;
      batch.lines.lineTo(x, y);
    }
    batch.size += 1;
  });
  yield;

  ctx.lineJoin = 'round';
  // Round ends only show once lines are thick, and cost time when they are not.
  ctx.lineCap = zoom >= 14 ? 'round' : 'butt';

  // A dark pass under every line keeps the colours legible on busy imagery.
  ctx.fillStyle = 'rgba(15, 23, 42, 0.32)';
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.32)';
  ctx.lineWidth = lineWidth + 1.6;
  for (const batch of batches.flat()) {
    ctx.fill(batch.casing);
    ctx.stroke(batch.lines);
    yield;
  }

  ctx.lineWidth = lineWidth;
  for (let code = 0; code < batches.length; code += 1) {
    for (const batch of batches[code]) {
      ctx.fillStyle = entries[code].color;
      ctx.strokeStyle = entries[code].color;
      ctx.fill(batch.dots);
      ctx.stroke(batch.lines);
      yield;
    }
  }

  if (zoom >= POINT_ZOOM) {
    for (const layer of pointLayers) {
      if (!layer.shown) continue;
      paintPoints(ctx, layer, view, world);
      yield;
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Finding what is under the pointer                                          */
/* -------------------------------------------------------------------------- */

function segmentDistanceSq(px, py, x1, y1, x2, y2) {
  let dx = x2 - x1;
  let dy = y2 - y1;
  if (dx === 0 && dy === 0) {
    dx = px - x1;
    dy = py - y1;
    return dx * dx + dy * dy;
  }
  let t = ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy);
  t = Math.max(0, Math.min(1, t));
  const x = x1 + t * dx;
  const y = y1 + t * dy;
  dx = px - x;
  dy = py - y;
  return dx * dx + dy * dy;
}

/** The shown segment closest to a location, or -1 if none is within reach. */
function findNearest(latlng, reach) {
  const world = 256 * 2 ** map.getZoom();
  const x = mercatorX(latlng.lng);
  const y = mercatorY(latlng.lat);
  const edge = reach / world;
  let best = -1;
  let bestDistance = edge * edge;
  eachVisible(x - edge, y - edge, x + edge, y + edge, (i) => {
    for (let v = LINE_START[i] + 1; v < LINE_START[i + 1]; v += 1) {
      const distance = segmentDistanceSq(x, y, LINE_X[v - 1], LINE_Y[v - 1], LINE_X[v], LINE_Y[v]);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = i;
      }
    }
  });
  return best;
}

function onMapClick(event) {
  const touch = event.originalEvent && event.originalEvent.pointerType === 'touch';
  const point = findPoint(event.latlng, touch ? 12 : 7);
  if (point) {
    showPoint(point);
    return;
  }
  const hit = findNearest(event.latlng, touch ? 14 : 8);
  if (hit >= 0) selectSegment(hit, { fromMap: true });
  else if (selected >= 0) clearSelection();
}

function updateCursor(event) {
  const over = findPoint(event.latlng, 7) || findNearest(event.latlng, 8) >= 0;
  map.getContainer().classList.toggle('over-segment', Boolean(over));
}

/* -------------------------------------------------------------------------- */
/* Selection and view                                                         */
/* -------------------------------------------------------------------------- */

function selectSegment(index, options) {
  const opts = options || {};
  selected = index;

  if (opts.fromMap) {
    const row = filtered.indexOf(index);
    if (row >= 0) state.page = Math.floor(row / state.pageSize) + 1;
  }

  updateDetail();
  renderTable();
  if (opts.fromMap) {
    // Scroll only the table; scrollIntoView would also move the page on phones.
    const tableRow = $('#tableBody tr.selected');
    const wrap = $('.table-wrap');
    if (tableRow && wrap) wrap.scrollTop = tableRow.offsetTop - wrap.clientHeight / 2;
    keepClearOfCard(index);
  }
  syncSelection();
  saveLink();
  if (opts.fromTable && window.matchMedia('(max-width: 980px)').matches) {
    const mapCard = $('.map-card');
    if (mapCard) mapCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  if (opts.zoom) fitSegment(index);
}

/** Pans just enough that the details card does not cover the segment. */
function keepClearOfCard(index) {
  const card = $('#detailCard');
  const size = map.getSize();
  const v = (LINE_START[index] + LINE_START[index + 1]) >> 1;
  const target = [latitude(LINE_Y[v]), longitude(LINE_X[v])];
  const at = map.latLngToContainerPoint(target);
  const reach = 30;
  if (at.x > card.offsetLeft + card.offsetWidth + reach || at.y < card.offsetTop - reach) return;
  const beside = size.x - card.offsetWidth > 200;
  map.panInside(target, beside
    ? { paddingTopLeft: [card.offsetLeft + card.offsetWidth + reach, 0] }
    : { paddingBottomRight: [0, size.y - card.offsetTop + reach] });
}

function clearSelection() {
  selected = -1;
  syncSelection();
  updateDetail();
  renderTable();
  saveLink();
}

/** Outlines the selected segment, separately from the painted picture. */
function syncSelection() {
  if (!map) return;
  if (selectionLayer) selectionLayer.remove();
  selectionLayer = null;
  if (selected < 0) return;

  const line = [];
  for (let v = LINE_START[selected]; v < LINE_START[selected + 1]; v += 1) {
    line.push([latitude(LINE_Y[v]), longitude(LINE_X[v])]);
  }
  const style = { pane: 'selection', interactive: false };
  selectionLayer = L.layerGroup([
    L.polyline(line, { ...style, color: '#ffffff', opacity: 0.95, weight: 9 }),
    L.polyline(line, { ...style, color: '#0f172a', weight: 6 }),
    L.polyline(line, { ...style, color: '#22d3ee', weight: 3.5 }),
    L.circleMarker(line[line.length >> 1], {
      ...style, radius: 5, color: '#0f172a', weight: 2, fillColor: '#22d3ee', fillOpacity: 1,
    }),
  ]).addTo(map);
}

function fitSegment(index) {
  const at = index * 4;
  let paddingTopLeft = [60, 60];
  let paddingBottomRight = [60, 60];
  if (window.matchMedia('(max-width: 980px)').matches) {
    const size = map.getSize();
    const card = $('#detailCard');
    const cardHeight = card && !card.hidden ? card.getBoundingClientRect().height : 0;
    const bottom = Math.max(180, Math.min(cardHeight + 24, size.y - 90));
    paddingTopLeft = [30, 70];
    paddingBottomRight = [30, bottom];
  }
  map.fitBounds(toLatLngBounds(LINE_BOUNDS.subarray(at, at + 4)), {
    paddingTopLeft, paddingBottomRight, maxZoom: 18,
  });
}

function toLatLngBounds(box) {
  return [[latitude(box[3]), longitude(box[0])], [latitude(box[1]), longitude(box[2])]];
}

function fitFiltered() {
  if (!filtered.length) {
    toast('No segments to fit');
    return;
  }
  const box = new Float64Array(4);
  emptyBounds(box);
  for (const i of filtered) {
    const at = i * 4;
    growBounds(box, 0, LINE_BOUNDS[at], LINE_BOUNDS[at + 1], LINE_BOUNDS[at + 2], LINE_BOUNDS[at + 3]);
  }
  map.fitBounds(toLatLngBounds(box), { padding: [30, 30], maxZoom: 17 });
}

function resetMapView() {
  map.fitBounds(
    [[META.bounds[0], META.bounds[1]], [META.bounds[2], META.bounds[3]]],
    { padding: [24, 24] }
  );
}

/* -------------------------------------------------------------------------- */
/* Headers, manholes and inlets                                               */
/* -------------------------------------------------------------------------- */

const pointLayers = [];

function buildPoints() {
  for (const [kind, style] of Object.entries(POINT_STYLES)) {
    const source = DATA.points[kind];
    const toggle = document.getElementById(style.toggle);
    if (!source.ids.length) {
      toggle.closest('label').hidden = true;
      continue;
    }
    const layer = {
      ...style,
      ...source,
      xs: Float64Array.from(source.ids, (_, i) => mercatorX(source.coords[i * 2] / 1e6)),
      ys: Float64Array.from(source.ids, (_, i) => mercatorY(source.coords[i * 2 + 1] / 1e6)),
      shown: toggle.checked,
    };
    toggle.addEventListener('change', () => {
      layer.shown = toggle.checked;
      redrawPipes();
    });
    pointLayers.push(layer);
  }
  $('#pointToggles').hidden = !pointLayers.length;
  const updateHint = () => { $('#pointHint').hidden = map.getZoom() >= POINT_ZOOM; };
  map.on('zoomend', updateHint);
  updateHint();
}

function paintPoints(ctx, layer, view, world) {
  const { xs, ys } = layer;
  const radius = view.zoom >= 17 ? 5 : 3.5;
  ctx.beginPath();
  for (let i = 0; i < xs.length; i += 1) {
    const x = xs[i] * world - view.topLeft.x;
    const y = ys[i] * world - view.topLeft.y;
    if (x < -radius || y < -radius || x > view.width + radius || y > view.height + radius) continue;
    ctx.moveTo(x + radius, y);
    ctx.arc(x, y, radius, 0, Math.PI * 2);
  }
  ctx.fillStyle = layer.color;
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.2;
  ctx.fill();
  ctx.stroke();
}

function findPoint(latlng, reach) {
  if (map.getZoom() < POINT_ZOOM) return null;
  const world = 256 * 2 ** map.getZoom();
  const x = mercatorX(latlng.lng);
  const y = mercatorY(latlng.lat);
  let best = null;
  let bestDistance = (reach / world) ** 2;
  for (const layer of pointLayers) {
    if (!layer.shown) continue;
    for (let i = 0; i < layer.xs.length; i += 1) {
      const distance = (layer.xs[i] - x) ** 2 + (layer.ys[i] - y) ** 2;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = { layer, i };
      }
    }
  }
  return best;
}

function showPoint({ layer, i }) {
  const lines = layer.fields.map((field, f) => {
    const value = layer.info[i][f];
    if (value == null || value === '' || value === 'NODATA' || value === 'No Data' || value === -1) return '';
    return `<br>${POINT_LABELS[field]}: ${escapeHtml(POINT_VALUES[value] || value)}`;
  });
  L.popup()
    .setLatLng([latitude(layer.ys[i]), longitude(layer.xs[i])])
    .setContent(`<b>${layer.label} ${escapeHtml(layer.ids[i])}</b>${lines.join('')}`)
    .openOn(map);
}

/* -------------------------------------------------------------------------- */
/* Shareable link: #zoom/latitude/longitude/drainage-id                       */
/* -------------------------------------------------------------------------- */

let linkTimer = 0;

function viewHash() {
  const center = map.getCenter();
  return `#${map.getZoom()}/${center.lat.toFixed(5)}/${center.lng.toFixed(5)}`;
}

function saveLink() {
  clearTimeout(linkTimer);
  linkTimer = setTimeout(() => {
    const hash = viewHash();
    history.replaceState(null, '', selected >= 0 ? `${hash}/${COL.id[selected]}` : hash);
    // The other map opens at the same place.
    const other = $('#toggleSource');
    other.href = other.getAttribute('href').split('#')[0] + hash;
  }, 250);
}

function restoreLink() {
  const [zoom, lat, lng, id] = window.location.hash.slice(1).split('/').map(Number);
  if (![zoom, lat, lng].every(Number.isFinite)) return;
  map.setView([lat, lng], zoom, { animate: false });
  const index = id ? COL.id.indexOf(id) : -1;
  if (index >= 0) selectSegment(index, { fromMap: true });
}

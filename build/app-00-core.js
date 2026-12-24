/* ==========================================================================
   Core: data, helpers, state, filtering and sorting
   ========================================================================== */

async function loadData() {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser is too old to open the map. Please update it, or use a current version of Chrome, Edge, Firefox or Safari.');
  }
  const chunks = document.querySelectorAll('script.pipe-data');
  if (!chunks.length) throw new Error('Embedded pipe data was not found.');
  const parts = Array.from(chunks, (chunk) => {
    const text = atob(chunk.textContent);
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i);
    chunk.remove();
    return bytes;
  });
  const stream = new Blob(parts).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).json();
}

const DATA = await loadData();
const META = DATA.meta;
const DICT = DATA.dict;
const COUNT = DATA.counts.length;

const CAT_CONFIG = [
  { key: 'subtypes', dict: 'subtype', container: 'subtypeFilter', label: 'Subtype' },
  { key: 'materials', dict: 'material', container: 'materialFilter', label: 'Material' },
  { key: 'shapes', dict: 'shape', container: 'shapeFilter', label: 'Structure shape' },
  { key: 'maintenance', dict: 'maintenance', container: 'maintenanceFilter', label: 'Maintenance' },
  { key: 'watersheds', dict: 'watershed', container: 'watershedFilter', label: 'Watershed' },
];
// Not every dataset records a status.
if (DICT.status) CAT_CONFIG.push({ key: 'statuses', dict: 'status', container: 'statusFilter', label: 'Status' });

const COLOR_MODES = [
  { value: 'year', label: 'Year built' },
  { value: 'width', label: 'Pipe width' },
  { value: 'height', label: 'Pipe height' },
  { value: 'length', label: 'Segment length' },
  { value: 'subtype', label: 'Subtype' },
  { value: 'material', label: 'Material' },
  { value: 'shape', label: 'Structure shape' },
  { value: 'maintenance', label: 'Maintenance' },
  { value: 'watershed', label: 'Watershed' },
];
if (DICT.status) COLOR_MODES.push({ value: 'status', label: 'Status' });

const SORT_OPTIONS = [
  { value: 'year', label: 'Year built' },
  { value: 'dateBuilt', label: 'Date built' },
  { value: 'width', label: 'Pipe width' },
  { value: 'height', label: 'Pipe height' },
  { value: 'length', label: 'Segment length' },
  { value: 'created', label: 'Record created' },
  { value: 'modified', label: 'Last modified' },
  { value: 'id', label: 'Drainage ID' },
  { value: 'oid', label: 'OBJECTID' },
  { value: 'subtype', label: 'Subtype' },
  { value: 'material', label: 'Material' },
  { value: 'shape', label: 'Structure shape' },
  { value: 'watershed', label: 'Watershed' },
  { value: 'maintenance', label: 'Maintenance' },
];

const YEAR_BINS = [
  { max: 1949, label: `${Math.min(META.yearMin, 1949)}–1949`, color: '#0d0887', key: 'y0' },
  { max: 1959, label: '1950–1959', color: '#46039f', key: 'y1' },
  { max: 1969, label: '1960–1969', color: '#7201a8', key: 'y2' },
  { max: 1979, label: '1970–1979', color: '#9c179e', key: 'y3' },
  { max: 1989, label: '1980–1989', color: '#bd3786', key: 'y4' },
  { max: 1999, label: '1990–1999', color: '#d8576b', key: 'y5' },
  { max: 2009, label: '2000–2009', color: '#ed7953', key: 'y6' },
  { max: 2019, label: '2010–2019', color: '#fb9f3a', key: 'y7' },
  { max: Infinity, label: `2020–${Math.max(META.yearMax, 2020)}`, color: '#f0f921', key: 'y8' },
];

const WIDTH_BINS = [
  { max: 11.999, label: '0–11"', color: '#fde725', key: 'w0' },
  { max: 17.999, label: '12–17"', color: '#d9ed56', key: 'w1' },
  { max: 23.999, label: '18–23"', color: '#a8db4c', key: 'w2' },
  { max: 29.999, label: '24–29"', color: '#6ece58', key: 'w3' },
  { max: 35.999, label: '30–35"', color: '#35b779', key: 'w4' },
  { max: 47.999, label: '36–47"', color: '#1f9e89', key: 'w5' },
  { max: 59.999, label: '48–59"', color: '#26828e', key: 'w6' },
  { max: 95.999, label: '60–95"', color: '#31688e', key: 'w7' },
  { max: Infinity, label: '96"+', color: '#482878', key: 'w8' },
];

const HEIGHT_BINS = [
  { max: 11.999, label: '0–11"', color: '#dbeafe', key: 'h0' },
  { max: 17.999, label: '12–17"', color: '#bfdbfe', key: 'h1' },
  { max: 23.999, label: '18–23"', color: '#93c5fd', key: 'h2' },
  { max: 29.999, label: '24–29"', color: '#60a5fa', key: 'h3' },
  { max: 35.999, label: '30–35"', color: '#3b82f6', key: 'h4' },
  { max: 47.999, label: '36–47"', color: '#2563eb', key: 'h5' },
  { max: 59.999, label: '48–59"', color: '#1d4ed8', key: 'h6' },
  { max: 95.999, label: '60–95"', color: '#1e40af', key: 'h7' },
  { max: Infinity, label: '96"+', color: '#172554', key: 'h8' },
];

const LENGTH_BINS = [
  { max: 24.999, label: '<25 ft', color: '#feedde', key: 'l0' },
  { max: 49.999, label: '25–49 ft', color: '#fdbe85', key: 'l1' },
  { max: 99.999, label: '50–99 ft', color: '#fd8d3c', key: 'l2' },
  { max: 199.999, label: '100–199 ft', color: '#e6550d', key: 'l3' },
  { max: 499.999, label: '200–499 ft', color: '#a63603', key: 'l4' },
  { max: Infinity, label: '500+ ft', color: '#7f2704', key: 'l5' },
];

const UNKNOWN_COLOR = '#94a3b8';

const MATERIAL_COLORS = {
  'Reinforced Concrete Pipe (RCP)': '#2563eb',
  'Corrugated Galvanized Metal Pipe (CGMP)': '#f59e0b',
  'Concrete': '#10b981',
  'High-density Polyethylene (HDPE)': '#8b5cf6',
  'PVC': '#ec4899',
  'Cast Iron (CI)': '#ef4444',
  'Ductile Iron (DI)': '#f97316',
  'Steel': '#06b6d4',
  'Clay': '#a16207',
  'Tin': '#64748b',
  'Brick/Concrete': '#84cc16',
  'Brick': '#b91c1c',
  'No Data': UNKNOWN_COLOR,
};

const MATERIAL_SHORT = {
  'Reinforced Concrete Pipe (RCP)': 'RCP',
  'Corrugated Galvanized Metal Pipe (CGMP)': 'CGMP',
  'High-density Polyethylene (HDPE)': 'HDPE',
  'Cast Iron (CI)': 'Cast Iron',
  'Ductile Iron (DI)': 'Ductile Iron',
};

const SUBTYPE_COLORS = {
  'Storm Drain': '#2563eb',
  'Culvert': '#f59e0b',
  'Lateral': '#10b981',
  'Open Channel': '#06b6d4',
  'Bar Ditch': '#a16207',
  'Linear Drain': '#ec4899',
};

const STATUS_COLORS = {
  'Active': '#2563eb',
  'Under Construction': '#f59e0b',
  'Inactive but Still In Place': '#8b5cf6',
  'Decommissioned and Removed': '#dc2626',
};

const SHAPE_COLORS = {
  'Circular': '#2563eb',
  'Rectangular (Box)': '#f59e0b',
  'Pipe-arch': '#8b5cf6',
  'Elliptical': '#10b981',
  'Cone': '#ec4899',
  'No Data': UNKNOWN_COLOR,
};

const MAINTENANCE_COLORS = {
  'Other': '#64748b',
  'TxDOT': '#dc2626',
  'City of Austin': '#2563eb',
};

// Values without a hand-picked colour get one from a spread of hues.
function spreadColor(index) {
  return `hsl(${Math.round((index * 137.508) % 360)}, 65%, 45%)`;
}

const WATERSHED_COLORS = {};
DICT.watershed.forEach((name, i) => {
  WATERSHED_COLORS[name] = spreadColor(i);
});

const CATEGORY_COLORS = {
  subtype: SUBTYPE_COLORS,
  material: MATERIAL_COLORS,
  shape: SHAPE_COLORS,
  maintenance: MAINTENANCE_COLORS,
  watershed: WATERSHED_COLORS,
  status: STATUS_COLORS,
};

const VALUE_COUNTS = {};

// Every segment is identified by its index into the data columns.
let filtered = new Int32Array(0);
let visible = new Uint8Array(COUNT);
let selected = -1;
let map = null;
let applyTimer = 0;
let toastTimer = 0;

/* -------------------------------------------------------------------------- */
/* Small helpers                                                              */
/* -------------------------------------------------------------------------- */

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function $(selector, root) {
  return (root || document).querySelector(selector);
}

function $all(selector, root) {
  return Array.from((root || document).querySelectorAll(selector));
}

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}

function fmtNum(value, digits) {
  if (value == null || value === '' || !Number.isFinite(Number(value))) return '—';
  return Number(value).toLocaleString('en-US', {
    maximumFractionDigits: digits == null ? 0 : digits,
    minimumFractionDigits: 0,
  });
}

function fmtInt(value) {
  return fmtNum(value, 0);
}

function fmtMiles(feet) {
  const miles = Number(feet || 0) / 5280;
  return miles.toLocaleString('en-US', {
    maximumFractionDigits: miles < 10 ? 2 : 1,
    minimumFractionDigits: 0,
  }) + ' mi';
}

function fmtInches(value) {
  return value == null ? '—' : `${fmtNum(value, 1)}"`;
}

function fmtSize(f) {
  const w = f.width;
  const h = f.height;
  if (w != null && h != null) {
    if (f.shape === 'Circular' || w === h) return fmtInches(w);
    return `${fmtNum(w, 1)}" × ${fmtNum(h, 1)}"`;
  }
  if (w != null) return fmtInches(w);
  if (h != null) return fmtInches(h);
  return '—';
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function fmtDate(value) {
  if (!value) return '—';
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/.exec(String(value));
  if (!match) return String(value);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  let out = `${MONTHS[month - 1] || match[2]} ${day}, ${year}`;
  if (match[4] != null) {
    let hour = Number(match[4]);
    const suffix = hour >= 12 ? 'PM' : 'AM';
    hour = hour % 12 || 12;
    out += `, ${hour}:${match[5]} ${suffix}`;
  }
  return out;
}

function materialShort(value) {
  return MATERIAL_SHORT[value] || value || '—';
}

function maintenanceShort(value) {
  return value === 'City of Austin' ? 'City' : (value || '—');
}

function displayCategory(config, value) {
  if (config.dict === 'material') return materialShort(value);
  if (config.dict === 'maintenance') return maintenanceShort(value);
  return value;
}

function categoryColor(mode, value) {
  if (value == null || value === '' || value === 'No Data' || value === '—') return UNKNOWN_COLOR;
  return CATEGORY_COLORS[mode][value] || spreadColor(DICT[mode].indexOf(value) + 3);
}

function csvEscape(value) {
  const text = String(value == null ? '' : value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/* -------------------------------------------------------------------------- */
/* Columns                                                                    */
/* -------------------------------------------------------------------------- */

const CATEGORIES = ['subtype', 'maintenance', 'watershed', 'material', 'shape', 'upNodeType', 'dnNodeType', 'locSource', 'dimSource'];
if (DICT.status) CATEGORIES.push('status');
const NUMBERS = ['oid', 'id', 'width', 'height', 'length', 'year', 'dateBuilt', 'created', 'modified', 'upNode', 'dnNode'];

// Categories hold a dictionary index, or -1. Numbers hold NaN when unknown.
// Dates are seconds since 1970 in Austin wall-clock time.
const COL = { comments: DATA.columns.comments, channelSize: DATA.columns.channelSize };
for (const key of CATEGORIES) COL[key] = Int16Array.from(DATA.columns[key]);
for (const key of NUMBERS) {
  COL[key] = Float64Array.from(DATA.columns[key], (value) => (value == null ? NaN : value));
}

// Vertices of segment i are LINE_START[i] up to LINE_START[i + 1]. Coordinates
// are web-mercator fractions of the world, so drawing only scales and shifts.
const LINE_START = new Uint32Array(COUNT + 1);
for (let i = 0; i < COUNT; i += 1) LINE_START[i + 1] = LINE_START[i] + DATA.counts[i];
const LINE_X = new Float64Array(LINE_START[COUNT]);
const LINE_Y = new Float64Array(LINE_START[COUNT]);

// Bounds as [minX, minY, maxX, maxY], per segment and per block of segments.
// Neighbouring segments share a block because the data is sorted by location.
const BLOCK = 64;
const BLOCKS = Math.ceil(COUNT / BLOCK);
const LINE_BOUNDS = new Float64Array(COUNT * 4);
const BLOCK_BOUNDS = new Float64Array(BLOCKS * 4);

function mercatorX(lon) {
  return (lon + 180) / 360;
}

function mercatorY(lat) {
  const sin = Math.sin((lat * Math.PI) / 180);
  return 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
}

function longitude(x) {
  return x * 360 - 180;
}

function latitude(y) {
  return (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;
}

function growBounds(bounds, at, x0, y0, x1, y1) {
  if (x0 < bounds[at]) bounds[at] = x0;
  if (y0 < bounds[at + 1]) bounds[at + 1] = y0;
  if (x1 > bounds[at + 2]) bounds[at + 2] = x1;
  if (y1 > bounds[at + 3]) bounds[at + 3] = y1;
}

function emptyBounds(bounds) {
  for (let i = 0; i < bounds.length; i += 4) {
    bounds[i] = Infinity;
    bounds[i + 1] = Infinity;
    bounds[i + 2] = -Infinity;
    bounds[i + 3] = -Infinity;
  }
}

function buildGeometry() {
  const { deltas } = DATA;
  let lon = 0;
  let lat = 0;
  emptyBounds(LINE_BOUNDS);
  emptyBounds(BLOCK_BOUNDS);
  for (let i = 0; i < COUNT; i += 1) {
    const at = i * 4;
    for (let v = LINE_START[i]; v < LINE_START[i + 1]; v += 1) {
      lon += deltas[v * 2];
      lat += deltas[v * 2 + 1];
      const x = mercatorX(lon / 1e6);
      const y = mercatorY(lat / 1e6);
      LINE_X[v] = x;
      LINE_Y[v] = y;
      growBounds(LINE_BOUNDS, at, x, y, x, y);
    }
    growBounds(BLOCK_BOUNDS, Math.floor(i / BLOCK) * 4,
      LINE_BOUNDS[at], LINE_BOUNDS[at + 1], LINE_BOUNDS[at + 2], LINE_BOUNDS[at + 3]);
  }

  for (const config of CAT_CONFIG) {
    const column = COL[config.dict];
    const counts = new Uint32Array(DICT[config.dict].length);
    for (let i = 0; i < COUNT; i += 1) if (column[i] >= 0) counts[column[i]] += 1;
    VALUE_COUNTS[config.key] = new Map(DICT[config.dict].map((value, code) => [value, counts[code]]));
  }

  // The parsed JSON is no longer needed; let the browser reclaim it.
  DATA.columns = null;
  DATA.deltas = null;
  DATA.counts = null;
}

/** Calls visit(i) for each shown segment whose bounds touch the given box. */
function eachVisible(minX, minY, maxX, maxY, visit) {
  for (let block = 0; block < BLOCKS; block += 1) {
    const b = block * 4;
    if (BLOCK_BOUNDS[b] > maxX || BLOCK_BOUNDS[b + 2] < minX
      || BLOCK_BOUNDS[b + 1] > maxY || BLOCK_BOUNDS[b + 3] < minY) continue;
    const end = Math.min(COUNT, (block + 1) * BLOCK);
    for (let i = block * BLOCK; i < end; i += 1) {
      const at = i * 4;
      if (visible[i] && LINE_BOUNDS[at] <= maxX && LINE_BOUNDS[at + 2] >= minX
        && LINE_BOUNDS[at + 1] <= maxY && LINE_BOUNDS[at + 3] >= minY) visit(i);
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Reading one segment                                                        */
/* -------------------------------------------------------------------------- */

function dateText(seconds, length) {
  return Number.isNaN(seconds) ? null : new Date(seconds * 1000).toISOString().slice(0, length).replace('T', ' ');
}

/** The attributes of one segment as a plain object, for the table and details. */
function readFeature(i) {
  const number = (key) => (Number.isNaN(COL[key][i]) ? null : COL[key][i]);
  const category = (key) => DICT[key][COL[key][i]] || '—';
  const first = LINE_START[i];
  const last = LINE_START[i + 1] - 1;
  return {
    index: i,
    oid: COL.oid[i],
    id: COL.id[i],
    subtype: category('subtype'),
    maintenance: category('maintenance'),
    watershed: category('watershed'),
    material: category('material'),
    shape: category('shape'),
    width: number('width'),
    height: number('height'),
    length: number('length'),
    year: number('year'),
    dateBuilt: dateText(COL.dateBuilt[i], 10),
    created: dateText(COL.created[i], 19),
    modified: dateText(COL.modified[i], 19),
    upNode: number('upNode'),
    dnNode: number('dnNode'),
    upNodeType: category('upNodeType'),
    dnNodeType: category('dnNodeType'),
    locSource: category('locSource'),
    dimSource: category('dimSource'),
    comments: COL.comments[i],
    status: DICT.status ? category('status') : null,
    channelSize: COL.channelSize[i],
    startLon: longitude(LINE_X[first]),
    startLat: latitude(LINE_Y[first]),
    endLon: longitude(LINE_X[last]),
    endLat: latitude(LINE_Y[last]),
  };
}

/* -------------------------------------------------------------------------- */
/* State                                                                      */
/* -------------------------------------------------------------------------- */

function defaultState() {
  return {
    search: '',
    subtypes: new Set(DICT.subtype),
    materials: new Set(DICT.material),
    shapes: new Set(DICT.shape),
    maintenance: new Set(DICT.maintenance),
    watersheds: new Set(DICT.watershed),
    statuses: new Set(DICT.status),
    yearMin: META.yearMin,
    yearMax: META.yearMax,
    yearUnknown: false,
    widthMin: 0,
    widthMax: META.widthMax,
    widthUnknown: false,
    heightMin: 0,
    heightMax: META.heightMax,
    heightUnknown: false,
    lengthMin: 0,
    lengthMax: Math.ceil(META.maxLengthFt),
    createdFrom: '',
    createdTo: '',
    modifiedFrom: '',
    modifiedTo: '',
    commentsOnly: false,
    colorBy: 'year',
    sortKey: 'year',
    sortDir: 'desc',
    page: 1,
    pageSize: 50,
  };
}

const state = defaultState();

function resetStateValues() {
  const fresh = defaultState();
  state.search = fresh.search;
  state.subtypes = fresh.subtypes;
  state.materials = fresh.materials;
  state.shapes = fresh.shapes;
  state.maintenance = fresh.maintenance;
  state.watersheds = fresh.watersheds;
  state.statuses = fresh.statuses;
  state.yearMin = fresh.yearMin;
  state.yearMax = fresh.yearMax;
  state.yearUnknown = fresh.yearUnknown;
  state.widthMin = fresh.widthMin;
  state.widthMax = fresh.widthMax;
  state.widthUnknown = fresh.widthUnknown;
  state.heightMin = fresh.heightMin;
  state.heightMax = fresh.heightMax;
  state.heightUnknown = fresh.heightUnknown;
  state.lengthMin = fresh.lengthMin;
  state.lengthMax = fresh.lengthMax;
  state.createdFrom = fresh.createdFrom;
  state.createdTo = fresh.createdTo;
  state.modifiedFrom = fresh.modifiedFrom;
  state.modifiedTo = fresh.modifiedTo;
  state.commentsOnly = fresh.commentsOnly;
  state.sortKey = fresh.sortKey;
  state.sortDir = fresh.sortDir;
  state.page = 1;
}

/* -------------------------------------------------------------------------- */
/* Filtering and sorting                                                      */
/* -------------------------------------------------------------------------- */

/** A test for one search word: true when any attribute contains it. */
function searchTest(term) {
  const matches = CATEGORIES.map((key) => ({
    column: COL[key],
    hit: DICT[key].map((value) => value.toLowerCase().includes(term)),
  })).filter((entry) => entry.hit.includes(true));
  // Only digits and dashes can match a number or a date, so words skip those.
  const numeric = /^[\d.-]+$/.test(term);

  return (i) => {
    for (const { column, hit } of matches) if (column[i] >= 0 && hit[column[i]]) return true;
    if (numeric) {
      for (const key of ['id', 'oid', 'upNode', 'dnNode', 'year']) {
        if (String(COL[key][i]).includes(term)) return true;
      }
      const built = dateText(COL.dateBuilt[i], 10);
      if (built && built.includes(term)) return true;
    }
    const comments = COL.comments[i];
    return Boolean(comments) && comments.toLowerCase().includes(term);
  };
}

function rangeTest(key, min, max, keepUnknown) {
  const column = COL[key];
  return (i) => (Number.isNaN(column[i]) ? keepUnknown : column[i] >= min && column[i] <= max);
}

function dayStart(text) {
  return Date.parse(`${text}T00:00:00Z`) / 1000;
}

/** Tests for the filters that are switched on, cheapest first. */
function activeTests() {
  const tests = [];
  for (const { key, dict } of CAT_CONFIG) {
    if (state[key].size === DICT[dict].length) continue;
    const column = COL[dict];
    const allowed = DICT[dict].map((value) => state[key].has(value));
    tests.push((i) => column[i] >= 0 && allowed[column[i]]);
  }
  if (state.yearMin > META.yearMin || state.yearMax < META.yearMax) {
    tests.push(rangeTest('year', state.yearMin, state.yearMax, state.yearUnknown));
  }
  if (state.widthMin > 0 || state.widthMax < META.widthMax) {
    tests.push(rangeTest('width', state.widthMin, state.widthMax, state.widthUnknown));
  }
  if (state.heightMin > 0 || state.heightMax < META.heightMax) {
    tests.push(rangeTest('height', state.heightMin, state.heightMax, state.heightUnknown));
  }
  if (state.lengthMin > 0 || state.lengthMax < Math.ceil(META.maxLengthFt)) {
    tests.push(rangeTest('length', state.lengthMin, state.lengthMax, false));
  }
  for (const key of ['created', 'modified']) {
    const from = state[`${key}From`];
    const to = state[`${key}To`];
    if (!from && !to) continue;
    const min = from ? dayStart(from) : -Infinity;
    const max = to ? dayStart(to) + 86399 : Infinity;
    tests.push(rangeTest(key, min, max, false));
  }
  if (state.commentsOnly) tests.push((i) => Boolean(COL.comments[i]));
  for (const term of state.search.toLowerCase().split(/\s+/).filter(Boolean)) tests.push(searchTest(term));
  return tests;
}

const sortedOrders = new Map();

/** All segments in the current sort order. Each order is worked out once. */
function sortedOrder() {
  const cacheKey = `${state.sortKey} ${state.sortDir}`;
  let order = sortedOrders.get(cacheKey);
  if (order) return order;

  let values = COL[state.sortKey];
  if (DICT[state.sortKey]) {
    // Rank the few distinct names once instead of comparing text per segment.
    const names = DICT[state.sortKey];
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
    const rank = new Float64Array(names.length);
    names.map((name, code) => code)
      .sort((a, b) => collator.compare(names[a], names[b]))
      .forEach((code, position) => { rank[code] = position; });
    values = Float64Array.from(values, (code) => (code < 0 ? NaN : rank[code]));
  }

  const direction = state.sortDir === 'asc' ? 1 : -1;
  const ids = COL.id;
  const keys = Float64Array.from(values, (value) => (Number.isNaN(value) ? Infinity : value * direction));
  order = Int32Array.from({ length: COUNT }, (_, i) => i);
  order.sort((a, b) => {
    if (keys[a] < keys[b]) return -1;
    if (keys[a] > keys[b]) return 1;
    return ids[a] - ids[b];
  });
  sortedOrders.set(cacheKey, order);
  return order;
}

function sortFiltered() {
  filtered = sortedOrder().filter((i) => visible[i]);
}

function applyFilters() {
  const tests = activeTests();
  for (let i = 0; i < COUNT; i += 1) {
    let keep = 1;
    for (let t = 0; t < tests.length; t += 1) {
      if (!tests[t](i)) {
        keep = 0;
        break;
      }
    }
    visible[i] = keep;
  }
  sortFiltered();

  if (selected >= 0 && !visible[selected]) selected = -1;
  state.page = 1;

  updateStats();
  renderTable();
  updateLegend();
  updateQuickChips();
  updateDetail();
  syncSelection();
  redrawPipes();
}

function resortAndRender() {
  sortFiltered();
  state.page = 1;
  updateSortUI();
  renderTable();
}

function defaultSortDir(key) {
  return ['year', 'dateBuilt', 'width', 'height', 'length', 'created', 'modified'].includes(key) ? 'desc' : 'asc';
}

/* -------------------------------------------------------------------------- */
/* Map colours and legend                                                     */
/* -------------------------------------------------------------------------- */

const COLOR_BINS = { year: YEAR_BINS, width: WIDTH_BINS, height: HEIGHT_BINS, length: LENGTH_BINS };
const colorings = new Map();

/**
 * How the current "color by" choice paints the map: the legend entries, and
 * for every segment the position of its entry.
 */
function currentColoring() {
  const mode = state.colorBy;
  let coloring = colorings.get(mode);
  if (coloring) return coloring;

  const bins = COLOR_BINS[mode];
  const entries = bins
    ? bins.map(({ label, color }) => ({ label, color }))
    : DICT[mode].map((value) => ({
      label: displayCategory({ dict: mode }, value),
      color: categoryColor(mode, value),
      unknown: value === 'No Data',
    }));
  const unknown = entries.length;
  entries.push({ label: 'Unknown', color: UNKNOWN_COLOR, unknown: true });

  const column = COL[mode];
  const codes = new Uint16Array(COUNT);
  for (let i = 0; i < COUNT; i += 1) {
    const value = column[i];
    if (bins) codes[i] = Number.isNaN(value) ? unknown : bins.findIndex((bin) => value <= bin.max);
    else codes[i] = value < 0 ? unknown : value;
  }
  coloring = { entries, codes, binned: Boolean(bins) };
  colorings.set(mode, coloring);
  return coloring;
}

function legendItems() {
  const { entries, codes, binned } = currentColoring();
  const counts = new Uint32Array(entries.length);
  for (let i = 0; i < COUNT; i += 1) if (visible[i]) counts[codes[i]] += 1;
  const items = entries
    .map((entry, code) => ({ ...entry, count: counts[code] }))
    .filter((item) => item.count > 0 || (binned && !item.unknown));
  if (!binned) {
    items.sort((a, b) => Number(Boolean(a.unknown)) - Number(Boolean(b.unknown))
      || b.count - a.count || a.label.localeCompare(b.label));
  }
  return items;
}

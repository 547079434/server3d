import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const RACK_WIDTH = 0.65;
const RACK_DEPTH = 1.05;
const U_HEIGHT = 0.04445;
const BASE = 0.12;
const CAP = 0.07;
const FACE_Z = RACK_DEPTH / 2 - 0.08;
const ROOM_ANGLE = new THREE.Vector3(0.89, 1.02, 1.5);
const RACK_ANGLE = new THREE.Vector3(0.58, 0.32, 1.55);
const TOP_ANGLE = new THREE.Vector3(0, 1, 0.0001);
const STATUS_COLORS = { online: 0x43dfb2, warning: 0xffb75b, critical: 0xff5675, other: 0x8193b0 };
const STATUS_RANK = { other: 0, online: 1, warning: 2, critical: 3 };
const FACILITY_STATUS = { normal: 'online', warning: 'warning', critical: 'critical', offline: 'other', unknown: 'other' };
const SELECT_COLOR = 0x59deff;
const EXTRACTION = 0.66;
const MAX_CANVAS_PIXELS = 3_000_000;
const LABEL_DENSITY = 2;
const LABEL_FONT = 'system-ui, "Microsoft YaHei", "PingFang SC", sans-serif';
const SCENE_LAYERS = new Set(['overview', 'thermal', 'alarms']);
const THERMAL_COLORS = [
  { maximum: 24, color: '47, 198, 255' },
  { maximum: 28, color: '72, 232, 173' },
  { maximum: 32, color: '255, 185, 72' },
  { maximum: Infinity, color: '255, 88, 113' },
];

function transition(from, to, start, duration) {
  return { from, to, start, duration };
}

function transitionValue({ from, to, start, duration }, time) {
  const progress = duration > 0 ? THREE.MathUtils.clamp((time - start) / duration, 0, 1) : 1;
  return THREE.MathUtils.lerp(from, to, 1 - (1 - progress) ** 3);
}

function textureFromCanvas(width, height, paint) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  paint(canvas.getContext('2d'));
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

function labelTexture(width, height, paint) {
  const map = textureFromCanvas(width * LABEL_DENSITY, height * LABEL_DENSITY, (ctx) => {
    ctx.scale(LABEL_DENSITY, LABEL_DENSITY);
    paint?.(ctx);
  });
  map.minFilter = THREE.LinearMipmapNearestFilter;
  map.anisotropy = 1;
  return map;
}

function fitText(context, value, width) {
  const text = String(value);
  if (context.measureText(text).width <= width) return text;
  let prefix = '';
  for (const letter of text) {
    if (context.measureText(`${prefix}${letter}…`).width > width) break;
    prefix += letter;
  }
  return `${prefix}…`;
}

function surface(color, roughness = 0.82) {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness: 0.06 });
}

function box(parent, material, width, height, depth, x = 0, y = 0, z = 0) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), material);
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}

function plane(parent, material, width, height, x, y, z) {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), material);
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}

function corners(minX, minY, minZ, maxX, maxY, maxZ) {
  const points = [];
  for (const x of [minX, maxX]) {
    for (const y of [minY, maxY]) {
      for (const z of [minZ, maxZ]) points.push(new THREE.Vector3(x, y, z));
    }
  }
  return points;
}

function disposeGroup(group) {
  const geometries = new Set();
  const materials = new Set();
  const textures = new Set();
  group.traverse((object) => {
    if (object.geometry) geometries.add(object.geometry);
    if (object.material) materials.add(object.material);
  });
  for (const material of materials) {
    if (material.map) textures.add(material.map);
    material.dispose();
  }
  for (const geometry of geometries) geometry.dispose();
  for (const texture of textures) texture.dispose();
}

function floorTexture(width, depth) {
  const tile = 0.55;
  const pixels = Math.min(160, 2048 / Math.max(width, depth));
  return textureFromCanvas(Math.ceil(width * pixels), Math.ceil(depth * pixels), (ctx) => {
    const colors = ['#182942', '#1b2d48', '#1b2c44', '#1d304a', '#192c46'];
    const cell = tile * pixels;
    const { width: w, height: h } = ctx.canvas;
    ctx.fillStyle = '#3a5572';
    ctx.fillRect(0, 0, w, h);
    const grout = Math.max(1.15, pixels * 0.013);
    for (let row = 0; row * cell < h; row += 1) {
      for (let column = 0; column * cell < w; column += 1) {
        ctx.fillStyle = colors[(row * 13 + column * 17 + row * column) % colors.length];
        ctx.fillRect(column * cell, row * cell, cell - grout, cell - grout);
      }
    }
    ctx.strokeStyle = '#376888';
    ctx.lineWidth = Math.max(pixels * 0.026, 2);
    const inset = pixels * 0.15;
    ctx.strokeRect(inset, inset, w - inset * 2, h - inset * 2);
    ctx.strokeStyle = '#285271';
    ctx.lineWidth = Math.max(pixels * 0.012, 1);
    ctx.setLineDash([pixels * 0.08, pixels * 0.1]);
    ctx.strokeRect(inset * 1.65, inset * 1.65, w - inset * 3.3, h - inset * 3.3);
    ctx.setLineDash([]);

    // Service lights are part of the floor plan and stay just inside the cutaway perimeter.
    const lane = pixels * 0.32;
    const dash = Math.max(3, pixels * 0.19);
    const spacing = pixels * 0.69;
    ctx.fillStyle = '#4193b0';
    for (let x = lane * 2; x < w - lane * 2; x += spacing) {
      ctx.fillRect(x, lane, dash, Math.max(1, pixels * 0.014));
      ctx.fillRect(x, h - lane, dash, Math.max(1, pixels * 0.014));
    }
    for (let y = lane * 2; y < h - lane * 2; y += spacing) {
      ctx.fillRect(lane, y, Math.max(1, pixels * 0.014), dash);
      ctx.fillRect(w - lane, y, Math.max(1, pixels * 0.014), dash);
    }
  });
}

function createThermalLayer(parent, room) {
  const pixels = Math.min(95, 1536 / Math.max(room.width, room.depth));
  const map = textureFromCanvas(Math.ceil(room.width * pixels), Math.ceil(room.depth * pixels), () => {});
  const material = new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, toneMapped: false });
  const layer = plane(parent, material, room.width, room.depth, 0, 0.009, 0);
  layer.rotation.x = -Math.PI / 2;
  layer.renderOrder = 1;
  layer.visible = false;
  return layer;
}

function paintThermalLayer(map, room, stations) {
  const { width, height } = map.image;
  const context = map.image.getContext('2d');
  context.clearRect(0, 0, width, height);
  const scaleX = width / room.width;
  const scaleZ = height / room.depth;
  const radius = THREE.MathUtils.clamp(Math.min(room.width, room.depth) * 0.29, 0.52, 2.25);
  context.save();
  context.scale(scaleX, scaleZ);
  for (const { x, z, temperature } of stations) {
    const px = x + room.width / 2;
    const pz = z + room.depth / 2;
    const { color } = THERMAL_COLORS.find(({ maximum }) => temperature < maximum);
    const field = context.createRadialGradient(px, pz, 0, px, pz, radius);
    field.addColorStop(0, `rgba(${color}, 0.84)`);
    field.addColorStop(0.24, `rgba(${color}, 0.62)`);
    field.addColorStop(0.59, `rgba(${color}, 0.30)`);
    field.addColorStop(1, `rgba(${color}, 0)`);
    context.fillStyle = field;
    context.fillRect(px - radius, pz - radius, radius * 2, radius * 2);
    context.strokeStyle = `rgba(${color}, 0.49)`;
    context.lineWidth = 0.012;
    for (const distance of [0.34, 0.63]) {
      context.beginPath();
      context.arc(px, pz, radius * distance, 0, Math.PI * 2);
      context.stroke();
    }
  }
  context.restore();
  map.needsUpdate = true;
}

function alarmFootprint(parent, width, depth, height) {
  const group = new THREE.Group();
  const material = new THREE.MeshBasicMaterial({ color: STATUS_COLORS.warning, transparent: true, opacity: 0.82, depthWrite: false });
  const rim = new THREE.Mesh(new THREE.RingGeometry(0.915, 0.96, 48), material);
  rim.rotation.x = -Math.PI / 2;
  rim.position.y = 0.017;
  rim.scale.set(width / 2, depth / 2, 1);
  rim.renderOrder = 2;
  group.add(rim);
  const inset = new THREE.Mesh(new THREE.RingGeometry(0.76, 0.79, 48), material);
  inset.rotation.x = rim.rotation.x;
  inset.position.y = 0.018;
  inset.scale.copy(rim.scale);
  inset.renderOrder = 2;
  group.add(inset);
  const filled = new THREE.MeshBasicMaterial({ color: STATUS_COLORS.warning, transparent: true, opacity: 0.18, depthWrite: false });
  const wash = new THREE.Mesh(new THREE.CircleGeometry(0.92, 48), filled);
  wash.rotation.x = rim.rotation.x;
  wash.position.y = 0.015;
  wash.scale.copy(rim.scale);
  wash.renderOrder = 2;
  group.add(wash);
  const outline = frame(group, material, Math.max(0.14, width - 0.66), Math.max(0.11, depth - 0.58),
    0, height + 0.012, 0, 0.014);
  outline.rotation.x = -Math.PI / 2;
  for (const mesh of outline.children) mesh.renderOrder = 2;
  group.visible = false;
  parent.add(group);
  return { group, material, filled };
}

function drawRoom(parent, room) {
  const { width, depth } = room;
  const lowerBase = surface(0x111a2c);
  const raisedBase = surface(0x243451);
  const wall = surface(0x253653);
  const wallCap = surface(0x4d6481);
  const trim = surface(0x111b31);
  const edgeLight = new THREE.MeshBasicMaterial({ color: 0x2694b6 });
  const wallLight = new THREE.MeshBasicMaterial({ color: 0x43c7e8 });
  const outerLight = new THREE.MeshBasicMaterial({ color: 0x245571 });

  box(parent, lowerBase, width + 0.18, 0.11, depth + 0.18, 0, -0.24);
  box(parent, raisedBase, width + 0.08, 0.19, depth + 0.08, 0, -0.102);
  for (const side of [-1, 1]) {
    box(parent, edgeLight, width + 0.083, 0.015, 0.012, 0, -0.085, side * (depth / 2 + 0.044));
    box(parent, edgeLight, 0.012, 0.015, depth + 0.083, side * (width / 2 + 0.044), -0.085, 0);
    box(parent, outerLight, width + 0.18, 0.011, 0.012, 0, -0.215, side * (depth / 2 + 0.093));
    box(parent, outerLight, 0.012, 0.011, depth + 0.18, side * (width / 2 + 0.093), -0.215, 0);
    for (const end of [-1, 1]) {
      box(parent, wallLight, 0.26, 0.02, 0.014, end * (width / 2 - 0.21), -0.085, side * (depth / 2 + 0.049));
      box(parent, wallLight, 0.014, 0.02, 0.26, side * (width / 2 + 0.049), -0.085, end * (depth / 2 - 0.21));
    }
  }
  const tiles = plane(parent, new THREE.MeshStandardMaterial({ map: floorTexture(width, depth) }), width, depth, 0, 0.001, 0);
  tiles.rotation.x = -Math.PI / 2;

  const wallHeight = 1.18;
  const wallThickness = 0.11;
  box(parent, wall, width + wallThickness, wallHeight, wallThickness, 0, wallHeight / 2, -depth / 2 - 0.045);
  box(parent, wall, wallThickness, wallHeight, depth, -width / 2 - 0.045, wallHeight / 2, 0);
  box(parent, wallCap, width + 0.13, 0.055, 0.14, 0, wallHeight + 0.027, -depth / 2 - 0.045);
  box(parent, wallCap, 0.14, 0.055, depth + 0.02, -width / 2 - 0.045, wallHeight + 0.027, 0);
  box(parent, trim, width, 0.085, 0.035, 0, 0.047, -depth / 2 + 0.015);
  box(parent, trim, 0.035, 0.085, depth, -width / 2 + 0.015, 0.047, 0);
  box(parent, edgeLight, width, 0.013, 0.012, 0, 0.105, -depth / 2 + 0.025);
  box(parent, edgeLight, 0.012, 0.013, depth, -width / 2 + 0.025, 0.105, 0);

  const panel = surface(0x2f425f);
  const panelInset = surface(0x243750);
  const sectionsX = Math.ceil(width / 1.3);
  const sectionsZ = Math.ceil(depth / 1.3);
  const pitchX = width / sectionsX;
  const pitchZ = depth / sectionsZ;
  for (let index = 0; index < sectionsX; index += 1) {
    const x = -width / 2 + pitchX * (index + 0.5);
    box(parent, panel, pitchX - 0.035, 0.67, 0.023, x, 0.67, -depth / 2 + 0.014);
    box(parent, panelInset, pitchX - 0.17, 0.54, 0.014, x, 0.64, -depth / 2 + 0.03);
    if (index % 2 === 0) box(parent, wallLight, 0.34, 0.013, 0.009, x, 0.96, -depth / 2 + 0.037);
  }
  for (let index = 0; index < sectionsZ; index += 1) {
    const z = -depth / 2 + pitchZ * (index + 0.5);
    box(parent, panel, 0.023, 0.67, pitchZ - 0.035, -width / 2 + 0.014, 0.67, z);
    box(parent, panelInset, 0.014, 0.54, pitchZ - 0.17, -width / 2 + 0.03, 0.64, z);
    if (index % 2 === 0) box(parent, wallLight, 0.009, 0.013, 0.34, -width / 2 + 0.037, 0.96, z);
  }
}

function makeRackMaterials(detail) {
  const shadowTexture = textureFromCanvas(128, 128, (ctx) => {
    const gradient = ctx.createRadialGradient(64, 64, 15, 64, 64, 63);
    gradient.addColorStop(0, 'rgba(2, 7, 18, .72)');
    gradient.addColorStop(1, 'rgba(2, 7, 18, 0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 128, 128);
  });
  return {
    shell: surface(0x354963, 0.61),
    steel: surface(0x4b6684, 0.58),
    edge: surface(0x7b96b1, 0.57),
    seam: surface(0x111c31),
    rail: surface(0x7797b5),
    glass: new THREE.MeshBasicMaterial({ color: 0x71c8ff, transparent: true, opacity: detail ? 0.11 : 0.065, depthWrite: false, side: THREE.DoubleSide }),
    highlight: new THREE.MeshBasicMaterial({ color: SELECT_COLOR, transparent: true, opacity: 0.96, depthWrite: false, visible: false }),
    slotHighlight: new THREE.MeshBasicMaterial({ color: SELECT_COLOR, transparent: true, opacity: 0.7, depthWrite: false }),
    shadow: new THREE.MeshBasicMaterial({ map: shadowTexture, transparent: true, depthWrite: false }),
    hit: new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide }),
  };
}

function sceneLabel(parent, name, suffix, height) {
  const map = labelTexture(256, 72, (ctx) => {
    ctx.fillStyle = '#101c30';
    ctx.strokeStyle = '#7399b6';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(4, 8, 248, 56, 15);
    ctx.fill();
    ctx.stroke();
    ctx.font = `700 29px ${LABEL_FONT}`;
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ecf5ff';
    ctx.fillText(fitText(ctx, name, suffix ? 156 : 215), 17, 37);
    ctx.font = `650 20px ${LABEL_FONT}`;
    ctx.fillStyle = '#bed6ec';
    ctx.textAlign = 'right';
    if (suffix) ctx.fillText(suffix, 237, 37);
  });
  const label = new THREE.Sprite(new THREE.SpriteMaterial({ map, depthWrite: false, toneMapped: false }));
  label.renderOrder = 3;
  label.position.set(0, height + 0.19, 0.1);
  label.scale.set(1.36, 0.3825, 1);
  parent.add(label);
  return label;
}

function facilityLabel(parent, height) {
  const map = labelTexture(320, 105);
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map, depthWrite: false, toneMapped: false }));
  sprite.renderOrder = 3;
  sprite.position.set(0, height + 0.24, 0.06);
  sprite.scale.set(1.75, 0.574, 1);
  parent.add(sprite);
  return sprite;
}

function refreshFacilityLabel(sprite, facility, color) {
  const map = sprite.material.map;
  const ctx = map.image.getContext('2d');
  ctx.clearRect(0, 0, 320, 105);
  ctx.fillStyle = '#0a1d30';
  ctx.strokeStyle = '#589bb0';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(4, 5, 312, 94, 13);
  ctx.fill();
  ctx.stroke();
  ctx.textBaseline = 'middle';
  ctx.font = `700 29px ${LABEL_FONT}`;
  ctx.fillStyle = '#edf5ff';
  ctx.fillText(fitText(ctx, facility.name, 274), 19, 30);
  ctx.fillStyle = new THREE.Color(STATUS_COLORS[color]).getStyle();
  ctx.beginPath();
  ctx.arc(25, 72, 5, 0, Math.PI * 2);
  ctx.fill();
  ctx.font = '700 27px monospace';
  const temp = Number.isFinite(facility.temperature) ? `${facility.temperature.toFixed(1)}°C` : '—°C';
  const humidity = Number.isFinite(facility.humidity) ? `${facility.humidity.toFixed(1)}%RH` : '—%RH';
  if (facility.status === 'offline' || facility.status === 'unknown') {
    ctx.font = `700 26px ${LABEL_FONT}`;
    ctx.fillText(facility.status === 'offline' ? '离线' : '暂无读数', 42, 72);
  } else {
    ctx.fillText(`${temp}  ${humidity}`, 42, 72, 259);
  }
  map.needsUpdate = true;
}

function uScale(parent, units) {
  const map = textureFromCanvas(104, units * 31, (ctx) => {
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.font = '700 24px monospace';
    for (let row = 0; row < units; row += 1) {
      const unit = units - row;
      ctx.fillStyle = '#c6d9ed';
      ctx.fillRect(0, row * 31 + 15, 17, 2);
      if (unit !== units && unit !== 1 && unit % 5 !== 0) continue;
      ctx.fillStyle = '#eef6ff';
      ctx.fillText(`U${String(unit).padStart(2, '0')}`, 61, row * 31 + 15);
    }
  });
  plane(parent, new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false }), 0.101, units * U_HEIGHT,
    RACK_WIDTH / 2 + 0.065, BASE + units * U_HEIGHT / 2, FACE_Z + 0.025);
}

function drawDoor(rack, materials, height, detail) {
  const pivot = new THREE.Group();
  pivot.position.set(-RACK_WIDTH / 2 + 0.026, 0, RACK_DEPTH / 2 + 0.002);
  rack.add(pivot);
  const width = RACK_WIDTH - 0.052;
  const span = height - 0.16;
  const center = height / 2 + 0.025;
  const upright = 0.038;
  box(pivot, materials.steel, upright, span, 0.033, upright / 2, center);
  box(pivot, materials.steel, upright, span, 0.033, width - upright / 2, center);
  box(pivot, materials.steel, width, 0.045, 0.031, width / 2, center - span / 2 + 0.023);
  box(pivot, materials.steel, width, 0.045, 0.031, width / 2, center + span / 2 - 0.023);
  box(pivot, materials.glass, width - 0.075, span - 0.09, 0.004, width / 2, center);
  box(pivot, materials.edge, 0.016, Math.min(0.145, span * 0.55), 0.028, width - 0.05, center, 0.025);
  if (detail) {
    const hit = box(pivot, materials.hit, width, span, 0.031, width / 2, center);
    hit.userData.target = { kind: 'door' };
    hit.userData.interactive = true;
  }
  return pivot;
}

function faceplateTexture(device, type, detail) {
  const height = Math.min(device.heightU, 10) * 40;
  return textureFromCanvas(512, height, (ctx) => {
    const color = new THREE.Color(type?.color ?? 0x527da8).getStyle();
    ctx.fillStyle = '#1a293b';
    ctx.fillRect(0, 0, 512, height);
    ctx.fillStyle = '#26394e';
    ctx.fillRect(16, 3, 480, height - 6);
    ctx.fillStyle = color;
    ctx.fillRect(15, 3, 6, height - 6);
    ctx.fillStyle = '#7c8fa3';
    for (const x of [8, 501]) {
      ctx.beginPath();
      ctx.arc(x, height / 2, 3, 0, Math.PI * 2);
      ctx.fill();
    }

    if (device.typeId === 'network' || device.typeId === 'patch') {
      for (let index = 0; index < 24; index += 1) {
        const x = 31 + index * 18;
        ctx.strokeStyle = '#697f92';
        ctx.fillStyle = '#101b29';
        ctx.fillRect(x, height - 17, 13, 10);
        ctx.strokeRect(x + 0.5, height - 16.5, 12, 9);
        ctx.fillStyle = index % 3 === 0 && device.typeId === 'network' ? '#52768b' : '#2c4259';
        ctx.fillRect(x + 1, height - 11, 11, 3);
      }
    } else {
      const drives = device.typeId === 'storage' ? 12 : device.typeId === 'power' ? 4 : 8;
      const pitch = 432 / drives;
      const panelTop = detail ? 23 : 9;
      ctx.fillStyle = '#101b29';
      for (let index = 0; index < drives; index += 1) {
        ctx.fillRect(30 + index * pitch, panelTop, pitch - 5, height - panelTop - 7);
      }
      ctx.fillStyle = '#3e566d';
      for (let index = 0; index < drives; index += 1) {
        const handleWidth = Math.min(pitch - 10, 38);
        ctx.fillRect(34 + index * pitch, height - 11, handleWidth, 2);
      }
    }
    if (detail) {
      ctx.font = '600 14px system-ui, sans-serif';
      ctx.fillStyle = '#e1eaf5';
      ctx.fillText(fitText(ctx, device.name, 420), 30, 16);
    }
  });
}

function frame(parent, material, width, height, x, y, z, size = 0.009) {
  const group = new THREE.Group();
  group.position.set(x, y, z);
  parent.add(group);
  box(group, material, width, size, size, 0, height / 2);
  box(group, material, width, size, size, 0, -height / 2);
  box(group, material, size, height, size, -width / 2);
  box(group, material, size, height, size, width / 2);
  return group;
}

const FACILITY_SHAPES = {
  sensor: { width: 0.36, height: 1.18, depth: 0.36 },
  cooling: { width: 0.72, height: 1.75, depth: 0.57 },
  power: { width: 0.63, height: 1.43, depth: 0.58 },
};

function facilityMaterials() {
  return {
    frame: surface(0x607994, 0.53),
    body: surface(0x324864, 0.58),
    bezel: surface(0x101d31),
    trim: surface(0x829bb8, 0.5),
    fan: surface(0x537695, 0.65),
    hit: new THREE.MeshBasicMaterial({ visible: false }),
    selected: new THREE.MeshBasicMaterial({ color: SELECT_COLOR }),
  };
}

function drawFacilityScreen(group, width, height, x, y, z) {
  const screenMap = textureFromCanvas(256, 106, () => {});
  plane(group, new THREE.MeshBasicMaterial({ map: screenMap, toneMapped: false }), width, height, x, y, z);
  return screenMap;
}

function refreshFacilityScreen(texture, facility, color) {
  const ctx = texture.image.getContext('2d');
  const { width, height } = texture.image;
  const temperature = Number.isFinite(facility.temperature) ? `${facility.temperature.toFixed(1)}°C` : '— °C';
  const humidity = Number.isFinite(facility.humidity) ? `${Math.round(facility.humidity)}%` : '— %';
  ctx.fillStyle = '#091722';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = new THREE.Color(STATUS_COLORS[color]).getStyle();
  ctx.fillRect(0, 0, 8, height);
  ctx.font = 'bold 33px monospace';
  ctx.textBaseline = 'middle';
  ctx.fillText(temperature, 21, 28);
  ctx.fillText(humidity, 21, 77);
  ctx.fillStyle = '#6f97a8';
  ctx.font = 'bold 22px monospace';
  ctx.fillText('RH', 165, 77);
  texture.needsUpdate = true;
}

function drawSensor(group, mat, status) {
  box(group, mat.bezel, 0.27, 0.09, 0.27, 0, 0.045);
  box(group, mat.trim, 0.07, 0.94, 0.07, 0, 0.53);
  box(group, mat.frame, 0.255, 0.265, 0.16, 0, 1.026);
  box(group, mat.bezel, 0.232, 0.224, 0.04, 0, 1.027, 0.078);
  box(group, status, 0.024, 0.024, 0.009, 0.075, 1.112, 0.103);
  return drawFacilityScreen(group, 0.193, 0.113, 0, 1.013, 0.104);
}

function drawCooling(group, mat, status) {
  const { width, height, depth } = FACILITY_SHAPES.cooling;
  box(group, mat.bezel, width - 0.05, 0.075, depth - 0.05, 0, 0.05);
  box(group, mat.body, width, height - 0.08, depth, 0, height / 2 + 0.038);
  box(group, mat.frame, width - 0.03, height - 0.16, 0.055, 0, height / 2 + 0.02, depth / 2);
  box(group, mat.bezel, 0.51, 0.98, 0.018, 0, 0.65, 0.318);
  for (const y of [0.43, 0.86]) {
    const rim = new THREE.Mesh(new THREE.RingGeometry(0.14, 0.185, 25), mat.trim);
    rim.position.set(0, y, 0.333);
    group.add(rim);
    for (let blade = 0; blade < 5; blade += 1) {
      const angle = blade * 2 * Math.PI / 5;
      const vane = box(group, mat.fan, 0.064, 0.122, 0.017, Math.sin(angle) * 0.083, y + Math.cos(angle) * 0.083, 0.336);
      vane.rotation.z = -angle + 0.45;
    }
    const hub = new THREE.Mesh(new THREE.CircleGeometry(0.057, 16), status);
    hub.position.set(0, y, 0.353);
    group.add(hub);
  }
  box(group, mat.bezel, 0.36, 0.18, 0.018, 0, 1.395, 0.318);
  return drawFacilityScreen(group, 0.287, 0.132, 0, 1.395, 0.329);
}

function drawPower(group, mat, status) {
  const { width, height, depth } = FACILITY_SHAPES.power;
  box(group, mat.bezel, width - 0.035, 0.07, depth - 0.032, 0, 0.052);
  box(group, mat.body, width, height - 0.07, depth, 0, height / 2 + 0.034);
  box(group, mat.frame, width - 0.042, height - 0.17, 0.048, 0, height / 2, depth / 2);
  for (let row = 0; row < 5; row += 1) {
    box(group, mat.bezel, 0.486, 0.1, 0.03, 0, 0.23 + row * 0.139, 0.32);
    box(group, status, 0.027, 0.012, 0.008, 0.177, 0.23 + row * 0.139, 0.339);
  }
  box(group, mat.bezel, 0.45, 0.2, 0.023, 0, 1.145, 0.32);
  box(group, mat.trim, 0.038, 0.026, 0.013, 0.17, 1.16, 0.345);
  return drawFacilityScreen(group, 0.26, 0.135, -0.033, 1.145, 0.334);
}

export class RoomScene {
  constructor(container, { onRackSelect, onDeviceSelect, onSlotSelect, onRackOpen, onDoorChange, onFacilitySelect, onReady } = {}) {
    this.container = container;
    this.callbacks = { onRackSelect, onDeviceSelect, onSlotSelect, onRackOpen, onDoorChange, onFacilitySelect };
    this.data = { room: null, cabinets: [], devices: [], types: [], samples: {}, alerts: [], facilities: [] };
    this.selection = {};
    this.mode = 'room';
    this.layer = 'overview';
    this.width = 0;
    this.height = 0;
    this.doorOpen = true;
    this.doorPivot = null;
    this.renderFrame = 0;
    this.deviceViews = new Map();
    this.rackViews = new Map();
    this.facilityViews = new Map();
    this.pickables = [];
    this.bounds = new THREE.Box3();
    this.framePoints = [];
    this.ray = new THREE.Raycaster();
    this.reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

    const canvas = document.createElement('canvas');
    const attributes = { antialias: true, alpha: true };
    const context = canvas.getContext('webgl2', attributes);
    if (context) {
      try {
        this.renderer = new THREE.WebGLRenderer({ canvas, context, ...attributes });
      } catch (error) {
        console.warn('3D 渲染器启动失败', error);
      }
    }
    if (!this.renderer) {
      this.fallback = document.createElement('p');
      this.fallback.className = 'scene-unavailable';
      this.fallback.setAttribute('role', 'status');
      this.fallback.textContent = '当前浏览器无法启用 WebGL 2。仍可在机柜和 U 位面板管理设备。';
      container.append(this.fallback);
      onReady?.(false);
      return;
    }

    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.05, 300);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = !this.reduceMotion.matches;
    this.controls.dampingFactor = 0.16;
    this.controls.minZoom = 0.3;
    this.controls.maxZoom = 7;
    this.controls.maxPolarAngle = Math.PI * 0.49;
    this.controls.addEventListener('change', () => this.scheduleRender());

    const key = new THREE.DirectionalLight(0xe1eeff, 2.25);
    key.position.set(4, 9, 6);
    const fill = new THREE.DirectionalLight(0x83bcff, 0.95);
    fill.position.set(-4, 4, -5);
    this.keyLight = key;
    this.fillLight = fill;
    this.scene.add(new THREE.HemisphereLight(0xb9daff, 0x354868, 1.65), key, fill);

    canvas.className = 'room-scene-canvas';
    canvas.setAttribute('aria-label', '可旋转的 3D 机房视图');
    canvas.style.cssText = 'display:block;width:100%;height:100%;touch-action:none';
    canvas.addEventListener('pointerdown', (event) => {
      this.pointerStart = event.isPrimary && event.button === 0 ? [event.clientX, event.clientY] : null;
    });
    canvas.addEventListener('pointermove', (event) => {
      if (event.buttons === 0) canvas.style.cursor = this.hitTest(event) ? 'pointer' : 'grab';
      else if (this.pointerStart && this.pointerTravel(event) > 6) this.pointerStart = null;
    });
    canvas.addEventListener('pointercancel', () => { this.pointerStart = null; });
    canvas.addEventListener('pointerup', (event) => {
      if (this.pointerStart && this.pointerTravel(event) <= 6 && event.button === 0) this.pick(event);
      this.pointerStart = null;
    });
    canvas.addEventListener('dblclick', (event) => {
      const target = this.hitTest(event);
      if (target?.kind === 'rack') this.callbacks.onRackOpen?.(target.id);
    });
    canvas.addEventListener('webglcontextrestored', () => this.scheduleRender());

    this.maxBufferSize = context.getParameter(context.MAX_RENDERBUFFER_SIZE);
    container.append(canvas);
    this.handleResize = () => this.resize();
    this.observer = new ResizeObserver(this.handleResize);
    this.observer.observe(container);
    window.addEventListener('resize', this.handleResize);
    this.resize();
    onReady?.(true);
  }

  resize() {
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    if (!width || !height) return;
    const targetRatio = Math.max(1.75, window.devicePixelRatio || 1);
    const budgetRatio = Math.max(1, Math.sqrt(MAX_CANVAS_PIXELS / (width * height)));
    const pixelRatio = Math.min(targetRatio, 2.5, budgetRatio, this.maxBufferSize / Math.max(width, height));
    const changedSize = width !== this.width || height !== this.height;
    if (!changedSize && pixelRatio === this.pixelRatio) return;
    const firstSize = this.height === 0;
    this.width = width;
    this.height = height;
    this.pixelRatio = pixelRatio;
    this.renderer.setDrawingBufferSize(width, height, pixelRatio);
    if (changedSize) {
      if (!this.bounds.isEmpty() && (firstSize || this.camera.zoom === 1)) this.fitView(this.viewDirection());
      else this.updateFrustum();
    }
    this.scheduleRender();
  }

  updateFrustum() {
    const halfHeight = (this.viewHeight ?? 4) / 2;
    const halfWidth = halfHeight * (this.width && this.height ? this.width / this.height : 1);
    Object.assign(this.camera, { left: -halfWidth, right: halfWidth, top: halfHeight, bottom: -halfHeight });
    this.camera.updateProjectionMatrix();
  }

  scheduleRender() {
    if (this.renderFrame || !this.width || !this.renderer) return;
    this.renderFrame = requestAnimationFrame((time) => this.render(time));
  }

  render(time) {
    this.renderFrame = 0;
    this.controls.update();
    if (this.doorAnimation && this.doorPivot) {
      const { start, duration } = this.doorAnimation;
      this.doorPivot.rotation.y = transitionValue(this.doorAnimation, time);
      if (time < start + duration) this.scheduleRender();
      else this.doorAnimation = null;
    }
    for (const view of this.deviceViews.values()) {
      if (!view.motion) continue;
      const { start, duration } = view.motion;
      this.positionDevice(view, transitionValue(view.motion, time));
      if (time < start + duration) this.scheduleRender();
      else view.motion = null;
    }
    this.layoutFacilityLabels();
    this.renderer.render(this.scene, this.camera);
  }

  layoutFacilityLabels() {
    if (!this.facilityViews.size) return;
    this.camera.updateMatrixWorld();
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion);
    const point = new THREE.Vector3();
    const rect = (label) => {
      label.getWorldPosition(point).applyMatrix4(this.camera.matrixWorldInverse);
      return { x: point.x, y: point.y, w: label.scale.x / 2, h: label.scale.y / 2 };
    };
    const occupied = [];
    for (const { label } of this.rackViews.values()) if (label) occupied.push(rect(label));
    const selected = this.facilityViews.get(this.selection.facilityId);
    const facilities = [...this.facilityViews.values()];
    if (selected) facilities.unshift(...facilities.splice(facilities.indexOf(selected), 1));
    for (const { label, anchor } of facilities) {
      label.position.copy(anchor);
      const bounds = rect(label);
      const base = bounds.y;
      const limit = Math.min(base + 0.67, this.camera.top / this.camera.zoom - bounds.h - 0.018);
      for (let attempts = 0; attempts < occupied.length && bounds.y < limit; attempts += 1) {
        const blocker = occupied.find((other) => Math.abs(other.x - bounds.x) < other.w + bounds.w + 0.03
          && Math.abs(other.y - bounds.y) < other.h + bounds.h + 0.021);
        if (!blocker) break;
        bounds.y = Math.min(limit, blocker.y + blocker.h + bounds.h + 0.025);
      }
      label.position.addScaledVector(up, bounds.y - base);
      occupied.push(bounds);
    }
  }

  setData({ room, cabinets = [], devices = [], types = [], samples = {}, alerts = [], facilities = [] }) {
    const previousRoom = this.data.room;
    const previousRack = this.data.cabinets.find((rack) => rack.id === this.selection.cabinetId);
    const roomFacilities = room ? facilities.filter(({ roomId }) => roomId === room.id) : [];
    this.data = { room, cabinets, devices, types, samples, alerts, facilities: roomFacilities };
    if (!this.renderer) return;
    const structure = JSON.stringify([
      room && [room.id, room.width, room.depth],
      cabinets.map(({ id, name, units, x, z, rotation }) => [id, name, units, x, z, rotation]),
      devices.map(({ id, cabinetId, name, typeId, startU, heightU }) => [id, cabinetId, name, typeId, startU, heightU]),
      types.map(({ id, color }) => [id, color]),
      roomFacilities.map(({ id, name, type, x, z }) => [id, name, type, x, z]),
    ]);
    if (structure !== this.structure) {
      this.structure = structure;
      this.rebuild();
      const currentRack = cabinets.find((rack) => rack.id === this.selection.cabinetId);
      if (previousRoom?.id !== room?.id || previousRoom?.width !== room?.width || previousRoom?.depth !== room?.depth ||
          (this.mode === 'rack' && previousRack?.units !== currentRack?.units)) this.resetView();
    }
    this.applyStatus();
  }

  setSelection({ cabinetId, deviceId, slot, facilityId }) {
    const changedRack = this.selection.cabinetId !== cabinetId;
    const changedDevice = this.selection.deviceId !== deviceId;
    this.selection = { cabinetId, deviceId, slot, facilityId };
    if (!this.renderer) return;
    if (changedRack && this.mode === 'rack') {
      this.doorOpen = true;
      this.rebuild();
      this.resetView();
    } else {
      if (changedDevice && deviceId && this.mode === 'rack' && !this.doorOpen) {
        this.toggleDoor();
        this.callbacks.onDoorChange?.(true);
      }
      this.applySelection();
    }
  }

  setMode(mode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.doorOpen = true;
    if (!this.renderer) return;
    this.renderer.domElement.setAttribute('aria-label', mode === 'rack' ? '可旋转的 3D 机柜视图' : '可旋转的 3D 机房视图');
    this.rebuild();
    this.resetView();
  }

  setLayer(layer) {
    if (!SCENE_LAYERS.has(layer) || layer === this.layer) return;
    this.layer = layer;
    if (!this.renderer) return;
    this.applyLayer();
    this.scheduleRender();
  }

  rebuild() {
    if (this.world) {
      this.scene.remove(this.world);
      disposeGroup(this.world);
    }
    this.world = new THREE.Group();
    this.scene.add(this.world);
    this.pickables = [];
    this.rackViews.clear();
    this.deviceViews.clear();
    this.facilityViews.clear();
    this.doorPivot = null;
    this.doorAnimation = null;
    this.slotHighlight = null;
    this.thermalSurface = null;
    this.thermalSignature = '';
    this.bounds.makeEmpty();
    this.framePoints = [];

    const { room, cabinets, devices, types, facilities } = this.data;
    const currentRack = cabinets.find((rack) => rack.id === this.selection.cabinetId);
    const detail = this.mode === 'rack' && Boolean(currentRack);
    if (!room) {
      this.scheduleRender();
      return;
    }
    const visibleRacks = detail ? [currentRack] : cabinets;
    const racksById = new Map(visibleRacks.map((rack) => [rack.id, []]));
    for (const device of devices) racksById.get(device.cabinetId)?.push(device);
    const typesById = new Map(types.map((type) => [type.id, type]));
    if (!detail) {
      drawRoom(this.world, room);
      this.thermalSurface = createThermalLayer(this.world, room);
      const x = room.width / 2 + 0.12;
      const z = room.depth / 2 + 0.12;
      this.framePoints.push(...corners(-x, -0.3, -z, x, 0, z),
        new THREE.Vector3(-x, 1.24, -z), new THREE.Vector3(x, 1.24, -z), new THREE.Vector3(-x, 1.24, z));
      const materials = facilityMaterials();
      for (const facility of facilities) this.drawFacility(facility, materials);
    }

    for (const rack of visibleRacks) this.drawRack(rack, racksById.get(rack.id), typesById, detail);
    this.bounds.setFromPoints(this.framePoints);
    this.applySelection();
    this.applyStatus();
  }

  drawFacility(facility, materials) {
    const { type, id, x, z } = facility;
    const { width, height, depth } = FACILITY_SHAPES[type] ?? FACILITY_SHAPES.sensor;
    const root = new THREE.Group();
    root.position.set(x, 0, z);
    this.world.add(root);
    const status = new THREE.MeshBasicMaterial({ color: STATUS_COLORS.other, toneMapped: false });
    const display = type === 'cooling' ? drawCooling(root, materials, status)
      : type === 'power' ? drawPower(root, materials, status) : drawSensor(root, materials, status);
    const label = facilityLabel(root, height);
    const alarm = alarmFootprint(root, width + 0.68, depth + 0.61, height);
    const selection = frame(root, materials.selected, width + 0.13, depth + 0.13, 0, 0.028, 0, 0.022);
    selection.rotation.x = -Math.PI / 2;
    box(root, status, width * 0.57, 0.021, 0.02, 0, 0.021, depth / 2 + 0.028);
    const hit = box(root, materials.hit, width + 0.035, height, depth + 0.035, 0, height / 2);
    hit.userData.target = label.userData.target = { kind: 'facility', id };
    this.pickables.push(hit, label);
    this.facilityViews.set(id, { status, selection, display, label, alarm, anchor: label.position.clone() });
    this.framePoints.push(...corners(x - width / 2, 0, z - depth / 2, x + width / 2, height + 0.48, z + depth / 2));
  }

  drawRack(rack, devices, types, detail) {
    const root = new THREE.Group();
    this.world.add(root);
    const mat = makeRackMaterials(detail);
    const h = rack.units * U_HEIGHT + BASE + CAP;
    const w = RACK_WIDTH;
    const d = RACK_DEPTH;
    if (!detail) {
      root.position.set(rack.x, 0, rack.z);
      root.rotation.y = THREE.MathUtils.degToRad(rack.rotation ?? 0);
    }

    const shadow = plane(root, mat.shadow, w + 0.6, d + 0.55, 0.05, 0.013, -0.08);
    shadow.rotation.x = -Math.PI / 2;
    box(root, mat.seam, w - 0.058, 0.05, d - 0.065, 0, 0.026);
    box(root, mat.shell, w, 0.045, d, 0, 0.071);
    box(root, mat.steel, w, 0.039, d, 0, h - 0.018);
    box(root, mat.seam, w - 0.034, h - 0.1, 0.034, 0, h / 2, -d / 2 + 0.025);
    for (const side of [-1, 1]) {
      const x = side * (w / 2 - 0.019);
      box(root, mat.shell, 0.038, h - 0.09, d - 0.055, x, h / 2 + 0.02, -0.012);
      box(root, mat.steel, 0.035, h - 0.042, 0.078, x, h / 2 + 0.012, d / 2 - 0.044);
      box(root, mat.rail, 0.023, rack.units * U_HEIGHT, 0.019, side * 0.271, BASE + rack.units * U_HEIGHT / 2, FACE_Z - 0.01);
      box(root, mat.edge, 0.012, h - 0.19, 0.011, x + side * 0.022, h / 2 + 0.025, -d / 2 + 0.15);
      box(root, mat.edge, 0.01, h - 0.16, 0.007, x - side * 0.011, h / 2 + 0.008, d / 2 - 0.004);
      box(root, mat.seam, 0.01, 0.095, 0.21, x + side * 0.02, h - 0.12, -0.05);
    }
    box(root, mat.seam, 0.42, 0.009, Math.min(0.54, d - 0.18), 0, h + 0.001, -0.05);
    for (let index = 0; index < 5; index += 1) {
      box(root, mat.steel, 0.38, 0.006, 0.022, 0, h + 0.006, (index - 2) * 0.074 - 0.05);
    }

    const selection = frame(root, mat.highlight, w + 0.085, d + 0.08, 0, 0.025, 0, 0.024);
    selection.rotation.x = -Math.PI / 2;
    const status = new THREE.MeshBasicMaterial({ color: STATUS_COLORS.other });
    box(root, status, 0.099, 0.014, 0.015, 0.165, h - 0.025, d / 2 + 0.01);
    const label = detail ? null : sceneLabel(root, rack.name, `${rack.units}U`, h);
    const alarm = detail ? null : alarmFootprint(root, w + 0.67, d + 0.57, h);
    this.rackViews.set(rack.id, { selection, status, label, alarm });
    if (detail) uScale(root, rack.units);

    const occupied = new Set();
    for (const device of devices) {
      for (let unit = device.startU; unit < device.startU + device.heightU; unit += 1) occupied.add(unit);
      this.drawDevice(root, device, types.get(device.typeId), detail);
    }
    if (detail) {
      for (let unit = 1; unit <= rack.units; unit += 1) {
        const y = BASE + (unit - 0.5) * U_HEIGHT;
        if (occupied.has(unit)) continue;
        const slot = plane(root, mat.hit, 0.54, U_HEIGHT * 0.98, 0, y, FACE_Z + 0.014);
        slot.userData.target = { kind: 'slot', unit };
        this.pickables.push(slot);
        box(root, mat.seam, 0.46, 0.003, 0.015, 0, y - U_HEIGHT / 2 + 0.001, FACE_Z - 0.014);
      }
      this.slotHighlight = frame(root, mat.slotHighlight, 0.55, U_HEIGHT - 0.004, 0, 0, FACE_Z + 0.015, 0.004);
      this.doorPivot = drawDoor(root, mat, h, detail);
      this.doorPivot.rotation.y = this.doorOpen ? -Math.PI * 0.62 : 0;
      for (const panel of this.doorPivot.children) {
        if (panel.userData.interactive) this.pickables.push(panel);
      }
      this.framePoints.push(...corners(-0.65, -0.04, -d / 2 - 0.04, 0.48, h + 0.06, d / 2 + EXTRACTION + 0.03));
    } else {
      drawDoor(root, mat, h, false);
      const pick = box(root, mat.hit, w, h, d, 0, h / 2);
      pick.userData.target = label.userData.target = { kind: 'rack', id: rack.id };
      this.pickables.push(pick, label);
      for (const point of corners(-w / 2, 0, -d / 2, w / 2, h + 0.36, d / 2)) {
        this.framePoints.push(root.localToWorld(point));
      }
    }
  }

  drawDevice(root, device, type, detail) {
    const height = device.heightU * U_HEIGHT - 0.005;
    const y = BASE + (device.startU - 1 + device.heightU / 2) * U_HEIGHT;
    const group = new THREE.Group();
    group.position.y = y;
    root.add(group);
    const chassis = box(group, surface(0x324960, 0.44), 0.477, height, 0.55, 0, 0, FACE_Z - 0.272);
    const map = faceplateTexture(device, type, detail);
    const face = plane(group, new THREE.MeshBasicMaterial({ map }), 0.519, height, 0, 0, FACE_Z + 0.006);
    const status = new THREE.MeshBasicMaterial({ color: STATUS_COLORS.other, toneMapped: false });
    box(group, status, 0.017, Math.min(0.01, height * 0.45), 0.003, 0.225, height * 0.22, FACE_Z + 0.009);
    const view = { status, group, selection: null, rails: [], target: 0, motion: null };
    this.deviceViews.set(device.id, view);
    if (detail) {
      const lid = surface(0x617e98, 0.52);
      const seam = surface(0x233a54, 0.55);
      const metal = surface(0x87a4bb, 0.5);
      box(group, lid, 0.461, 0.004, 0.493, 0, height / 2 + 0.002, FACE_Z - 0.268);
      box(group, seam, 0.32, 0.003, 0.157, 0, height / 2 + 0.0045, FACE_Z - 0.295);
      for (let index = 0; index < 7; index += 1) {
        box(group, lid, 0.29, 0.002, 0.006, 0, height / 2 + 0.0062, FACE_Z - 0.356 + index * 0.021);
      }
      const marker = new THREE.MeshBasicMaterial({ color: type?.color ?? 0x70afff });
      box(group, marker, 0.139, 0.002, 0.048, -0.128, height / 2 + 0.006, FACE_Z - 0.088);
      for (const side of [-1, 1]) {
        box(group, metal, 0.009, Math.min(height * 0.45, 0.023), 0.32, side * 0.239, 0, FACE_Z - 0.2);
        const rail = box(root, metal, 0.013, Math.min(height * 0.25, 0.017), 1, side * 0.243, y - height * 0.28, FACE_Z);
        rail.visible = false;
        view.rails.push(rail);
      }
      view.selection = new THREE.Group();
      group.add(view.selection);
      const selected = new THREE.MeshBasicMaterial({ color: SELECT_COLOR });
      frame(view.selection, selected, 0.526, height, 0, 0, FACE_Z + 0.013, 0.0055);
      const selectedLid = frame(view.selection, selected, 0.462, 0.493, 0, height / 2 + 0.011, FACE_Z - 0.268, 0.005);
      selectedLid.rotation.x = -Math.PI / 2;
      chassis.userData.target = face.userData.target = { kind: 'device', id: device.id };
      this.pickables.push(face, chassis);
    }
  }

  positionDevice(view, offset) {
    view.group.position.z = offset;
    for (const rail of view.rails) {
      rail.visible = offset > 0.008;
      rail.scale.z = Math.max(0.001, offset);
      rail.position.z = FACE_Z + offset / 2 - 0.025;
    }
  }

  extractDevice(view, offset) {
    if (view.target === offset) return;
    view.target = offset;
    if (this.reduceMotion.matches) {
      this.positionDevice(view, offset);
      view.motion = null;
      return;
    }
    const openingDelay = offset > 0 && this.doorAnimation?.to < 0 ? 120 : 0;
    const duration = offset > 0 ? 470 : 280;
    view.motion = transition(view.group.position.z, offset, performance.now() + openingDelay, duration);
  }

  applySelection() {
    for (const [id, { selection, label }] of this.rackViews) {
      const visible = id === this.selection.cabinetId && this.mode === 'room';
      selection.visible = visible;
      for (const edge of selection.children) edge.material.visible = visible;
      label?.material.color.setHex(visible ? 0xa5ecff : 0xffffff);
    }
    for (const [id, { selection, label }] of this.facilityViews) {
      const selected = id === this.selection.facilityId;
      selection.visible = selected;
      label.material.color.setHex(selected ? 0xa5ecff : 0xffffff);
      label.material.depthTest = !selected;
      label.renderOrder = selected ? 4 : 3;
    }
    for (const [id, view] of this.deviceViews) {
      if (!view.selection) continue;
      const selected = id === this.selection.deviceId && this.doorOpen;
      view.selection.visible = selected;
      this.extractDevice(view, selected ? EXTRACTION : 0);
    }
    if (this.slotHighlight) {
      const { slot, deviceId } = this.selection;
      this.slotHighlight.visible = Number.isInteger(slot) && slot >= 1 && !deviceId && this.doorOpen;
      this.slotHighlight.position.y = BASE + (this.slotHighlight.visible ? slot - 0.5 : 0) * U_HEIGHT;
    }
    this.applyLayer();
    this.scheduleRender();
  }

  applyStatus() {
    const { devices, samples, alerts, facilities } = this.data;
    const deviceAlarms = new Map();
    const facilityAlarms = new Map();
    for (const alert of alerts) {
      if (alert.resolvedAt) continue;
      const key = alert.deviceId ?? alert.facilityId;
      if (!key) continue;
      const active = alert.deviceId ? deviceAlarms : facilityAlarms;
      const color = alert.severity === 'critical' ? 'critical' : 'warning';
      if (STATUS_RANK[color] > (STATUS_RANK[active.get(key)] ?? 0)) active.set(key, color);
    }
    const rackStatus = new Map();
    let changed = false;
    const setStatus = (view, color) => {
      if (view && view.status.color.getHex() !== STATUS_COLORS[color]) {
        view.status.color.setHex(STATUS_COLORS[color]);
        changed = true;
      }
    };
    for (const device of devices) {
      const latest = samples[device.id]?.at(-1);
      const sample = latest && (!device.monitorStartedAt || latest.timestamp >= device.monitorStartedAt) ? latest : null;
      const color = deviceAlarms.get(device.id) ?? (device.monitorMode !== 'off' && sample?.status === 'online' ? 'online' : 'other');
      setStatus(this.deviceViews.get(device.id), color);
      const previous = rackStatus.get(device.cabinetId);
      if (!previous || STATUS_RANK[color] > STATUS_RANK[previous]) rackStatus.set(device.cabinetId, color);
    }
    for (const [id, view] of this.rackViews) {
      const color = rackStatus.get(id) ?? 'other';
      setStatus(view, color);
      view.alarmColor = STATUS_RANK[color] >= STATUS_RANK.warning ? color : null;
    }
    for (const facility of facilities) {
      const view = this.facilityViews.get(facility.id);
      if (!view) continue;
      const color = FACILITY_STATUS[facility.status] ?? 'other';
      setStatus(view, color);
      const alarm = facilityAlarms.get(facility.id);
      view.alarmColor = alarm ?? (STATUS_RANK[color] >= STATUS_RANK.warning ? color : null);
      const screen = JSON.stringify([facility.temperature, facility.humidity, facility.status, color]);
      if (screen !== view.readings) {
        refreshFacilityScreen(view.display, facility, color);
        refreshFacilityLabel(view.label, facility, color);
        view.readings = screen;
        changed = true;
      }
    }
    this.applyLayer();
    if (changed) this.scheduleRender();
  }

  applyLayer() {
    const roomView = this.mode === 'room';
    const alarmView = roomView && this.layer === 'alarms';
    const thermalView = roomView && this.layer === 'thermal';
    this.keyLight.intensity = alarmView ? 1.38 : 2.25;
    this.fillLight.intensity = alarmView ? 0.68 : 0.95;
    let changed = false;
    if (this.thermalSurface) {
      if (this.thermalSurface.visible !== thermalView) {
        this.thermalSurface.visible = thermalView;
        changed = true;
      }
      if (thermalView) {
        const { room, facilities } = this.data;
        const stations = facilities.filter(({ type, status, temperature }) => type !== 'power' && status !== 'offline'
          && status !== 'unknown' && Number.isFinite(temperature));
        const signature = JSON.stringify(stations.map(({ id, temperature }) => [id, temperature]));
        if (this.thermalSignature !== signature) {
          paintThermalLayer(this.thermalSurface.material.map, room, stations);
          this.thermalSignature = signature;
          changed = true;
        }
      }
    }
    for (const [views, selectedId] of [[this.rackViews, this.selection.cabinetId], [this.facilityViews, this.selection.facilityId]]) {
      for (const [id, { alarm, alarmColor, label }] of views) {
        if (!alarm) continue;
        const visible = alarmView && Boolean(alarmColor);
        const opacity = alarmView && !visible && id !== selectedId ? 0.64 : 1;
        if (visible !== alarm.group.visible || label.material.opacity !== opacity) {
          alarm.group.visible = visible;
          label.material.opacity = opacity;
          changed = true;
        }
        if (visible && alarm.material.color.getHex() !== STATUS_COLORS[alarmColor]) {
          alarm.material.color.setHex(STATUS_COLORS[alarmColor]);
          alarm.filled.color.setHex(STATUS_COLORS[alarmColor]);
          changed = true;
        }
      }
    }
    if (changed) this.scheduleRender();
  }

  viewDirection() {
    const direction = new THREE.Vector3().subVectors(this.camera.position, this.controls.target);
    return direction.lengthSq() > 0 ? direction : this.mode === 'rack' ? RACK_ANGLE : ROOM_ANGLE;
  }

  fitView(direction) {
    if (this.bounds.isEmpty() || !this.width || !this.height) return;
    const target = this.bounds.getCenter(new THREE.Vector3());
    const span = this.bounds.getSize(new THREE.Vector3()).length();
    const distance = Math.max(6, span * 2);
    this.camera.far = distance + Math.max(5, span * 1.2);
    const offset = direction.clone().normalize().multiplyScalar(distance);
    this.camera.position.copy(target).add(offset);
    this.camera.lookAt(target);
    this.camera.updateMatrixWorld();

    const projected = new THREE.Box3();
    for (const point of this.framePoints) projected.expandByPoint(point.clone().applyMatrix4(this.camera.matrixWorldInverse));
    const center = projected.getCenter(new THREE.Vector3());
    target.add(new THREE.Vector3(center.x, center.y, 0).applyQuaternion(this.camera.quaternion));
    this.controls.target.copy(target);
    this.camera.position.copy(target).add(offset);
    const size = projected.getSize(new THREE.Vector3());
    this.viewHeight = Math.max(size.y, size.x * this.height / this.width) * (this.mode === 'rack' ? 1.1 : 1.09);
    this.camera.zoom = 1;
    this.updateFrustum();
    this.controls.update();
    this.scheduleRender();
  }

  resetView() {
    if (this.renderer) this.fitView(this.mode === 'rack' ? RACK_ANGLE : ROOM_ANGLE);
  }

  topView() {
    if (this.renderer) this.fitView(TOP_ANGLE);
  }

  zoom(factor) {
    if (!this.renderer || !Number.isFinite(factor) || factor <= 0) return;
    this.camera.zoom = THREE.MathUtils.clamp(this.camera.zoom * factor, this.controls.minZoom, this.controls.maxZoom);
    this.camera.updateProjectionMatrix();
    this.scheduleRender();
  }

  isDoorOpen() {
    return this.doorOpen;
  }

  toggleDoor() {
    if (this.mode !== 'rack') return this.doorOpen;
    this.doorOpen = !this.doorOpen;
    if (this.doorPivot) {
      const angle = this.doorOpen ? -Math.PI * 0.62 : 0;
      if (this.reduceMotion.matches) {
        this.doorPivot.rotation.y = angle;
        this.doorAnimation = null;
      } else {
        const extracted = !this.doorOpen && [...this.deviceViews.values()].some((view) => view.group.position.z > 0.02);
        this.doorAnimation = transition(this.doorPivot.rotation.y, angle, performance.now() + (extracted ? 260 : 0), 440);
      }
      this.applySelection();
      this.scheduleRender();
    }
    return this.doorOpen;
  }

  pointerTravel(event) {
    return Math.hypot(event.clientX - this.pointerStart[0], event.clientY - this.pointerStart[1]);
  }

  hitTest(event) {
    const canvas = this.renderer.domElement;
    const bounds = canvas.getBoundingClientRect();
    if (!bounds.width || !bounds.height || !this.pickables.length) return null;
    const pointer = new THREE.Vector2((event.clientX - bounds.left) / bounds.width * 2 - 1,
      1 - (event.clientY - bounds.top) / bounds.height * 2);
    this.camera.updateMatrixWorld();
    this.world.updateMatrixWorld();
    this.ray.setFromCamera(pointer, this.camera);
    const targets = this.mode === 'rack' && !this.doorOpen ? this.pickables.filter((mesh) => mesh.userData.target.kind === 'door') : this.pickables;
    return this.ray.intersectObjects(targets, false)[0]?.object.userData.target ?? null;
  }

  pick(event) {
    const target = this.hitTest(event);
    switch (target?.kind) {
      case 'rack': this.callbacks.onRackSelect?.(target.id); break;
      case 'facility': this.callbacks.onFacilitySelect?.(target.id); break;
      case 'device': this.callbacks.onDeviceSelect?.(target.id); break;
      case 'slot': this.callbacks.onSlotSelect?.(target.unit); break;
      case 'door': this.toggleDoor(); this.callbacks.onDoorChange?.(this.doorOpen); break;
    }
  }

  dispose() {
    if (this.fallback) this.fallback.remove();
    if (!this.renderer) return;
    this.observer.disconnect();
    window.removeEventListener('resize', this.handleResize);
    cancelAnimationFrame(this.renderFrame);
    if (this.world) disposeGroup(this.world);
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

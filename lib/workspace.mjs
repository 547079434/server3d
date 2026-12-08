import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { appendFacilitySample, appendSample, collectSamples, currentSamples, defaultThresholds, ENVIRONMENT_METRICS,
  evaluateFacilitySample, evaluateSample, facilityStatus, latestModeSample, METRICS, offlineFacilitySample, offlineSample } from './monitoring.mjs';
import { createWorkspace, FACILITY_DIMENSIONS, seedFacilities, TYPES } from './seed.mjs';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const COLLECTIONS = ['rooms', 'cabinets', 'devices', 'facilities'];
const cabinetWidth = 0.65;
const cabinetDepth = 1.05;
const tolerance = 0.000001;

function fail(message) {
  throw new HttpError(400, message);
}

export function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label}必须是 JSON 对象。`);
  return value;
}

function number(value, min, max, label, integer = false) {
  if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    fail(`${label}必须是 ${min} 至 ${max} 之间的${integer ? '整数' : '数值'}。`);
  }
  return value;
}

function string(value, max, label, required = false) {
  if (typeof value !== 'string' || value.trim().length > max || (required && !value.trim())) {
    fail(`${label}${required ? '不能为空，且' : ''}最多 ${max} 个字符。`);
  }
  return value.trim();
}

function find(records, id, label) {
  const entry = records.find(record => record.id === id);
  if (!entry) throw new HttpError(404, `${label}不存在。`);
  return entry;
}

function identifier(value, allowed, label) {
  if (!allowed.includes(value)) fail(`${label}不受支持。`);
  return value;
}

function dimension(cabinet) {
  const sideways = cabinet.rotation === 90 || cabinet.rotation === 270;
  return sideways ? [cabinetDepth, cabinetWidth] : [cabinetWidth, cabinetDepth];
}

function fitsRoom(asset, room, [width, depth]) {
  return Math.abs(asset.x) + width / 2 <= room.width / 2 + tolerance
    && Math.abs(asset.z) + depth / 2 <= room.depth / 2 + tolerance;
}

function overlaps(a, b) {
  const [width, depth] = dimension(a);
  const [otherWidth, otherDepth] = dimension(b);
  return Math.abs(a.x - b.x) < (width + otherWidth) / 2 - tolerance
    && Math.abs(a.z - b.z) < (depth + otherDepth) / 2 - tolerance;
}

function roomData(workspace, id, fields) {
  const room = {
    id,
    name: string(fields.name, 80, '机房名称', true),
    location: string(fields.location ?? '', 120, '位置'),
    width: number(fields.width, 2, 100, '机房宽度（米）'),
    depth: number(fields.depth, 2, 100, '机房进深（米）'),
    notes: string(fields.notes ?? '', 500, '备注'),
  };
  const outside = workspace.cabinets.find(cabinet => cabinet.roomId === id && !fitsRoom(cabinet, room, dimension(cabinet)))
    ?? workspace.facilities.find(facility => facility.roomId === id && !fitsRoom(facility, room, FACILITY_DIMENSIONS[facility.type]));
  if (outside) throw new HttpError(409, `调整机房尺寸后，${outside.name} 会超出边界。`);
  return room;
}

function cabinetData(workspace, id, fields) {
  const room = find(workspace.rooms, fields.roomId, '目标机房');
  const cabinet = {
    id,
    roomId: room.id,
    name: string(fields.name, 80, '机柜名称', true),
    units: number(fields.units ?? 42, 1, 60, '机柜容量（U）', true),
    x: number(fields.x, -50, 50, 'X 坐标（米）'),
    z: number(fields.z, -50, 50, 'Z 坐标（米）'),
    rotation: identifier(fields.rotation ?? 0, [0, 90, 180, 270], '机柜朝向'),
    notes: string(fields.notes ?? '', 500, '备注'),
  };
  if (!fitsRoom(cabinet, room, dimension(cabinet))) throw new HttpError(409, '机柜超出机房边界。');
  const sameRoom = workspace.cabinets.filter(other => other.id !== id && other.roomId === room.id);
  const occupied = sameRoom.find(other => overlaps(cabinet, other));
  if (occupied) throw new HttpError(409, `机柜与 ${occupied.name} 的位置重叠。`);
  const outside = workspace.devices.find(device => device.cabinetId === id && device.startU + device.heightU - 1 > cabinet.units);
  if (outside) throw new HttpError(409, `缩减容量后，${outside.name} 会超出机柜 U 位。`);
  return cabinet;
}

function monitorThresholds(fields, current, metrics) {
  const thresholds = current ? { ...current } : defaultThresholds(metrics);
  if (fields === undefined) return thresholds;
  object(fields, '告警阈值');
  for (const [key, value] of Object.entries(fields)) {
    if (!Object.hasOwn(metrics, key)) fail('监控指标不受支持。');
    const { min, max, label } = metrics[key];
    thresholds[key] = value === null ? null : number(value, min, max, label);
  }
  return thresholds;
}

function monitorSettings(fields, previous, timestamp, metrics) {
  const monitorMode = identifier(fields.monitorMode ?? 'off', ['off', 'demo', 'push'], '监控方式');
  const sameMode = previous?.monitorMode === monitorMode;
  return {
    monitorMode,
    monitorStartedAt: sameMode ? previous.monitorStartedAt : timestamp,
    monitorSessionId: sameMode ? previous.monitorSessionId : randomUUID(),
    thresholds: monitorThresholds(fields.thresholds, previous?.thresholds, metrics),
  };
}

function deviceData(workspace, id, fields, previous, timestamp) {
  const cabinet = find(workspace.cabinets, fields.cabinetId, '目标机柜');
  const type = find(TYPES, fields.typeId, '设备类型');
  const device = {
    id,
    cabinetId: cabinet.id,
    typeId: type.id,
    name: string(fields.name, 80, '设备名称', true),
    startU: number(fields.startU, 1, cabinet.units, '起始 U 位', true),
    heightU: number(fields.heightU ?? type.heightU, 1, 60, '设备高度（U）', true),
    ip: string(fields.ip ?? '', 120, '管理地址'),
    serial: string(fields.serial ?? '', 120, '序列号'),
    notes: string(fields.notes ?? '', 500, '备注'),
    ...monitorSettings(fields, previous, timestamp, METRICS),
  };
  const endU = device.startU + device.heightU - 1;
  if (endU > cabinet.units) throw new HttpError(409, `设备的结束 U 位超过 ${cabinet.units}U。`);
  const occupied = workspace.devices.find(other => other.id !== id && other.cabinetId === cabinet.id
    && other.startU <= endU && device.startU < other.startU + other.heightU);
  if (occupied) throw new HttpError(409, `所选 U 位与 ${occupied.name} 重叠。`);
  return device;
}

function facilityData(workspace, id, fields, previous, timestamp) {
  const room = find(workspace.rooms, fields.roomId, '目标机房');
  const type = identifier(fields.type, Object.keys(FACILITY_DIMENSIONS), '环境设施类型');
  const facility = {
    id, roomId: room.id, type,
    name: string(fields.name, 80, '设施名称', true),
    x: number(fields.x, -50, 50, 'X 坐标（米）'),
    z: number(fields.z, -50, 50, 'Z 坐标（米）'),
    notes: string(fields.notes ?? '', 500, '备注'),
    ...monitorSettings(fields, previous, timestamp, ENVIRONMENT_METRICS),
  };
  if (!fitsRoom(facility, room, FACILITY_DIMENSIONS[type])) throw new HttpError(409, '设施超出机房边界。');
  if (previous?.demoProfile && previous.type === type) facility.demoProfile = previous.demoProfile;
  return facility;
}

function publicDevice({ monitorSessionId, ...device }) {
  return device;
}

function publicFacility(workspace, facility) {
  const { monitorSessionId, demoProfile, ...details } = facility;
  const latest = facility.monitorMode === 'off' ? undefined : latestModeSample(workspace, facility, 'facilitySamples');
  return {
    ...details,
    status: facilityStatus(workspace, facility, latest),
    temperature: latest?.temperature ?? null,
    humidity: latest?.humidity ?? null,
    updatedAt: latest?.timestamp ?? null,
  };
}

async function save(file, workspace) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  let handle;
  try {
    handle = await open(temporary, 'wx', 0o600);
    await handle.writeFile(`${JSON.stringify(workspace, null, 2)}\n`, 'utf8');
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temporary, file);
  } catch (error) {
    if (handle) await handle.close().catch(cleanup => console.error('关闭临时数据文件失败。', cleanup));
    await rm(temporary, { force: true }).catch(cleanup => console.error('清理临时数据文件失败。', cleanup));
    throw error;
  }
}

export async function openWorkspace(file, options) {
  await mkdir(dirname(file), { recursive: true });
  let workspace;
  let contents;
  try {
    contents = await readFile(file, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error(`读取数据文件失败（${file}）。`, { cause: error });
  }
  if (contents !== undefined) {
    const lists = ['rooms', 'cabinets', 'devices', 'alerts'];
    const isHistory = value => !!value && !Array.isArray(value) && typeof value === 'object';
    try {
      workspace = JSON.parse(contents);
      if (![1, 2].includes(workspace?.version) || !lists.every(key => Array.isArray(workspace[key]))
          || !isHistory(workspace.samples)
          || (workspace.version === 2 && (!Array.isArray(workspace.facilities) || !isHistory(workspace.facilitySamples)))) {
        throw new Error('无法识别的数据格式。');
      }
    } catch (error) {
      throw new Error(`读取数据文件失败（${file}）。`, { cause: error });
    }
    if (workspace.version === 1) {
      workspace.version = 2;
      workspace.facilities = [];
      workspace.facilitySamples = {};
      if (options.seedDemo) seedFacilities(workspace, Date.now(), options.monitoringIntervalMs);
      await save(file, workspace);
    }
  } else {
    workspace = createWorkspace(options.seedDemo, Date.now(), options.monitoringIntervalMs);
    await save(file, workspace);
  }

  let pending = Promise.resolve();
  function mutate(operation) {
    const result = pending.then(async () => {
      const draft = structuredClone(workspace);
      const result = operation(draft);
      if (result !== false) {
        await save(file, draft);
        workspace = draft;
      }
      return result;
    });
    pending = result.then(() => {}, () => {});
    return result;
  }

  return {
    read() {
      const { rooms, cabinets, devices, facilities, alerts } = workspace;
      const { monitoringIntervalMs, staleAfterMs, telemetryEnabled } = options;
      const samples = Object.fromEntries(devices.map(device => [device.id, currentSamples(workspace, device)]));
      const facilitySamples = Object.fromEntries(facilities.map(facility => [facility.id, currentSamples(workspace, facility, 'facilitySamples')]));
      return { rooms, cabinets, devices: devices.map(publicDevice), types: TYPES, samples,
        facilities: facilities.map(facility => publicFacility(workspace, facility)), facilitySamples, alerts,
        monitoringIntervalMs, staleAfterMs, telemetryEnabled };
    },
    upsert(collection, id, input) {
      return mutate(draft => {
        const previous = id ? find(draft[collection], id, '记录') : undefined;
        const key = previous?.id ?? randomUUID();
        const fields = { ...previous, ...input };
        const timestamp = new Date().toISOString();
        let result;
        if (collection === 'rooms') result = roomData(draft, key, fields);
        if (collection === 'cabinets') result = cabinetData(draft, key, fields);
        if (collection === 'devices') {
          result = deviceData(draft, key, fields, previous, timestamp);
          const current = previous?.monitorMode === result.monitorMode && result.monitorMode !== 'off'
            ? latestModeSample(draft, result)
            : undefined;
          evaluateSample(draft, result, current, timestamp);
        }
        if (collection === 'facilities') {
          result = facilityData(draft, key, fields, previous, timestamp);
          const current = previous?.monitorMode === result.monitorMode && result.monitorMode !== 'off'
            ? latestModeSample(draft, result, 'facilitySamples')
            : undefined;
          evaluateFacilitySample(draft, result, current, timestamp);
        }
        if (previous) draft[collection][draft[collection].indexOf(previous)] = result;
        else draft[collection].push(result);
        if (collection === 'devices') return publicDevice(result);
        if (collection === 'facilities') return publicFacility(draft, result);
        return result;
      });
    },
    remove(collection, id) {
      return mutate(draft => {
        const entry = find(draft[collection], id, '记录');
        if (collection === 'rooms' && draft.cabinets.some(cabinet => cabinet.roomId === id)) {
          throw new HttpError(409, '请先移走或删除机房内的机柜。');
        }
        if (collection === 'rooms' && draft.facilities.some(facility => facility.roomId === id)) {
          throw new HttpError(409, '请先移走或删除机房内的环境设施。');
        }
        if (collection === 'cabinets' && draft.devices.some(device => device.cabinetId === id)) {
          throw new HttpError(409, '请先移走或下架机柜内的设备。');
        }
        if (collection === 'devices') {
          delete draft.samples[id];
          draft.alerts = draft.alerts.filter(alert => alert.deviceId !== id);
        }
        if (collection === 'facilities') {
          delete draft.facilitySamples[id];
          draft.alerts = draft.alerts.filter(alert => alert.facilityId !== id);
        }
        draft[collection].splice(draft[collection].indexOf(entry), 1);
      });
    },
    acknowledge(id, input) {
      if (input.acknowledged !== undefined && input.acknowledged !== true) fail('仅支持确认告警。');
      return mutate(draft => {
        const alert = find(draft.alerts, id, '告警');
        alert.acknowledgedAt ??= new Date().toISOString();
        return alert;
      });
    },
    ingest(input) {
      return mutate(draft => {
        const hasFacility = input.facilityId != null;
        if (hasFacility === (input.deviceId != null)) fail('请指定一个设备 ID 或设施 ID。');
        const asset = hasFacility ? find(draft.facilities, input.facilityId, '环境设施') : find(draft.devices, input.deviceId, '设备');
        if (asset.monitorMode !== 'push') throw new HttpError(409, '该资产未启用推送监控。');
        const status = identifier(input.status ?? 'online', ['online', 'offline'], '设备状态');
        const timestamp = new Date().toISOString();
        const fields = hasFacility ? offlineFacilitySample() : offlineSample();
        fields.status = status;
        for (const [key, { min, max, label }] of Object.entries(hasFacility ? ENVIRONMENT_METRICS : METRICS)) {
          if (input[key] != null) fields[key] = number(input[key], min, max, label);
        }
        return hasFacility ? appendFacilitySample(draft, asset, fields, timestamp) : appendSample(draft, asset, fields, timestamp);
      });
    },
    collect() {
      return mutate(draft => collectSamples(draft, Date.now(), options.monitoringIntervalMs, options.staleAfterMs));
    },
    settled() {
      return pending;
    },
  };
}

import { appendFacilitySample, appendSample, defaultThresholds, demoFacilitySample, demoSample, ENVIRONMENT_METRICS } from './monitoring.mjs';

export const TYPES = [
  { id: 'server', name: '服务器', heightU: 2, color: '#5a9dff', model: 'server' },
  { id: 'network', name: '网络设备', heightU: 1, color: '#55b0cb' },
  { id: 'storage', name: '存储设备', heightU: 4, color: '#9d83df' },
  { id: 'power', name: '电源设备', heightU: 2, color: '#d6a866' },
  { id: 'patch', name: '配线设备', heightU: 1, color: '#8ba1b3' },
];
export const FACILITY_DIMENSIONS = { sensor: [0.25, 0.25], cooling: [0.72, 0.6], power: [0.72, 0.6] };

const rooms = [
  { id: 'east', name: '华东核心机房', location: '上海 · A1 数据中心', width: 10, depth: 7, notes: '' },
  { id: 'backup', name: '灾备机房', location: '苏州 · B2 数据中心', width: 8, depth: 6, notes: '' },
];

const rackLayout = [
  ['A-01', 'east', 42, -2.25, -1.05, 0, '核心业务计算'],
  ['A-02', 'east', 42, -0.75, -1.05, 0, '核心网络'],
  ['A-03', 'east', 48, 0.75, -1.05, 0, '存储服务'],
  ['A-04', 'east', 42, 2.25, -1.05, 0, '虚拟化集群'],
  ['B-01', 'east', 42, -2.25, 1.05, 0, '应用接入'],
  ['B-02', 'east', 42, -0.75, 1.05, 0, '应用集群'],
  ['B-03', 'east', 32, 0.75, 1.05, 0, '运维管理'],
  ['B-04', 'east', 32, 2.25, 1.05, 0, '预留扩容'],
  ['C-01', 'backup', 42, -1.5, 0, 0, '灾备计算'],
  ['C-02', 'backup', 42, 0, 0, 0, '离线备份'],
  ['C-03', 'backup', 42, 1.5, 0, 0, '预留扩容'],
];

const equipment = [
  ['A-01', 'server', '核心计算节点 01', 33, 4, '温度告警演示', { temperature: 32 }],
  ['A-01', 'server', '核心计算节点 02', 28, 4],
  ['A-01', 'network', '管理交换机 01', 40, 1],
  ['A-01', 'storage', '核心存储节点 01', 15, 6, '功率告警演示', { power: 324 }],
  ['A-01', 'power', '机架式 UPS 01', 3, 4],
  ['A-02', 'network', '核心交换机 01', 35, 3],
  ['A-02', 'network', '核心交换机 02', 28, 3],
  ['A-02', 'patch', '光纤配线架 01', 40, 2],
  ['A-02', 'server', '网络控制节点 01', 19, 4],
  ['A-03', 'storage', '分布式存储 01', 33, 8],
  ['A-03', 'storage', '分布式存储 02', 20, 8],
  ['A-03', 'network', '存储交换机 01', 44, 2],
  ['A-03', 'power', '机架式 UPS 02', 3, 4],
  ['A-04', 'server', '虚拟化节点 01', 27, 5],
  ['A-04', 'server', '虚拟化节点 02', 18, 5],
  ['A-04', 'network', '集群交换机 01', 36, 2],
  ['B-01', 'network', '接入交换机 01', 34, 2],
  ['B-01', 'patch', '接入配线架 01', 38, 3],
  ['B-01', 'server', '接入计算节点 01', 21, 4],
  ['B-02', 'server', '应用节点 01', 28, 5],
  ['B-02', 'server', '应用节点 02', 20, 5],
  ['B-02', 'network', '应用交换机 01', 35, 2],
  ['B-03', 'server', '监控节点 01', 21, 5],
  ['B-03', 'network', '运维交换机 01', 28, 2],
  ['B-04', 'power', '备用电源 01', 4, 4],
  ['C-01', 'server', '灾备计算节点 01', 30, 4],
  ['C-01', 'network', '灾备交换机 01', 38, 2],
  ['C-02', 'storage', '备份存储节点 01', 25, 8],
  ['C-02', 'power', '灾备机架式 UPS 01', 3, 4],
];

const facilityLayout = [
  ['east-intake-sensor', 'east', '冷通道温湿度采集器', 'sensor', 4.2, 1.8, [24.1, 51], '进风侧环境采集'],
  ['east-hot-logger', 'east', '热通道温湿度记录仪', 'sensor', 4.2, -1.4, [30.2, 59], '排风侧环境采集'],
  ['east-precision-ac', 'east', '北侧精密空调', 'cooling', -1.45, -2.75, [23, 48, 'recovered'], '北侧制冷设备'],
  ['east-humidity-logger', 'east', '回风区温湿度记录仪', 'sensor', 1.4, -2.75, [26.5, 79], '回风区湿度采集'],
  ['east-ups', 'east', '入口 UPS 配电柜', 'power', -4.25, 0.9, [26, 47, 'offline'], '主供电支路'],
  ['backup-intake-sensor', 'backup', '冷备区温湿度采集器', 'sensor', 3.25, 1.6, [24.6, 49], '冷备区环境采集'],
  ['backup-humidity-logger', 'backup', '备份区湿度记录仪', 'sensor', 3.25, -1.4, [25.8, 77.5], '备份区湿度采集'],
  ['backup-precision-ac', 'backup', '灾备精密空调', 'cooling', 0.2, -2.25, [29.7, 55], '灾备区制冷设备'],
  ['backup-ups', 'backup', '应急供电柜', 'power', -3.25, 0.6, [26.3, 48], '灾备应急电源'],
];

export function seedFacilities(workspace, now, monitoringIntervalMs) {
  const start = now - monitoringIntervalMs * 24;
  const eligibleRoomIds = new Set(rooms.filter(template => workspace.rooms.some(room => room.id === template.id
    && room.name === template.name && room.location === template.location && room.width === template.width
    && room.depth === template.depth)).map(room => room.id));

  for (const [id, roomId, name, type, x, z, demoProfile, notes] of facilityLayout) {
    if (!eligibleRoomIds.has(roomId)) continue;
    const facility = {
      id, roomId, name, type, x, z, notes, demoProfile, monitorMode: 'demo', monitorSessionId: `seed-${id}`,
      monitorStartedAt: new Date(start).toISOString(), thresholds: defaultThresholds(ENVIRONMENT_METRICS),
    };
    workspace.facilities.push(facility);
    for (let index = 0; index <= 24; index += 1) {
      const timestamp = new Date(start + index * monitoringIntervalMs).toISOString();
      appendFacilitySample(workspace, facility, demoFacilitySample(facility, timestamp, monitoringIntervalMs), timestamp);
    }
  }

  for (const alert of workspace.alerts) {
    if (alert.facilityId === 'east-hot-logger' || alert.facilityId === 'east-precision-ac') {
      alert.acknowledgedAt = new Date(Date.parse(alert.openedAt) + 2 * monitoringIntervalMs).toISOString();
    }
  }
}

export function createWorkspace(seedDemo, now, monitoringIntervalMs) {
  const workspace = { version: 2, rooms: [], cabinets: [], devices: [], facilities: [], samples: {}, facilitySamples: {}, alerts: [] };
  if (!seedDemo) return workspace;

  const start = now - monitoringIntervalMs * 24;
  const startedAt = new Date(start).toISOString();
  workspace.rooms = structuredClone(rooms);
  workspace.cabinets = rackLayout.map(([id, roomId, units, x, z, rotation, notes]) =>
    ({ id, roomId, name: `机柜 ${id}`, units, x, z, rotation, notes }),
  );
  workspace.devices = equipment.map(([cabinetId, typeId, name, startU, heightU, notes = '', thresholds = {}], index) => ({
    id: `device-${String(index + 1).padStart(2, '0')}`,
    cabinetId,
    typeId,
    name,
    startU,
    heightU,
    ip: `192.0.2.${index + 10}`,
    serial: `DC-${cabinetId}-${String(index + 1).padStart(2, '0')}`,
    notes,
    monitorMode: typeId === 'patch' ? 'off' : 'demo',
    monitorStartedAt: startedAt,
    monitorSessionId: `seed-${index + 1}`,
    thresholds: { ...defaultThresholds(), ...thresholds },
  }));
  for (let sample = 0; sample <= 24; sample += 1) {
    const timestamp = new Date(start + sample * monitoringIntervalMs).toISOString();
    for (const device of workspace.devices.filter(device => device.monitorMode === 'demo')) {
      appendSample(workspace, device, demoSample(device, timestamp, monitoringIntervalMs), timestamp);
    }
  }
  seedFacilities(workspace, now, monitoringIntervalMs);
  return workspace;
}

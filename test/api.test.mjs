import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { test } from 'node:test';
import { createApp } from '../server.mjs';
import { appendSample, collectSamples, currentSamples, defaultThresholds, ENVIRONMENT_METRICS, latestModeSample } from '../lib/monitoring.mjs';
import { createWorkspace } from '../lib/seed.mjs';

async function setup(context, config = {}, savedData) {
  const directory = await mkdtemp(join(tmpdir(), 'server3d-test-'));
  const file = join(directory, 'workspace.json');
  let server;
  let baseUrl;
  async function stop() {
    if (!server?.listening) return;
    const closed = once(server, 'close');
    server.close();
    await closed;
    await server.waitForWrites();
  }
  async function start() {
    server = await createApp({ seedDemo: false, dataFile: file, ...config });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  }
  context.after(async () => {
    await stop();
    await rm(directory, { recursive: true, force: true });
  });
  if (savedData) await writeFile(file, JSON.stringify(savedData), 'utf8');
  await start();
  return {
    async restart() {
      await stop();
      await start();
    },
    async request(path, status = 200, { method = 'GET', body, token, origin } = {}) {
      const headers = origin ? { Origin: origin === 'same' ? baseUrl : origin } : {};
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (token) headers.Authorization = `Bearer ${token}`;
      const response = await fetch(`${baseUrl}${path}`, { method, headers, body: JSON.stringify(body) });
      const payload = response.status === 204 || method === 'HEAD' ? undefined : await response.json();
      if (status !== null) assert.equal(response.status, status, JSON.stringify(payload));
      return status === null ? { status: response.status, payload } : payload;
    },
  };
}

async function installRack(request, room = {}, rack = {}) {
  const roomData = await request('/api/rooms', 201, {
    method: 'POST', body: { name: '测试机房', width: 8, depth: 6, ...room },
  });
  const cabinet = await request('/api/cabinets', 201, {
    method: 'POST', body: { name: '测试机柜', x: 2, z: 0, units: 12, roomId: roomData.id, ...rack },
  });
  return { room: roomData, cabinet };
}

test('机柜和设备的边界、并发 U 位冲突、重启恢复及下架约束', async context => {
  const { request, restart } = await setup(context);
  assert.deepEqual((await request('/api/workspace')).rooms, []);
  await request('/api/rooms', 403, {
    method: 'POST', origin: 'https://external.example', body: { name: '越权写入', width: 8, depth: 6 },
  });
  const { room, cabinet } = await installRack(request);
  const rack = { name: '网络柜', roomId: room.id, x: 2.75, z: 0, rotation: 90, units: 4 };
  await request('/api/cabinets', 409, { method: 'POST', body: rack });
  const other = await request('/api/cabinets', 201, { method: 'POST', body: { ...rack, x: -2 } });
  await request(`/api/rooms/${room.id}`, 409, { method: 'PATCH', body: { width: 3 } });
  await request(`/api/rooms/${room.id}`, 409, { method: 'DELETE' });

  const equipment = { name: '服务器', typeId: 'server', cabinetId: cabinet.id, startU: 9, heightU: 3 };
  const results = await Promise.all([
    request('/api/devices', null, { method: 'POST', body: equipment }),
    request('/api/devices', null, { method: 'POST', body: equipment }),
  ]);
  assert.deepEqual(results.map(result => result.status).sort(), [201, 409]);
  const device = results.find(result => result.status === 201).payload;
  const contiguous = await request('/api/devices', 201, { method: 'POST', body: { ...equipment, startU: 12, heightU: 1 } });
  await request('/api/devices', 409, { method: 'POST', body: { ...equipment, startU: 12 } });
  await request(`/api/cabinets/${cabinet.id}`, 409, { method: 'PATCH', body: { units: 11 } });
  await request(`/api/cabinets/${cabinet.id}`, 409, { method: 'DELETE' });

  const moved = await request(`/api/devices/${device.id}`, 200, {
    method: 'PATCH', origin: 'same', body: { cabinetId: other.id, startU: 2, name: '已迁移设备' },
  });
  await restart();
  assert.deepEqual((await request('/api/workspace')).devices, [moved, contiguous]);
  await request(`/api/devices/${device.id}`, 204, { method: 'DELETE' });
  await request(`/api/cabinets/${other.id}`, 204, { method: 'DELETE' });
  assert.deepEqual((await request('/api/workspace')).devices, [contiguous]);
  await request('/data/workspace.json', 404);
  await request('/vendor/three/build/three.module.js', 200, { method: 'HEAD' });
  await request('/demo.html', 404, { method: 'HEAD' });
  await request('/img.png', 404, { method: 'HEAD' });
  await request('/models/gltf/cabinet.glb', 404, { method: 'HEAD' });
});

test('外部遥测鉴权、阈值告警、确认、恢复及超时离线', async context => {
  const token = 'integration-test-token';
  const { request } = await setup(context, { telemetryToken: token, monitoringIntervalMs: 40, staleAfterMs: 350 });
  assert.equal((await request('/api/workspace')).telemetryEnabled, true);
  const { cabinet } = await installRack(request);
  const device = await request('/api/devices', 201, {
    method: 'POST', body: { name: '遥测设备', cabinetId: cabinet.id, typeId: 'server', startU: 2, monitorMode: 'push' },
  });
  const telemetry = { method: 'POST', token, body: { deviceId: device.id, cpu: 90 } };
  await request('/api/telemetry', 401, { ...telemetry, token: 'invalid' });
  await request('/api/telemetry', 400, { ...telemetry, body: { ...telemetry.body, cpu: 110 } });
  const initial = await request('/api/telemetry', 201, telemetry);
  assert.equal(initial.status, 'online');
  assert.equal(initial.temperature, null);
  const [highCpu] = (await request('/api/workspace')).alerts.filter(alert => alert.metric === 'cpu');
  assert.equal(highCpu.severity, 'warning');
  const acknowledge = { method: 'PATCH', body: { acknowledged: true } };
  const first = await request(`/api/alerts/${highCpu.id}`, 200, acknowledge);
  assert.ok(first.acknowledgedAt);
  assert.deepEqual(await request(`/api/alerts/${highCpu.id}`, 200, acknowledge), first);
  await request('/api/telemetry', 201, { ...telemetry, body: { ...telemetry.body, cpu: 19 } });
  assert.ok((await request('/api/workspace')).alerts.find(alert => alert.id === highCpu.id).resolvedAt);

  const deadline = Date.now() + 4000;
  let offline;
  while (!offline && Date.now() < deadline) {
    await wait(80);
    const workspace = await request('/api/workspace');
    offline = workspace.alerts.find(alert => alert.metric === 'status' && !alert.resolvedAt);
    if (offline) assert.equal(workspace.samples[device.id].at(-1).status, 'offline');
  }
  assert.ok(offline, '应产生遥测超时告警');
  await request('/api/telemetry', 201, { ...telemetry, body: { deviceId: device.id } });
  const recovered = await request('/api/workspace');
  assert.ok(recovered.alerts.find(alert => alert.id === offline.id).resolvedAt);
  assert.equal(recovered.samples[device.id].at(-1).status, 'online');
  await request(`/api/devices/${device.id}`, 200, { method: 'PATCH', body: { monitorMode: 'off' } });
  await request(`/api/devices/${device.id}`, 200, { method: 'PATCH', body: { monitorMode: 'push' } });
  assert.deepEqual((await request('/api/workspace')).samples[device.id], []);
});

test('相同时间戳的旧监控会话数据不会影响新会话的超时判断', () => {
  const now = 1100;
  const timestamp = new Date(now).toISOString();
  const device = { id: 'server1', monitorMode: 'push', monitorStartedAt: timestamp,
    monitorSessionId: 'first', thresholds: defaultThresholds() };
  const workspace = { devices: [device], samples: {}, alerts: [] };
  appendSample(workspace, device, { status: 'offline', temperature: null, cpu: null, power: null }, timestamp);
  device.monitorSessionId = 'next';

  assert.equal(latestModeSample(workspace, device), undefined);
  assert.deepEqual(currentSamples(workspace, device), []);
  assert.equal(collectSamples(workspace, now + 60_000, 10_000, 60_000), true);
  assert.equal(currentSamples(workspace, device).length, 1);
  assert.equal(latestModeSample(workspace, device).status, 'offline');
});

test('环境设施布局、遥测、告警升级和恢复及持久化', async context => {
  const token = 'facility-test-token';
  const { request, restart } = await setup(context, { telemetryToken: token });
  const addRoom = name => request('/api/rooms', 201, { method: 'POST', body: { name, width: 8, depth: 6 } });
  const room = await addRoom('设施机房');
  const otherRoom = await addRoom('迁移目标');
  const fields = { roomId: room.id, type: 'sensor', name: '温湿度记录仪', x: 3.75, z: 0, monitorMode: 'push' };
  await request('/api/facilities', 409, { method: 'POST', body: { ...fields, x: 3.99 } });
  const facility = await request('/api/facilities', 201, { method: 'POST', body: fields });
  assert.equal(facility.status, 'unknown');
  assert.deepEqual(facility.thresholds, { temperature: 28, humidity: 65 });
  await request(`/api/rooms/${room.id}`, 409, { method: 'PATCH', body: { width: 7 } });
  await request(`/api/rooms/${room.id}`, 409, { method: 'DELETE' });

  const send = (values, status = 201, credentials = token) => request('/api/telemetry', status, {
    method: 'POST', token: credentials, body: { facilityId: facility.id, ...values },
  });
  await send({ humidity: 63 }, 401, 'invalid');
  await send({ humidity: 105 }, 400);
  await send({ deviceId: 'server1', humidity: 60 }, 400);
  assert.equal((await send({ temperature: 29, humidity: 54 })).status, 'warning');
  const warning = (await request('/api/workspace')).alerts.find(alert => alert.facilityId === facility.id);
  assert.equal(warning.metric, 'temperature');
  assert.equal(warning.deviceId, undefined);
  const acknowledged = await request(`/api/alerts/${warning.id}`, 200, { method: 'PATCH', body: {} });
  assert.ok(acknowledged.acknowledgedAt);
  assert.equal((await send({ temperature: 35, humidity: 78 })).status, 'critical');
  const critical = (await request('/api/workspace')).alerts.find(alert => alert.id === warning.id);
  assert.equal(critical.severity, 'critical');
  assert.equal(critical.acknowledgedAt, null);
  assert.equal((await send({ status: 'offline' })).status, 'offline');
  assert.equal((await send({ temperature: 23, humidity: 49 })).status, 'normal');

  const moved = await request(`/api/facilities/${facility.id}`, 200, {
    method: 'PATCH', body: { roomId: otherRoom.id, x: 1.2, z: 1.5 },
  });
  await request(`/api/rooms/${room.id}`, 204, { method: 'DELETE' });
  await restart();
  const snapshot = await request('/api/workspace');
  assert.deepEqual(snapshot.facilities, [moved]);
  assert.deepEqual(snapshot.facilitySamples[facility.id].map(reading => reading.status), ['warning', 'critical', 'offline', 'normal']);
  assert.ok(snapshot.alerts.filter(alert => alert.facilityId === facility.id).every(alert => alert.resolvedAt));
  await request(`/api/facilities/${facility.id}`, 204, { method: 'DELETE' });
  await request(`/api/rooms/${otherRoom.id}`, 204, { method: 'DELETE' });
  const removed = await request('/api/workspace');
  assert.deepEqual(removed.facilities, []);
  assert.deepEqual(removed.facilitySamples, {});
  assert.deepEqual(removed.alerts, []);
});

test('设施未在宽限期内上报时只生成一条离线记录和告警', () => {
  const now = 10_000;
  const interval = 1_000;
  const staleAfter = 5_000;
  const sensor = { id: 'logger', type: 'sensor', monitorMode: 'push', monitorSessionId: 'setup',
    monitorStartedAt: new Date(now).toISOString(), thresholds: defaultThresholds(ENVIRONMENT_METRICS) };
  const workspace = { devices: [], facilities: [sensor], facilitySamples: {}, alerts: [] };
  assert.equal(collectSamples(workspace, now + staleAfter - 1, interval, staleAfter), false);
  assert.equal(collectSamples(workspace, now + staleAfter, interval, staleAfter), true);
  assert.equal(collectSamples(workspace, now + staleAfter * 2, interval, staleAfter), false);
  assert.equal(workspace.facilitySamples[sensor.id].length, 1);
  assert.equal(workspace.facilitySamples[sensor.id][0].status, 'offline');
  assert.equal(workspace.alerts.length, 1);
  assert.equal(workspace.alerts[0].facilityId, sensor.id);
  assert.equal(workspace.alerts[0].severity, 'critical');
});

test('仅为已知演示机房一次性迁移环境设施并保留用户资产', async context => {
  const saved = createWorkspace(true, Date.now(), 10_000);
  saved.version = 1;
  delete saved.facilities;
  delete saved.facilitySamples;
  saved.alerts = saved.alerts.filter(alert => alert.deviceId);
  saved.rooms.push({ id: 'custom', name: '现场机房', location: '自定义地点', width: 8, depth: 6, notes: '' });
  const { request, restart } = await setup(context, { seedDemo: true }, saved);
  const migrated = await request('/api/workspace');
  assert.deepEqual(migrated.rooms, saved.rooms);
  assert.equal(migrated.devices.length, saved.devices.length);
  assert.deepEqual(new Set(migrated.facilities.map(facility => facility.roomId)), new Set(['east', 'backup']));
  assert.deepEqual(new Set(migrated.facilities.map(facility => facility.status)), new Set(['normal', 'warning', 'critical', 'offline']));
  assert.ok(migrated.alerts.some(alert => alert.facilityId && alert.resolvedAt));
  const removed = migrated.facilities[0];
  await request(`/api/facilities/${removed.id}`, 204, { method: 'DELETE' });
  await restart();
  const restarted = await request('/api/workspace');
  assert.equal(restarted.facilities.length, migrated.facilities.length - 1);
  assert.ok(restarted.facilities.every(facility => facility.id !== removed.id));
});

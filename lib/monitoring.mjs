import { randomUUID } from 'node:crypto';

export const METRICS = {
  temperature: { label: '温度', unit: '°C', min: -100, max: 200, defaultThreshold: 45 },
  cpu: { label: 'CPU 使用率', unit: '%', min: 0, max: 100, defaultThreshold: 90 },
  power: { label: '功率', unit: ' W', min: 0, max: 100000, defaultThreshold: 800 },
};
export const ENVIRONMENT_METRICS = {
  temperature: { ...METRICS.temperature, defaultThreshold: 28, criticalDelta: 5 },
  humidity: { label: '相对湿度', unit: '% RH', min: 0, max: 100, defaultThreshold: 65, criticalDelta: 10 },
};

export const defaultThresholds = (metrics = METRICS) => Object.fromEntries(
  Object.entries(metrics).map(([key, metric]) => [key, metric.defaultThreshold]),
);

function inCurrentSession(device, sample) {
  if (device.monitorSessionId) return sample.monitorSessionId === device.monitorSessionId;
  return !device.monitorStartedAt || sample.timestamp >= device.monitorStartedAt;
}

export function latestModeSample(workspace, device, historyKey = 'samples') {
  const latest = workspace[historyKey][device.id]?.at(-1);
  return latest && inCurrentSession(device, latest) ? latest : undefined;
}

export function currentSamples(workspace, device, historyKey = 'samples') {
  if (device.monitorMode === 'off') return [];
  return (workspace[historyKey][device.id] ?? [])
    .filter(sample => inCurrentSession(device, sample))
    .map(({ monitorSessionId, ...sample }) => sample);
}

function setAlarm(workspace, source, metric, message, timestamp, severity = 'warning') {
  const [key, id] = source;
  const active = workspace.alerts.find(alert =>
    alert[key] === id && alert.metric === metric && !alert.resolvedAt,
  );
  if (message && !active) {
    workspace.alerts.push({
      id: randomUUID(),
      [key]: id,
      metric,
      severity,
      message,
      openedAt: timestamp,
      resolvedAt: null,
      acknowledgedAt: null,
    });
  } else if (!message && active) {
    active.resolvedAt = timestamp;
  } else if (active && active.severity !== severity) {
    active.severity = severity;
    active.message = message;
    if (severity === 'critical') active.acknowledgedAt = null;
  }
}

export function evaluateSample(workspace, device, sample, timestamp) {
  const source = ['deviceId', device.id];
  setAlarm(workspace, source, 'status', sample?.status === 'offline' ? '设备离线或遥测超时' : null, timestamp, 'critical');
  for (const [key, metric] of Object.entries(METRICS)) {
    const limit = device.thresholds[key];
    const value = sample?.[key];
    if (limit != null && (sample?.status === 'offline' || (sample && value == null))) continue;
    const overLimit = value != null && limit != null && value >= limit;
    const message = overLimit ? `${metric.label} ${value}${metric.unit} 达到阈值 ${limit}${metric.unit}` : null;
    setAlarm(workspace, source, key, message, timestamp);
  }
}

export function evaluateFacilitySample(workspace, facility, sample, timestamp) {
  const source = ['facilityId', facility.id];
  setAlarm(workspace, source, 'status', sample?.status === 'offline' ? '设施离线或遥测超时' : null, timestamp, 'critical');
  for (const [key, metric] of Object.entries(ENVIRONMENT_METRICS)) {
    const limit = facility.thresholds[key];
    const value = sample?.[key];
    if (limit != null && (sample?.status === 'offline' || (sample && value == null))) continue;
    if (value == null || limit == null || value < limit) {
      setAlarm(workspace, source, key, null, timestamp);
      continue;
    }
    const criticalLevel = limit + metric.criticalDelta;
    const severity = value >= criticalLevel ? 'critical' : 'warning';
    const triggeredLevel = severity === 'critical' ? criticalLevel : limit;
    setAlarm(workspace, source, key, `${metric.label} ${value}${metric.unit} 达到阈值 ${triggeredLevel}${metric.unit}`, timestamp, severity);
  }
}

export function facilityStatus(workspace, facility, sample) {
  if (!sample || facility.monitorMode === 'off') return 'unknown';
  if (sample.status === 'offline') return 'offline';
  const active = workspace.alerts.filter(alert => alert.facilityId === facility.id && !alert.resolvedAt);
  if (active.some(alert => alert.severity === 'critical')) return 'critical';
  return active.length ? 'warning' : 'normal';
}

function appendReading(workspace, device, fields, timestamp, historyKey) {
  const sample = { ...fields, timestamp };
  const history = workspace[historyKey][device.id] ??= [];
  const session = device.monitorSessionId;
  history.push(session ? { ...sample, monitorSessionId: session } : sample);
  if (history.length > 180) history.splice(0, history.length - 180);
  const resolved = workspace.alerts.filter(alert => alert.resolvedAt);
  if (resolved.length > 500) {
    resolved.sort((a, b) => a.resolvedAt.localeCompare(b.resolvedAt));
    const expired = new Set(resolved.slice(0, resolved.length - 500).map(alert => alert.id));
    workspace.alerts = workspace.alerts.filter(alert => !expired.has(alert.id));
  }
  return sample;
}

export function appendSample(workspace, device, fields, timestamp) {
  evaluateSample(workspace, device, fields, timestamp);
  return appendReading(workspace, device, fields, timestamp, 'samples');
}

export function appendFacilitySample(workspace, facility, fields, timestamp) {
  evaluateFacilitySample(workspace, facility, fields, timestamp);
  return appendReading(workspace, facility, { ...fields, status: facilityStatus(workspace, facility, fields) }, timestamp, 'facilitySamples');
}

export function offlineSample() {
  return { status: 'offline', temperature: null, cpu: null, power: null };
}

export function offlineFacilitySample() {
  return { status: 'offline', temperature: null, humidity: null };
}

export function demoSample(device, timestamp, intervalMs) {
  const index = [...device.id].reduce((total, char) => total + char.charCodeAt(0), 0);
  const phase = Date.parse(timestamp) / intervalMs / 4 + index;
  const signal = Math.sin(phase);
  const profile = {
    server: [36, 58, 285],
    network: [29, 25, 85],
    storage: [34, 45, 390],
    power: [30, 20, 550],
    patch: [24, 12, 30],
  }[device.typeId];
  return {
    status: 'online',
    temperature: Number((profile[0] + signal * 3).toFixed(1)),
    cpu: Math.round(profile[1] + signal * 18 * profile[1] / 50),
    power: Math.round(profile[2] * (1 + signal * 0.14)),
  };
}

export function demoFacilitySample(facility, timestamp, intervalMs) {
  const elapsedMs = Date.parse(timestamp) - Date.parse(facility.monitorStartedAt);
  const sampleNumber = elapsedMs / intervalMs;
  const profiles = { sensor: [24, 51], cooling: [22, 49], power: [26, 47] };
  const [temperature, humidity, event] = facility.demoProfile ?? profiles[facility.type];
  if (event === 'offline' && sampleNumber >= 19) return offlineFacilitySample();
  const phase = Date.parse(timestamp) / intervalMs / 3 + facility.x;
  const recoveredPeak = event === 'recovered' && sampleNumber >= 5 && sampleNumber < 10 ? 10 : 0;
  return {
    status: 'online',
    temperature: Number((temperature + recoveredPeak + Math.sin(phase) * 0.6).toFixed(1)),
    humidity: Number((humidity + Math.sin(phase / 2) * 1.8).toFixed(1)),
  };
}

function staleReading(workspace, asset, historyKey, now, staleAfterMs) {
  const latest = latestModeSample(workspace, asset, historyKey);
  const since = latest?.timestamp ?? asset.monitorStartedAt;
  return latest?.status !== 'offline' && now - Date.parse(since) >= staleAfterMs;
}

export function collectSamples(workspace, now, intervalMs, staleAfterMs) {
  const timestamp = new Date(now).toISOString();
  let changed = false;
  for (const device of workspace.devices) {
    if (device.monitorMode === 'demo') {
      appendSample(workspace, device, demoSample(device, timestamp, intervalMs), timestamp);
      changed = true;
    } else if (device.monitorMode === 'push' && staleReading(workspace, device, 'samples', now, staleAfterMs)) {
      appendSample(workspace, device, offlineSample(), timestamp);
      changed = true;
    }
  }
  for (const facility of workspace.facilities ?? []) {
    if (facility.monitorMode === 'demo') {
      appendFacilitySample(workspace, facility, demoFacilitySample(facility, timestamp, intervalMs), timestamp);
      changed = true;
    } else if (facility.monitorMode === 'push' && staleReading(workspace, facility, 'facilitySamples', now, staleAfterMs)) {
      appendFacilitySample(workspace, facility, offlineFacilitySample(), timestamp);
      changed = true;
    }
  }
  return changed;
}

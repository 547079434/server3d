import { facilityTypes } from './room-monitor.js';
import { escapeHtml as html, unitRange } from './ui.js';

const monitorModes = { demo: '模拟采集', push: '外部上报', off: '监控已停用' };
const monitorStates = { online: '在线', warning: '预警', critical: '严重', offline: '离线', pending: '等待数据', disabled: '未监控' };
const deviceMetrics = ['temperature', 'cpu', 'power'];
const facilityMetrics = ['temperature', 'humidity'];
const metrics = {
    temperature: { label: '温度', unit: '°C' },
    cpu: { label: 'CPU', unit: '%' },
    power: { label: '功率', unit: 'W' },
    humidity: { label: '湿度', unit: '%RH' }
};
const numberFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const timeFormat = new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

function formatTime(timestamp) {
    const time = timestamp ? new Date(timestamp) : null;
    return time && Number.isFinite(time.getTime()) ? timeFormat.format(time) : '—';
}

function formatMetric(value, unit) {
    return Number.isFinite(value) ? `${numberFormat.format(value)} ${unit}` : '—';
}

function recentSamples(series, asset) {
    if (asset.monitorMode === 'off') return [];
    const start = Date.parse(asset.monitorStartedAt);
    return (series?.[asset.id] ?? [])
        .filter(sample => !Number.isFinite(start) || Date.parse(sample.timestamp) >= start)
        .slice(-16);
}

function monitorStatus(mode, state, activeAlerts) {
    if (mode === 'off') return 'disabled';
    if (state === 'offline') return 'offline';
    if (state === 'critical' || activeAlerts.some(alert => alert.severity === 'critical')) return 'critical';
    if (state === 'warning' || activeAlerts.length) return 'warning';
    return state === 'online' || state === 'normal' ? 'online' : 'pending';
}

function assetAlerts(workspace, idKey, id) {
    return workspace.alerts.filter(alert => alert[idKey] === id).sort((a, b) =>
        Number(Boolean(a.resolvedAt)) - Number(Boolean(b.resolvedAt)) ||
        Number(b.severity === 'critical') - Number(a.severity === 'critical') ||
        Date.parse(b.openedAt) - Date.parse(a.openedAt)
    );
}

function metricHistory(key, samples) {
    const { label, unit } = metrics[key];
    const points = samples.filter(sample => Number.isFinite(sample[key]));
    if (!points.length) return '<span class="ops-history-empty">暂无历史</span>';

    const values = points.map(sample => sample[key]);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const summary = `${label}最近 ${points.length} 个有效采样，${formatMetric(min, unit)} 至 ${formatMetric(max, unit)}`;
    return `<span class="ops-history" role="img" aria-label="${summary}" title="${summary}">${samples.map(sample => {
        const value = sample[key];
        if (!Number.isFinite(value)) return '<i class="is-gap"></i>';
        const scale = max === min ? 0.5 : (value - min) / (max - min);
        const title = `${formatTime(sample.timestamp)} · ${formatMetric(value, unit)}`;
        return `<i title="${title}" style="--sample-height:${Math.round(20 + scale * 80)}%"></i>`;
    }).join('')}</span>`;
}

function inspectorMetric(key, latest, samples, threshold) {
    const { label, unit } = metrics[key];
    const value = latest?.[key];
    const exceeded = Number.isFinite(value) && Number.isFinite(threshold) && value >= threshold;
    return `<div class="ops-metric ops-metric--${key}${exceeded ? ' is-exceeded' : ''}">
        <span>${label}</span><strong>${formatMetric(value, unit)}</strong>
        <small>${Number.isFinite(threshold) ? `阈值 ${formatMetric(threshold, unit)}` : '无阈值'}</small>
        ${metricHistory(key, samples)}
    </div>`;
}

function inspectorAlerts(alerts, activeCount) {
    return `<div class="ops-alerts">
        <div class="ops-line-heading"><h3>最近告警</h3><span>${activeCount ? `${activeCount} 条未恢复` : '无未恢复告警'}</span></div>
        ${alerts.length ? `<ul>${alerts.slice(0, Math.max(3, activeCount)).map(alert => {
            const severity = alert.severity === 'critical' ? 'critical' : 'warning';
            const state = alert.resolvedAt ? '已恢复' : alert.acknowledgedAt ? '已确认' : '待确认';
            const ack = !alert.resolvedAt && !alert.acknowledgedAt
                ? `<button class="ops-text-button" type="button" aria-label="确认告警：${html(alert.message)}" data-action="ack-alert" data-id="${html(alert.id)}">确认</button>`
                : '';
            return `<li class="${alert.resolvedAt ? 'recovered' : severity}">
                <i aria-hidden="true"></i>
                <div><strong>${html(alert.message)}</strong>
                    <small>${severity === 'critical' ? '严重' : '预警'} · ${state} · ${formatTime(alert.openedAt)}</small></div>
                ${ack}
            </li>`;
        }).join('')}</ul>` : ''}
    </div>`;
}

function renderAssetInspector({ asset, kind, kindName, facts, alerts, samples, latest, metricKeys, editLabel }) {
    const active = alerts.filter(alert => !alert.resolvedAt);
    const status = monitorStatus(asset.monitorMode, latest?.status, active);
    return `<section class="ops-inspector" aria-label="${kind === 'device' ? '设备详情' : '设施详情'}">
        <div class="ops-identity">
            <div><h2>${html(asset.name)}</h2><span>${html(kindName)} · ${html(monitorModes[asset.monitorMode] ?? '未配置')}</span></div>
            <span class="ops-status ${status}">${monitorStates[status]}</span>
        </div>
        <div class="ops-line-heading ops-metric-heading">
            <h3>实时指标</h3>
            <span>${latest?.timestamp ? html(formatTime(latest.timestamp)) : '暂无采样'}</span>
        </div>
        <div class="ops-metrics" style="--metric-count:${metricKeys.length}" aria-label="实时指标和近期采样">
            ${metricKeys.map(key => inspectorMetric(key, latest, samples, asset.thresholds?.[key])).join('')}
        </div>
        ${inspectorAlerts(alerts, active.length)}
        <div class="ops-line-heading ops-facts-heading">
            <h3>资产信息</h3>
            <button class="ops-text-button" type="button" data-action="edit-${kind}" data-id="${html(asset.id)}">${editLabel}</button>
        </div>
        <dl class="ops-facts">
            ${facts.map(([label, value]) => `<div><dt>${label}</dt><dd>${html(value || '—')}</dd></div>`).join('')}
        </dl>
        ${asset.notes ? `<p class="ops-note"><span>备注</span> ${html(asset.notes)}</p>` : ''}
    </section>`;
}

export function renderDeviceInspector(device, workspace) {
    const cabinet = workspace.cabinets.find(item => item.id === device.cabinetId);
    const room = workspace.rooms.find(item => item.id === cabinet?.roomId);
    const type = workspace.types.find(item => item.id === device.typeId);
    const samples = recentSamples(workspace.samples, device);
    return renderAssetInspector({
        asset: device, kind: 'device', kindName: type?.name ?? '在架设备',
        samples, latest: samples.at(-1), metricKeys: deviceMetrics, editLabel: '编辑设备',
        alerts: assetAlerts(workspace, 'deviceId', device.id),
        facts: [
            ['机房 / 机柜', [room?.name, cabinet?.name].filter(Boolean).join(' / ')],
            ['机柜 U 位', `${unitRange(device)} · ${device.heightU}U`],
            ['管理地址', device.ip], ['序列号', device.serial], ['设备 ID', device.id]
        ]
    });
}

export function renderFacilityInspector(facility, workspace) {
    const room = workspace.rooms.find(item => item.id === facility.roomId);
    const samples = recentSamples(workspace.facilitySamples, facility);
    const latest = samples.at(-1) ?? (facility.updatedAt && facility.monitorMode !== 'off' ? {
        temperature: facility.temperature, humidity: facility.humidity,
        timestamp: facility.updatedAt, status: facility.status
    } : undefined);
    return renderAssetInspector({
        asset: facility, kind: 'facility', kindName: facilityTypes[facility.type] ?? '环境设施',
        samples, latest, metricKeys: facilityMetrics, editLabel: '编辑设施',
        alerts: assetAlerts(workspace, 'facilityId', facility.id),
        facts: [
            ['所属机房', room?.name],
            ['场景坐标', `X ${numberFormat.format(facility.x)} m / Z ${numberFormat.format(facility.z)} m`],
            ['设施 ID', facility.id]
        ]
    });
}

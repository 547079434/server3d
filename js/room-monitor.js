import { escapeHtml as html } from "./ui.js";

export const facilityTypes = Object.freeze({ sensor: "温湿度记录仪", cooling: "精密空调", power: "供电设施" });

const statusLabels = Object.freeze({ normal: "正常", warning: "预警", critical: "严重", offline: "离线", unknown: "未采样" });
const format = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });
const sensorValue = (value, suffix) => Number.isFinite(value) ? `${format.format(value)} ${suffix}` : "—";

function facilityRow(item) {
    const level = Object.hasOwn(statusLabels, item.status) ? item.status : "unknown";
    const readings = ["normal", "warning", "critical"].includes(level) && Number.isFinite(item.temperature)
        ? `${sensorValue(item.temperature, "°C")}${Number.isFinite(item.humidity) ? ` · ${sensorValue(item.humidity, "%RH")}` : ""}`
        : facilityTypes[item.type];
    return `<button type="button" class="facility-row" data-action="locate-facility" data-id="${html(item.id)}">
        <span class="facility-glyph ${html(item.type)}" aria-hidden="true"></span>
        <span class="facility-name"><strong>${html(item.name)}</strong><small>${html(readings)}</small></span>
        <span class="facility-status ${level}"><i class="dot ${level}"></i>${statusLabels[level]}</span>
    </button>`;
}

export function getRoomAlerts(workspace, equipment, facilities) {
    const assets = new Map([...equipment, ...facilities].map(asset => [asset.id, asset]));
    const alerts = workspace.alerts.filter(alert => assets.has(alert.facilityId ?? alert.deviceId))
        .sort((first, second) => Number(Boolean(first.resolvedAt)) - Number(Boolean(second.resolvedAt))
            || Number(second.severity === "critical") - Number(first.severity === "critical")
            || second.openedAt.localeCompare(first.openedAt));
    return { assets, alerts };
}

function alertRow(item, asset) {
    const level = item.severity === "critical" ? "critical" : "warning";
    const marker = item.resolvedAt ? "online" : level;
    const status = item.resolvedAt ? "已恢复" : item.acknowledgedAt ? "已确认" : null;
    return `<li class="scene-alarm ${item.resolvedAt ? "resolved" : level}">
        <button type="button" class="alarm-location" data-action="${item.facilityId ? "locate-facility" : "locate-device"}" data-id="${html(asset.id)}">
            <span><i class="dot ${marker}"></i><strong>${html(asset.name)}</strong></span>
            <small>${html(item.message)}</small>
        </button>
        ${status ? `<small class="alarm-state">${status}</small>` :
        `<button type="button" class="confirm-alert" aria-label="确认${html(asset.name)}的告警" data-action="ack-alert" data-id="${html(item.id)}">确认</button>`}
    </li>`;
}

function readings(facilities) {
    const sensors = facilities.filter(item => item.type === "sensor" && ["normal", "warning", "critical"].includes(item.status));
    const values = key => sensors.map(item => item[key]).filter(Number.isFinite);
    const average = nums => nums.length ? nums.reduce((sum, value) => sum + value, 0) / nums.length : null;
    return `<div class="monitor-readings">
        <div><span>平均温度</span><strong>${sensorValue(average(values("temperature")), "°C")}</strong></div>
        <div><span>平均湿度</span><strong>${sensorValue(average(values("humidity")), "%RH")}</strong></div>
    </div>`;
}

export function renderRoomMonitor({ room, rack, facilities, selectedFacility, facilityDetails, report, alertView, expanded }) {
    if (!room) return '<div class="inspector-heading"><h2>机房态势</h2></div><p class="inspector-empty">创建机房后可添加环境设施与监控。</p>';
    if (selectedFacility) {
        return `<div class="inspector-heading"><div><span class="section-label">机房态势</span><h2>设施详情</h2></div>
            <button type="button" class="button small" data-action="clear-facility">返回总览</button></div>
            <div class="inspector-scroll facility-details">${facilityDetails}</div>`;
    }

    const { alerts, assets } = report;
    const active = alerts.filter(item => !item.resolvedAt);
    const resolved = alerts.filter(item => item.resolvedAt);
    const visible = alertView === "resolved" ? resolved : active;
    const demo = facilities.some(item => item.monitorMode === "demo");
    return `<div class="inspector-heading"><h2>机房态势</h2>
        ${demo ? '<span class="data-mode"><i class="dot online"></i>含演示数据</span>' : ""}</div>
        <div class="inspector-scroll room-monitor-scroll">
            ${readings(facilities)}
            <section class="monitor-section" aria-label="机房告警">
                <div class="monitor-subheading"><h3>机房告警</h3>
                    ${visible.length > 3 ? `<button type="button" class="text-button" data-action="expand-alerts" aria-expanded="${expanded}">${expanded ? "收起" : "展开全部"}</button>` : ""}
                </div>
                <div class="alert-filter" aria-label="告警状态">
                    <button type="button" data-action="alert-view" data-view="active" aria-pressed="${alertView === "active"}">进行中 <span>${active.length}</span></button>
                    <button type="button" data-action="alert-view" data-view="resolved" aria-pressed="${alertView === "resolved"}">已恢复 <span>${resolved.length}</span></button>
                </div>
                ${visible.length ? `<ul class="scene-alarms">${visible.slice(0, expanded ? undefined : 3).map(item =>
                    alertRow(item, assets.get(item.facilityId ?? item.deviceId))).join("")}</ul>`
                    : `<p class="monitor-empty">${alertView === "resolved" ? "暂无已恢复告警" : "暂无活跃告警"}</p>`}
            </section>
            <section class="monitor-section" aria-label="环境设施">
                <div class="monitor-subheading"><h3>环境设施 <span>${facilities.length}</span></h3>
                    <button type="button" class="text-button" data-action="new-facility">＋ 新建设施</button></div>
                <div class="facility-list">${facilities.map(facilityRow).join("") || '<p class="monitor-empty">暂无环境设施</p>'}</div>
            </section>
        </div>
        ${rack ? `<div class="monitor-rack">
            <div><small>选中机柜</small><strong>${html(rack.name)} <span>${rack.units}U</span></strong></div>
            <button type="button" class="button small scene-back" data-action="show-rack">查看机柜</button></div>` : ""}`;
}

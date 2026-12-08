import { renderDeviceInspector, renderFacilityInspector } from "./operations.js";
import { createEditor } from "./editor.js";
import { escapeHtml as html, request, unitRange, unitTotal } from "./ui.js";
import { renderRoomMonitor, getRoomAlerts } from "./room-monitor.js";

const $ = selector => document.querySelector(selector);
const empty = { rooms: [], cabinets: [], devices: [], types: [], samples: {}, alerts: [], facilities: [], facilitySamples: {} };
const state = {
    data: empty, roomId: null, cabinetId: null, deviceId: null, facilityId: null, slot: null,
    mode: "room", layer: "overview", alertView: "active", alertsExpanded: false, ready: false
};
const layers = new Set(["overview", "thermal", "alarms"]);
const roomList = $("#room-list");
const assetSearch = $("#asset-search");
const inspector = $("#inspector");
const sceneContainer = $("#scene");
const connection = $("#connection");
const serviceError = $("#service-error");
const toast = $("#toast");
const rackScroll = new Map();
let scene;
let revision = 0;
let toastTimer;
let refreshing = false;

const room = () => state.data.rooms.find(({ id }) => id === state.roomId);
const cabinet = () => state.data.cabinets.find(({ id }) => id === state.cabinetId);
const device = () => state.data.devices.find(({ id }) => id === state.deviceId);
const roomCabinets = () => state.data.cabinets.filter(({ roomId }) => roomId === state.roomId);
const roomFacilities = () => state.data.facilities.filter(({ roomId }) => roomId === state.roomId);
const facility = () => roomFacilities().find(({ id }) => id === state.facilityId);
const inCabinet = id => state.data.devices.filter(({ cabinetId }) => cabinetId === id);

function announce(message, isError = false) {
    clearTimeout(toastTimer);
    toast.textContent = message;
    toast.classList.toggle("error", isError);
    toast.hidden = false;
    toastTimer = setTimeout(() => { toast.hidden = true; }, 4500);
}

function normalizeSelection() {
    if (!room()) state.roomId = state.data.rooms[0]?.id ?? null;
    const racks = roomCabinets();
    if (!racks.some(({ id }) => id === state.cabinetId)) {
        state.mode = "room";
        state.cabinetId = racks[0]?.id ?? null;
        state.slot = null;
    }
    const installed = inCabinet(state.cabinetId);
    if (!installed.some(({ id }) => id === state.deviceId)) state.deviceId = null;
    if (!facility()) state.facilityId = null;
    if (state.slot > cabinet()?.units || installed.some(({ startU, heightU }) =>
        state.slot >= startU && state.slot < startU + heightU)) state.slot = null;
}

function restoreFocus(container, focused) {
    if (!focused?.action) return;
    [...container.querySelectorAll("[data-action]")].find(({ dataset }) =>
        dataset.action === focused.action && dataset.id === focused.id &&
        dataset.slot === focused.slot && dataset.view === focused.view
    )?.focus({ preventScroll: true });
}

function sidebarResults(query) {
    const { rooms, cabinets, devices } = state.data;
    const cabinetById = new Map(cabinets.map(item => [item.id, item]));
    const roomById = new Map(rooms.map(item => [item.id, item]));
    const matches = (...parts) => parts.some(part => String(part ?? "").toLocaleLowerCase().includes(query));
    const categories = [
        ["机房", "select-room", rooms.filter(item => matches(item.name, item.location))
            .map(item => [item.id, item.name, item.location])],
        ["机柜", "select-rack", cabinets.filter(item => matches(item.name, item.notes))
            .map(item => [item.id, item.name, `${roomById.get(item.roomId)?.name ?? ""} · ${item.units}U`])],
        ["在架设备", "locate-device", devices.filter(item => matches(item.name, item.serial, item.ip))
            .map(item => [item.id, item.name, `${cabinetById.get(item.cabinetId)?.name ?? ""} · ${unitRange(item)}`])]
    ];
    return categories.filter(([, , values]) => values.length).map(([title, action, values]) =>
        `<div class="search-group"><h3>${title} <small>${values.length}</small></h3>${values.map(([id, name, meta]) =>
            `<button type="button" class="search-result" data-action="${action}" data-id="${html(id)}">
                <strong>${html(name)}</strong><small>${html(meta)}</small></button>`).join("")}</div>`
    ).join("") || '<p class="sidebar-empty">没有匹配的资产</p>';
}

function renderSidebar() {
    const focused = roomList.contains(document.activeElement) ? document.activeElement.dataset : null;
    const query = assetSearch.value.trim().toLocaleLowerCase();
    roomList.innerHTML = query ? sidebarResults(query) : state.data.rooms.map(item => {
        const active = item.id === state.roomId;
        const racks = state.data.cabinets.filter(({ roomId }) => roomId === item.id);
        return `<div class="room-group">
            <button type="button" class="room-choice ${active ? "active" : ""}" data-action="select-room" data-id="${html(item.id)}" aria-expanded="${active}">
                <span class="room-symbol" aria-hidden="true"></span><span>${html(item.name)}</span><small>${racks.length}</small>
            </button>
            ${active ? `<div class="rack-list">${racks.map(rack => `<button type="button" class="rack-choice ${rack.id === state.cabinetId ? "active" : ""}"
                data-action="select-rack" data-id="${html(rack.id)}" aria-pressed="${rack.id === state.cabinetId}">
                <span class="rack-symbol" aria-hidden="true"></span><span>${html(rack.name)}</span><small>${rack.units}U</small>
            </button>`).join("") || '<p>暂无机柜</p>'}</div>` : ""}
        </div>`;
    }).join("") || `<p class="sidebar-empty">${state.ready ? "暂无机房" : "正在读取机房"}</p>`;
    restoreFocus(roomList, focused);
}

function renderRoomHeading() {
    const item = room();
    const rack = state.mode === "rack" ? cabinet() : null;
    $("#room-heading").innerHTML = `<div class="heading-copy">
        <div class="breadcrumbs">${rack ? `<button type="button" data-action="show-room">${html(item?.name)}</button><i>›</i><span>机柜详情</span>` : "<span>机房总览</span>"}</div>
        <h1>${html(rack?.name ?? item?.name ?? "3D 机房")}</h1>
        <p class="page-meta">${rack ? `${rack.units}U <span>·</span> ${inCabinet(rack.id).length} 台在架设备` :
        item ? `${item.location ? `${html(item.location)} <span>·</span> ` : ""}${item.width} × ${item.depth} m` : "创建机房后即可部署机柜和环境设施"}</p>
        </div><div class="heading-actions">${rack ? `<button type="button" class="button" data-action="edit-cabinet">机柜配置</button>
            <button type="button" class="button primary" data-action="new-rack-device" ${unitTotal(inCabinet(rack.id)) === rack.units ? "disabled" : ""}><span aria-hidden="true">＋</span> 安装设备</button>`
        : item ? `<button type="button" class="button" data-action="edit-room">机房配置</button>
            <button type="button" class="button primary" data-action="new-cabinet"><span aria-hidden="true">＋</span> 新建机柜</button>`
        : '<button type="button" class="button primary" data-action="new-room">新建机房</button>'}</div>`;
}

function renderStats(racks, equipment, facilities, alarms) {
    const rack = state.mode === "rack" ? cabinet() : null;
    const devices = rack ? inCabinet(rack.id) : equipment;
    const total = rack?.units ?? racks.reduce((sum, item) => sum + item.units, 0);
    const used = unitTotal(devices);
    const deviceIds = new Set(devices.map(item => item.id));
    const active = alarms.filter(item => !item.resolvedAt && (!rack || deviceIds.has(item.deviceId))).length;
    const stats = [
        rack ? ["空闲 U 位", total - used, "U", "racks"] : ["机柜", racks.length, "台", "racks"],
        ["在架设备", devices.length, "台", "devices"],
        ["容量占用", used, `/ ${total} U`, "capacity"],
        ["活跃告警", active, "条", "alarms"],
        ...(!rack ? [["环境设施", facilities.length, "个", "environment"]] : [])
    ];
    $("#room-stats").innerHTML = stats.map(([label, count, unit, glyph]) => `<div class="stat">
        <span class="stat-symbol ${glyph}" aria-hidden="true"></span><div><span class="stat-label">${label}</span>
        <div class="stat-value">${count} <small>${unit}</small></div></div></div>`).join("");
}

function rackRows(rack, devices) {
    const byUnit = new Map();
    for (const item of devices) {
        for (let unit = item.startU; unit < item.startU + item.heightU; unit++) byUnit.set(unit, item);
    }
    const rows = [];
    for (let unit = rack.units; unit >= 1; unit--) {
        const item = byUnit.get(unit);
        if (!item) {
            rows.push(`<button type="button" class="u-row empty ${unit === state.slot ? "chosen" : ""}" data-action="select-slot" data-slot="${unit}" aria-label="选择空闲 U${unit}" aria-pressed="${unit === state.slot}">
                <span class="u-index">${String(unit).padStart(2, "0")}</span><span class="u-content">空闲</span><span class="u-add" aria-hidden="true">+</span></button>`);
            continue;
        }
        const alarms = state.data.alerts.filter(alert => alert.deviceId === item.id && !alert.resolvedAt);
        const sample = item.monitorMode === "off" ? null : state.data.samples[item.id]?.at(-1);
        const health = alarms.some(alert => alert.severity === "critical") ? "critical"
            : alarms.length ? "warning" : sample?.status === "online" ? "online" : "idle";
        rows.push(`<button type="button" class="u-row populated" data-action="select-device" data-id="${html(item.id)}"
            style="--u-height:${Math.min(item.heightU, 4)}" title="${html(item.name)} · ${unitRange(item)}">
            <span class="u-index">${String(unit).padStart(2, "0")}${item.heightU > 1 ? `<small>${String(item.startU).padStart(2, "0")}</small>` : ""}</span>
            <span class="u-content">${html(item.name)}<small>${unitRange(item)}</small></span>
            <i class="dot ${health}" aria-hidden="true"></i></button>`);
        unit = item.startU;
    }
    return rows.join("");
}

function renderInspector(report) {
    const rack = cabinet();
    const focused = inspector.contains(document.activeElement) ? document.activeElement.dataset : null;
    const list = inspector.querySelector(".u-list");
    if (list) rackScroll.set(list.dataset.cabinetId, list.scrollTop);
    const activeDetail = state.mode === "rack" ? state.deviceId ?? rack?.id : state.facilityId ?? state.roomId;
    const previousDetail = inspector.dataset.detailId;
    const scroller = inspector.querySelector(".inspector-scroll");
    const previousScroll = previousDetail === activeDetail ? scroller?.scrollTop ?? 0 : 0;
    inspector.dataset.detailId = activeDetail ?? "";
    const selectedFacility = facility();
    inspector.innerHTML = state.mode === "rack" && rack ? renderRack(rack)
        : renderRoomMonitor({ room: room(), rack, facilities: roomFacilities(), selectedFacility,
            facilityDetails: selectedFacility ? renderFacilityInspector(selectedFacility, state.data) : "",
            report, alertView: state.alertView, expanded: state.alertsExpanded });
    const nextScroller = inspector.querySelector(".inspector-scroll");
    if (nextScroller) nextScroller.scrollTop = previousScroll;
    const units = inspector.querySelector(".u-list");
    if (units) units.scrollTop = rackScroll.get(units.dataset.cabinetId) ?? 0;
    restoreFocus(inspector, focused);
}

function renderRack(rack) {
    const devices = inCabinet(rack.id);
    const used = unitTotal(devices);
    const selected = device();
    const doorOpen = scene?.isDoorOpen();
    if (selected) return `<div class="inspector-heading"><div><span class="section-label">${html(rack.name)} / ${unitRange(selected)}</span>
        <h2>设备详情</h2></div><div class="inspector-actions">
            ${state.available3d && doorOpen ? '<button class="button small" type="button" data-action="toggle-door">关闭柜门</button>' : ""}
            <button class="button small scene-back" type="button" data-action="clear-device">${state.available3d ? "推回设备" : "返回 U 位"}</button>
        </div></div>
        <div class="inspector-scroll inspector-device">${renderDeviceInspector(selected, state.data)}</div>`;
    return `<div class="inspector-heading"><div><span class="section-label">机柜详情</span><h2>${html(rack.name)}</h2></div>
        <button type="button" class="button small" data-action="toggle-door" ${state.available3d ? "" : "disabled"}>${doorOpen ? "关闭柜门" : "打开柜门"}</button></div>
        <div class="capacity"><div><span>容量占用</span><strong>${used} <small>/ ${rack.units} U</small></strong></div>
            <progress max="${rack.units}" value="${used}" aria-label="机柜容量占用"></progress></div>
        <div class="u-heading"><h3>U 位布局</h3><span>自下而上编号</span></div>
        <div class="u-list" data-cabinet-id="${html(rack.id)}" aria-label="从上至下排列的 U 位">${rackRows(rack, devices)}</div>
        <div class="inspector-foot"><button class="button primary" type="button" data-action="new-rack-device" ${used === rack.units ? "disabled" : ""}>
        ${state.slot ? `在 U${state.slot} 安装设备` : "＋ 安装设备"}</button></div>`;
}

const dotLegend = '<span><i class="dot online"></i>正常</span><span><i class="dot warning"></i>预警</span><span><i class="dot critical"></i>严重</span><span><i class="dot idle"></i>离线 / 未采样</span>';
const heatLegend = `<span><i class="dot heat-cold"></i>低于 24°C</span>
    <span><i class="dot heat-normal"></i>24–&lt;28°C</span>
    <span><i class="dot heat-warm"></i>28–&lt;32°C</span>
    <span><i class="dot heat-hot"></i>32°C 及以上</span>`;

function updateScene(racks, equipment, facilities) {
    scene?.setData({ room: room() ?? null, cabinets: racks, devices: equipment, types: state.data.types,
        samples: state.data.samples, alerts: state.data.alerts, facilities });
    scene?.setMode(state.mode);
    scene?.setSelection({ cabinetId: state.cabinetId, deviceId: state.deviceId, slot: state.slot, facilityId: state.facilityId });
    scene?.setLayer(state.layer);
    const rackMode = state.mode === "rack";
    $("#scene-title").textContent = rackMode ? "机柜剖视" : "空间视图";
    $("#back-to-room").hidden = !rackMode;
    $("#layer-switcher").hidden = rackMode;
    for (const button of $("#layer-switcher").querySelectorAll("button")) button.setAttribute("aria-pressed", String(button.dataset.layer === state.layer));
    const thermal = !rackMode && state.layer === "thermal";
    $("#scene-legend").innerHTML = thermal ? heatLegend : dotLegend;
    $("#scene-hint").textContent = rackMode ? "点击设备抽出 · Esc 返回机房" : "拖动旋转 · 双击机柜下钻";
    for (const button of document.querySelectorAll(".scene-tools button")) button.disabled = !state.available3d;
    const stageStatus = $("#stage-status");
    stageStatus.hidden = !room() || rackMode || state.layer === "overview";
    stageStatus.textContent = thermal ? "实时温度观测" : "当前告警位置";
}

function render(onlyRefresh = false) {
    normalizeSelection();
    const racks = roomCabinets();
    const rackIds = new Set(racks.map(({ id }) => id));
    const equipment = state.data.devices.filter(item => rackIds.has(item.cabinetId));
    const facilities = roomFacilities();
    const report = getRoomAlerts(state.data, equipment, facilities);
    const pending = report.alerts.filter(item => !item.resolvedAt && !item.acknowledgedAt);
    $("#alarm-shortcut").hidden = pending.length === 0;
    $("#alarm-shortcut").classList.toggle("has-critical", pending.some(item => item.severity === "critical"));
    $("#alarm-shortcut-label").textContent = `${pending.length} 项待确认`;
    renderSidebar();
    if (!onlyRefresh || !$("#room-heading").contains(document.activeElement)) renderRoomHeading();
    renderStats(racks, equipment, facilities, report.alerts);
    updateScene(racks, equipment, facilities);
    renderInspector(report);
}

function refreshInspector() {
    const rackIds = new Set(roomCabinets().map(({ id }) => id));
    const equipment = state.data.devices.filter(item => rackIds.has(item.cabinetId));
    renderInspector(getRoomAlerts(state.data, equipment, roomFacilities()));
}

async function refresh({ quiet = false, force = false } = {}) {
    if (refreshing && !force) return;
    refreshing = true;
    const current = ++revision;
    try {
        const data = await request("/api/workspace");
        if (current !== revision) return;
        const isFirstLoad = !state.ready;
        state.data = { ...empty, ...data };
        state.ready = true;
        connection.className = "connection connected";
        connection.lastElementChild.textContent = "服务在线";
        serviceError.hidden = true;
        if (isFirstLoad) route();
        else render(quiet);
    } catch (error) {
        if (current !== revision) return;
        connection.className = "connection disconnected";
        connection.lastElementChild.textContent = "连接中断";
        serviceError.firstElementChild.textContent = `机房数据读取失败。${error.message}`;
        serviceError.hidden = false;
        if (!quiet) render();
    } finally {
        if (current === revision) refreshing = false;
    }
}

function navigate(replace = false) {
    normalizeSelection();
    const params = new URLSearchParams();
    if (state.roomId) params.set("room", state.roomId);
    if (state.layer !== "overview") params.set("layer", state.layer);
    if (state.mode === "rack" && state.cabinetId) {
        params.set("rack", state.cabinetId);
        if (state.deviceId) params.set("device", state.deviceId);
    }
    if (state.facilityId) params.set("facility", state.facilityId);
    const target = `#room${params.size ? `?${params}` : ""}`;
    if (target !== location.hash) history[replace ? "replaceState" : "pushState"](null, "", target);
    render();
}

function selectRoomOverview(id = state.roomId) {
    if (id !== state.roomId) {
        state.cabinetId = null;
        state.alertView = "active";
        state.alertsExpanded = false;
    }
    state.roomId = id;
    state.mode = "room";
    state.deviceId = null;
    state.slot = null;
    state.facilityId = null;
    navigate();
}

function selectRack(id, drillDown = false) {
    const item = state.data.cabinets.find(item => item.id === id);
    if (!item) return;
    if (state.cabinetId !== id) {
        state.deviceId = null;
        state.slot = null;
    }
    state.cabinetId = id;
    state.roomId = item.roomId;
    state.facilityId = null;
    if (drillDown) state.mode = "rack";
    navigate();
}

function selectDevice(id) {
    const item = state.data.devices.find(item => item.id === id);
    const rack = item && state.data.cabinets.find(({ id }) => id === item.cabinetId);
    if (!rack) return;
    const inSameRack = state.mode === "rack" && rack.id === state.cabinetId;
    state.roomId = rack.roomId;
    state.cabinetId = rack.id;
    state.mode = "rack";
    state.deviceId = id;
    state.slot = null;
    state.facilityId = null;
    navigate(inSameRack);
}

function selectFacility(id) {
    const item = state.data.facilities.find(item => item.id === id);
    if (!item) return;
    if (item.roomId !== state.roomId) state.cabinetId = null;
    state.roomId = item.roomId;
    state.mode = "room";
    state.facilityId = id;
    state.deviceId = null;
    state.slot = null;
    navigate();
}

function clearDevice() {
    state.deviceId = null;
    navigate(true);
}

function selectSlot(slot) {
    state.slot = Number(slot);
    clearDevice();
    const list = inspector.querySelector(".u-list");
    const row = list?.querySelector(".u-row.chosen");
    if (!row) return;
    const bounds = row.getBoundingClientRect();
    const viewport = list.getBoundingClientRect();
    if (bounds.top < viewport.top) list.scrollTop -= viewport.top - bounds.top;
    if (bounds.bottom > viewport.bottom) list.scrollTop += bounds.bottom - viewport.bottom;
}

const editor = createEditor($("#editor"), {
    getData: () => state.data,
    context: () => ({ room: room(), cabinet: cabinet(), slot: state.slot }),
    async onSaved(kind, item, deleted) {
        if (!deleted) {
            if (kind === "rooms") {
                state.roomId = item.id;
                state.mode = "room";
            }
            if (kind === "cabinets") {
                state.cabinetId = item.id;
                state.roomId = item.roomId;
            }
            if (kind === "devices") {
                state.cabinetId = item.cabinetId;
                state.roomId = state.data.cabinets.find(({ id }) => id === item.cabinetId)?.roomId ?? state.roomId;
                state.deviceId = item.id;
                state.slot = null;
                state.mode = "rack";
            }
            if (kind === "facilities") {
                state.roomId = item.roomId;
                state.facilityId = item.id;
                state.mode = "room";
                state.deviceId = null;
            }
        }
        await refresh({ force: true });
        navigate(true);
        announce(deleted ? "已删除" : "已保存");
    }
});

const actions = {
    "new-room": () => editor.open("rooms"),
    "edit-room": () => editor.open("rooms", room()),
    "new-cabinet": () => editor.open("cabinets"),
    "edit-cabinet": () => editor.open("cabinets", cabinet()),
    "new-rack-device": () => editor.open("devices", null, state.slot),
    "edit-device": ({ id }) => editor.open("devices", state.data.devices.find(item => item.id === id)),
    "new-facility": () => editor.open("facilities"),
    "edit-facility": ({ id }) => editor.open("facilities", state.data.facilities.find(item => item.id === id)),
    "close-dialog": () => editor.close(),
    "delete-item": () => editor.confirmDelete(),
    "cancel-delete": () => editor.cancelDelete(),
    "select-room": ({ id }) => selectRoomOverview(id),
    "select-rack": ({ id }) => selectRack(id, true),
    "select-slot": ({ slot }) => selectSlot(slot),
    "select-device": ({ id }) => selectDevice(id),
    "locate-device": ({ id }) => selectDevice(id),
    "locate-facility": ({ id }) => selectFacility(id),
    "clear-device": clearDevice,
    "clear-facility": () => { state.facilityId = null; navigate(); },
    "ack-alert": async ({ id }, button) => {
        button.disabled = true;
        try {
            await request(`/api/alerts/${encodeURIComponent(id)}`, { method: "PATCH", body: {} });
            await refresh({ force: true });
            announce("告警已确认");
        } catch (error) {
            announce(error.message, true);
        } finally {
            button.disabled = false;
        }
    },
    "scene-layer": ({ layer }) => {
        if (!layers.has(layer)) return;
        state.layer = layer;
        if (layer === "alarms") {
            state.alertView = "active";
            state.alertsExpanded = true;
        }
        navigate(true);
    },
    "focus-alarms": () => {
        state.alertView = "active";
        state.alertsExpanded = true;
        state.layer = "alarms";
        selectRoomOverview();
        inspector.scrollIntoView({ block: "nearest" });
    },
    "alert-view": ({ view }) => {
        state.alertView = view;
        state.alertsExpanded = false;
        refreshInspector();
    },
    "expand-alerts": () => { state.alertsExpanded = !state.alertsExpanded; refreshInspector(); },
    "show-room": () => selectRoomOverview(),
    "show-rack": () => { if (cabinet()) selectRack(state.cabinetId, true); },
    "toggle-door": () => {
        const open = scene?.toggleDoor();
        if (open === false && state.deviceId) clearDevice();
        else refreshInspector();
    },
    "top-view": () => scene?.topView(),
    "reset-view": () => scene?.resetView(),
    "zoom-in": () => scene?.zoom(1.19),
    "zoom-out": () => scene?.zoom(0.84),
    "refresh": () => refresh({ force: true })
};

document.addEventListener("click", event => {
    const button = event.target.closest("button[data-action]");
    if (!button || button.disabled) return;
    const isSearchResult = button.classList.contains("search-result");
    if (isSearchResult) assetSearch.value = "";
    actions[button.dataset.action]?.(button.dataset, button);
    if (isSearchResult && window.matchMedia("(max-width: 820px)").matches) {
        $("#room-heading").scrollIntoView({ block: "start" });
    }
});
assetSearch.addEventListener("input", renderSidebar);

function route() {
    if (state.ready) {
        const params = new URLSearchParams(location.hash.split("?")[1]);
        const rack = state.data.cabinets.find(({ id }) => id === params.get("rack"));
        const selectedFacility = state.data.facilities.find(({ id }) => id === params.get("facility"));
        state.roomId = rack?.roomId ?? selectedFacility?.roomId ?? params.get("room") ?? state.roomId;
        state.cabinetId = rack?.id ?? state.cabinetId;
        state.mode = rack ? "rack" : "room";
        state.deviceId = rack ? params.get("device") : null;
        state.facilityId = rack ? null : selectedFacility?.id;
        state.layer = layers.has(params.get("layer")) ? params.get("layer") : "overview";
        state.slot = null;
    }
    render();
}
window.addEventListener("popstate", route);
document.addEventListener("keydown", event => {
    if (event.key === "Escape" && !$("#editor").open && state.mode === "rack") {
        selectRoomOverview();
        event.preventDefault();
    }
});
route();

import("./room-scene.js").then(({ RoomScene }) => {
    sceneContainer.replaceChildren();
    scene = new RoomScene(sceneContainer, {
        onReady: ready => { state.available3d = ready; },
        onRackSelect: selectRack,
        onRackOpen: id => selectRack(id, true),
        onDeviceSelect: selectDevice,
        onSlotSelect: selectSlot,
        onDoorChange: open => {
            if (open === false && state.deviceId) clearDevice();
            else refreshInspector();
        },
        onFacilitySelect: selectFacility
    });
    render();
}).catch(error => {
    console.error("3D 场景初始化失败", error);
    sceneContainer.innerHTML = '<p class="scene-unavailable">3D 场景加载失败，仍可使用机柜与 U 位列表。</p>';
});

void refresh();
setInterval(() => { if (!document.hidden) void refresh({ quiet: true }); }, 5000);

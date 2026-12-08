import { escapeHtml as html, request, unitRange } from "./ui.js";
import { facilityTypes } from "./room-monitor.js";

const kinds = { rooms: "机房", cabinets: "机柜", devices: "设备", facilities: "设施" };
const input = (name, value, attrs = "") => `<input name="${name}" value="${html(value)}" ${attrs}>`;
const number = (name, value, attrs) => input(name, value, `type="number" ${attrs}`);
const option = (value, label, current) => `<option value="${html(value)}" ${String(value) === String(current) ? "selected" : ""}>${html(label)}</option>`;
const select = (name, options) => `<select name="${name}" required>${options}</select>`;
const field = (label, control, wide = false) => `<label class="form-field ${wide ? "wide" : ""}"><span>${label}</span>${control}</label>`;
const notes = item => field("备注", `<textarea name="notes" rows="2" maxlength="500">${html(item?.notes)}</textarea>`, true);
const monitorKind = current => field("监控方式", select("monitorMode", [
    option("off", "关闭监控", current),
    option("demo", "演示数据", current),
    option("push", "采集器上报", current)
].join("")), true);

function cabinetPosition(room, cabinets) {
    if (!room) return { x: 0, z: 0 };
    const existing = cabinets.filter(({ roomId }) => roomId === room.id);
    const slots = (max, spacing) => {
        const half = Math.floor(max / spacing);
        return Array.from({ length: half * 2 + 1 }, (_, index) => (index - half) * spacing);
    };
    for (const z of slots(room.depth / 2 - 0.54, 1.25)) {
        for (const x of slots(room.width / 2 - 0.33, 0.9)) {
            const intersects = existing.some(item => {
                const turned = item.rotation % 180 !== 0;
                return Math.abs(item.x - x) < (turned ? 0.85 : 0.65)
                    && Math.abs(item.z - z) < (turned ? 0.85 : 1.05);
            });
            if (!intersects) return { x: Math.round(x * 100) / 100, z };
        }
    }
    return { x: 0, z: 0 };
}

function firstFit(cabinet, devices, height, excludedId) {
    if (!cabinet) return 1;
    const installed = devices.filter(device => device.cabinetId === cabinet.id && device.id !== excludedId);
    for (let unit = 1; unit + height - 1 <= cabinet.units; unit++) {
        const taken = installed.some(device => unit < device.startU + device.heightU && unit + height > device.startU);
        if (!taken) return unit;
    }
    return 1;
}

function roomFields(item) {
    return `${field("机房名称", input("name", item?.name, 'required maxlength="80"'), true)}
        ${field("位置", input("location", item?.location, 'maxlength="120" placeholder="楼栋、楼层或站点"'), true)}
        ${field("宽度（m）", number("width", item?.width ?? 12, 'required min="2" max="100" step="any"'))}
        ${field("深度（m）", number("depth", item?.depth ?? 8, 'required min="2" max="100" step="any"'))}
        ${notes(item)}`;
}

function cabinetFields(item, data, room) {
    const position = item ?? cabinetPosition(room, data.cabinets);
    return `${field("机柜名称", input("name", item?.name, 'required maxlength="80"'))}
        ${field("容量（U）", number("units", item?.units ?? 42, 'required min="1" max="60" step="1"'))}
        ${field("所属机房", select("roomId", data.rooms.map(entry => option(entry.id, entry.name, item?.roomId ?? room?.id)).join("")), true)}
        ${field("横向坐标 X（m）", number("x", position.x, 'required step="any"'))}
        ${field("纵深坐标 Z（m）", number("z", position.z, 'required step="any"'))}
        ${field("朝向", select("rotation", [0, 90, 180, 270].map(value => option(value, `${value}°`, item?.rotation ?? 0)).join("")), true)}
        <p class="field-hint wide">以机房中心为原点，机柜的 0° 正面朝向 +Z。</p>
        ${notes(item)}`;
}

function deviceFields(item, data, currentCabinet, slot) {
    const rack = data.cabinets.find(({ id }) => id === item?.cabinetId) ?? currentCabinet ?? data.cabinets[0];
    const type = data.types.find(({ id }) => id === item?.typeId) ?? data.types[0];
    const height = item?.heightU ?? type?.heightU ?? 1;
    const start = item?.startU ?? slot ?? firstFit(rack, data.devices, height);
    const monitoring = item?.monitorMode ?? "off";
    const limits = item?.thresholds ?? { temperature: 45, cpu: 90, power: 800 };
    const rackOptions = data.rooms.map(room => {
        const cabinets = data.cabinets.filter(({ roomId }) => roomId === room.id);
        return cabinets.length ? `<optgroup label="${html(room.name)}">${cabinets.map(entry =>
            option(entry.id, `${entry.name} · ${entry.units}U`, rack?.id)).join("")}</optgroup>` : "";
    }).join("");
    return `${field("设备名称", input("name", item?.name, 'required maxlength="80"'), true)}
        ${field("所属机柜", select("cabinetId", rackOptions), true)}
        ${field("设备类型", select("typeId", data.types.map(entry => option(entry.id, entry.name, type?.id)).join("")), true)}
        ${field("起始 U 位", number("startU", start, 'required min="1" max="60" step="1"'))}
        ${field("设备高度（U）", number("heightU", height, 'required min="1" max="60" step="1"'))}
        <p id="placement-hint" class="field-hint wide" aria-live="polite"></p>
        ${field("管理地址", input("ip", item?.ip, 'maxlength="120" placeholder="例如 10.20.0.10"'))}
        ${field("资产序列号", input("serial", item?.serial, 'maxlength="120"'))}
        ${monitorKind(monitoring)}
        <div id="thresholds" class="thresholds wide">
            ${field("温度阈值（°C）", number("temperature", limits.temperature, 'min="-100" max="200" step="any" placeholder="停用"'))}
            ${field("CPU 阈值（%）", number("cpu", limits.cpu, 'min="0" max="100" step="any" placeholder="停用"'))}
            ${field("功率阈值（W）", number("power", limits.power, 'min="0" max="100000" step="any" placeholder="停用"'))}
            <p id="monitor-hint" class="field-hint wide">留空即可停用单项阈值。</p>
        </div>
        ${notes(item)}
        ${item ? `<p class="field-hint wide">设备 ID <code>${html(item.id)}</code></p>` : ""}`;
}

function facilityFields(item, data, currentRoom) {
    const room = data.rooms.find(({ id }) => id === item?.roomId) ?? currentRoom;
    const limits = item?.thresholds ?? { temperature: 28, humidity: 65 };
    return `${field("设施名称", input("name", item?.name, 'required maxlength="80"'), true)}
        ${field("设施类型", select("type", Object.entries(facilityTypes).map(([type, name]) => option(type, name, item?.type ?? "sensor")).join("")), true)}
        ${field("所属机房", select("roomId", data.rooms.map(entry => option(entry.id, entry.name, room?.id)).join("")), true)}
        ${field("横向坐标 X（m）", number("x", item?.x ?? 0, 'required step="any"'))}
        ${field("纵深坐标 Z（m）", number("z", item?.z ?? (room ? 0.5 - room.depth / 2 : 0), 'required step="any"'))}
        ${monitorKind(item?.monitorMode ?? "off")}
        <div id="thresholds" class="thresholds facility-thresholds wide">
            ${field("温度预警阈值（°C）", number("temperature", limits.temperature, 'min="-100" max="200" step="any" placeholder="停用"'))}
            ${field("湿度预警阈值（%RH）", number("humidity", limits.humidity, 'min="0" max="100" step="any" placeholder="停用"'))}
            <p id="monitor-hint" class="field-hint wide"></p>
        </div>
        ${notes(item)}
        ${item ? `<p class="field-hint wide">设施 ID <code>${html(item.id)}</code></p>` : ""}`;
}

const builders = { rooms: roomFields, cabinets: cabinetFields, devices: deviceFields, facilities: facilityFields };
const numericFields = {
    rooms: ["width", "depth"], cabinets: ["units", "x", "z", "rotation"], devices: ["startU", "heightU"],
    facilities: ["x", "z"]
};
const thresholdFields = { devices: ["temperature", "cpu", "power"], facilities: ["temperature", "humidity"] };

export function createEditor(dialog, { getData, context, onSaved }) {
    const form = dialog.querySelector("form");
    const title = dialog.querySelector("h2");
    const fields = dialog.querySelector(".dialog-fields");
    const footer = dialog.querySelector(".dialog-foot");
    const errorMessage = dialog.querySelector(".form-error");
    let active;
    let busy = false;
    let deleting = false;

    function showError(message = "") {
        errorMessage.textContent = message;
        errorMessage.hidden = !message;
    }

    function updateFooter() {
        footer.innerHTML = deleting ? `<button type="button" class="button" data-action="cancel-delete">返回</button>
            <button type="submit" class="button danger">确认删除</button>` :
            `${active.item ? `<button type="button" class="button delete-button" data-action="delete-item">删除${kinds[active.kind]}</button>` : ""}
            <button type="button" class="button" data-action="close-dialog">取消</button>
            <button type="submit" class="button primary">保存</button>`;
    }

    function updateDevice(choosePosition = false) {
        const data = getData();
        const controls = form.elements;
        const rack = data.cabinets.find(item => item.id === controls.cabinetId.value);
        if (!rack) return;
        const height = controls.heightU.valueAsNumber;
        if (choosePosition && !active.slot) controls.startU.value = firstFit(rack, data.devices, height, active.item?.id);
        const start = controls.startU.valueAsNumber;
        const placement = fields.querySelector("#placement-hint");
        const conflict = data.devices.find(item => item.id !== active.item?.id && item.cabinetId === rack.id
            && start < item.startU + item.heightU && start + height > item.startU);
        let warning = "";
        if (start + height - 1 > rack.units) warning = `所选区间超出 ${rack.units}U 机柜范围。`;
        else if (conflict) warning = `${unitRange(conflict)} 已安装「${conflict.name}」。`;
        placement.classList.toggle("invalid", Boolean(warning));
        placement.textContent = warning || (Number.isInteger(start) && Number.isInteger(height)
            ? `${unitRange({ startU: start, heightU: height })} · 从机柜底部 U1 向上编号` : "从机柜底部 U1 向上编号");
    }

    function updateMonitoring() {
        const mode = form.elements.monitorMode.value;
        const enabled = mode !== "off";
        const thresholds = fields.querySelector("#thresholds");
        thresholds.hidden = !enabled;
        for (const input of thresholds.querySelectorAll("input")) input.disabled = !enabled;
        fields.querySelector("#monitor-hint").textContent = mode === "push" && !getData().telemetryEnabled
            ? "服务尚未配置上报密钥。留空即可停用单项阈值。" : "留空即可停用单项阈值。";
    }

    function open(kind, item = null, slot = null) {
        const data = getData();
        const current = context();
        active = { kind, item, slot };
        deleting = false;
        fields.hidden = false;
        title.textContent = `${item ? "编辑" : kind === "devices" ? "安装" : "新建"}${kinds[kind]}`;
        fields.innerHTML = builders[kind](item, data, kind === "devices" ? current.cabinet : current.room, slot);
        updateFooter();
        showError();
        if (kind === "devices") updateDevice();
        if (thresholdFields[kind]) updateMonitoring();
        form.noValidate = false;
        if (!dialog.open) dialog.showModal();
        fields.querySelector("input")?.focus();
    }

    function close() {
        if (!busy) dialog.close();
    }

    function confirmDelete() {
        if (busy || !active?.item) return;
        deleting = true;
        title.textContent = `删除${kinds[active.kind]}`;
        const hint = { rooms: "请先移走或删除其下的机柜与设施。", cabinets: "请先移走或下架其内的设备。",
            devices: "设备将释放占用的 U 位，同时删除其监控记录与告警。", facilities: "同时删除该设施的监控记录与告警。" };
        fields.hidden = true;
        showError(`确定删除「${active.item.name}」？${hint[active.kind]}`);
        form.noValidate = true;
        updateFooter();
        footer.firstElementChild.focus();
    }

    function cancelDelete() {
        deleting = false;
        title.textContent = `编辑${kinds[active.kind]}`;
        fields.hidden = false;
        form.noValidate = false;
        showError();
        updateFooter();
        fields.querySelector("input")?.focus();
    }

    form.addEventListener("change", ({ target }) => {
        if (target.name === "monitorMode") updateMonitoring();
        if (active?.kind === "cabinets" && target.name === "roomId" && !active.item) {
            const data = getData();
            const targetRoom = data.rooms.find(({ id }) => id === target.value);
            const { x, z } = cabinetPosition(targetRoom, data.cabinets);
            form.elements.x.value = x;
            form.elements.z.value = z;
        }
        if (active?.kind !== "devices") return;
        if (target.name === "typeId" && !active.item) {
            const type = getData().types.find(({ id }) => id === target.value);
            if (type) form.elements.heightU.value = type.heightU;
        }
        if (target.name === "cabinetId") active.slot = null;
        updateDevice(target.name === "cabinetId" || (target.name === "typeId" && !active.item));
    });

    form.addEventListener("input", ({ target }) => {
        if (active?.kind === "devices" && ["startU", "heightU"].includes(target.name)) updateDevice();
    });
    dialog.addEventListener("cancel", (event) => { if (busy) event.preventDefault(); });

    form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (busy) return;
        const { kind, item } = active;
        const path = `/api/${kind}${item ? "/" + encodeURIComponent(item.id) : ""}`;
        const payload = Object.fromEntries(new FormData(form));
        for (const key of numericFields[kind]) payload[key] = Number(payload[key]);
        const limits = thresholdFields[kind];
        if (limits && payload.monitorMode !== "off") {
            payload.thresholds = Object.fromEntries(limits.map(key => [
                key, payload[key] === "" ? null : Number(payload[key])
            ]));
            for (const key of limits) delete payload[key];
        }
        busy = true;
        const disabled = [...dialog.querySelectorAll("button, input, select, textarea")].filter(control => !control.disabled);
        disabled.forEach(control => { control.disabled = true; });
        const wasDeleting = deleting;
        try {
            const result = await request(path, { method: wasDeleting ? "DELETE" : item ? "PATCH" : "POST",
                body: wasDeleting ? undefined : payload });
            dialog.close();
            await onSaved(kind, result, wasDeleting);
        } catch (error) {
            showError(error.message);
        } finally {
            busy = false;
            disabled.forEach(control => { control.disabled = false; });
        }
    });
    return { open, close, confirmDelete, cancelDelete };
}

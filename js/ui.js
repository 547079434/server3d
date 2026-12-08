export const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[character]));

export const unitTotal = devices => devices.reduce((sum, device) => sum + device.heightU, 0);

export function unitRange(device) {
    const end = device.startU + device.heightU - 1;
    return end === device.startU ? `U${end}` : `U${device.startU}–U${end}`;
}

export async function request(path, { method = "GET", body } = {}) {
    let response;
    try {
        response = await fetch(path, { method, cache: "no-store",
            headers: body === undefined ? undefined : { "Content-Type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
    } catch {
        throw new Error("无法连接服务，请重试。");
    }
    if (response.status === 204) return null;
    if (!response.headers.get("Content-Type")?.includes("application/json")) {
        throw new Error(`服务响应无效（HTTP ${response.status}）。`);
    }
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? `请求失败（HTTP ${response.status}）。`);
    return data;
}

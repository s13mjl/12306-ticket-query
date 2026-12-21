export const APP_TOKEN = window.__APP_TOKEN__ || '';
export const APP_VERSION = window.__APP_VERSION__ || '';

export async function api(path, options = {}) {
    const { method = 'GET', body } = options;
    const headers = { 'X-App-Token': APP_TOKEN };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let response;
    try {
        response = await fetch(path, {
            method,
            headers,
            body: body !== undefined ? JSON.stringify(body) : undefined,
        });
    } catch {
        throw new Error('本地服务连接失败，请确认程序仍在运行');
    }
    let json = null;
    try {
        json = await response.json();
    } catch {
        throw new Error(`本地服务返回异常（HTTP ${response.status}）`);
    }
    if (!response.ok || !json || json.ok !== true) {
        throw new Error((json && json.error) || `请求失败（HTTP ${response.status}）`);
    }
    return json.data;
}

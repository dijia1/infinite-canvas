import axios from "axios";

import { appApiPath } from "@/lib/app-path";

export type ApiParams = Record<string, string | string[] | number | number[] | undefined>;

export type ApiResponse<T> = {
    code: number;
    data: T;
    msg: string;
};

export class ApiRequestError extends Error {
    constructor(
        message: string,
        readonly status: number,
        readonly code: number,
        readonly data?: unknown,
    ) {
        super(message);
        this.name = "ApiRequestError";
    }
}

export function compactApiParams(params: ApiParams) {
    return Object.fromEntries(Object.entries(params).filter(([, value]) => value !== "" && value !== undefined && (!Array.isArray(value) || value.length > 0))) as ApiParams;
}

export function serializeApiParams(params?: ApiParams) {
    const queryParams = new URLSearchParams();
    for (const [key, value] of Object.entries(params || {})) {
        if (value === undefined) continue;
        if (Array.isArray(value)) value.forEach((item) => queryParams.append(key, String(item)));
        else queryParams.set(key, String(value));
    }
    return queryParams;
}

export function aiApiPath(path: string, basePath = process.env.NEXT_PUBLIC_BASE_PATH || "") {
    const suffix = path.startsWith("/") ? path : `/${path}`;
    return appApiPath(`/api/v1${suffix}`, basePath);
}

export function apiRequestError(error: unknown, fallback: string) {
    if (axios.isAxiosError<{ error?: { message?: string }; msg?: string; code?: number }>(error)) {
        const responseData = error.response?.data;
        return responseData?.msg || responseData?.error?.message || (error.response?.status ? `${fallback}：${error.response.status}` : fallback);
    }
    return error instanceof Error ? error.message : fallback;
}

export function debugApiRequest(label: string, payload: Record<string, unknown>) {
    if (process.env.NODE_ENV !== "development") return;
    console.groupCollapsed(`[canvas-api] ${label}`);
    console.log(payload);
    console.groupEnd();
}

export function jsonRequestHeaders(body: unknown): Record<string, string> {
    return body === undefined || (typeof FormData !== "undefined" && body instanceof FormData) ? {} : { "Content-Type": "application/json" };
}

export async function apiGet<T>(url: string, params?: ApiParams, options?: { timeout?: number; signal?: AbortSignal }) {
    return apiRequest<T>({
        ...options,
        url,
        method: "GET",
        params: params || undefined,
        headers: undefined,
    });
}

export async function apiPost<T>(url: string, body?: unknown, timeout?: number, signal?: AbortSignal) {
    return apiRequest<T>({
        url,
        method: "POST",
        signal,
        timeout,
        data: body,
        headers: jsonRequestHeaders(body),
    });
}

export async function apiDelete<T>(url: string, body?: unknown, headers?: Record<string, string>, timeout?: number) {
    return apiRequest<T>({
        url,
        method: "DELETE",
        timeout,
        data: body,
        headers: { ...jsonRequestHeaders(body), ...headers },
    });
}

export async function apiPatch<T>(url: string, body: unknown) {
    return apiRequest<T>({
        url,
        method: "PATCH",
        data: body,
        headers: jsonRequestHeaders(body),
    });
}

export async function apiPut<T>(url: string, body: unknown, headers?: Record<string, string>) {
    return apiRequest<T>({
        url,
        method: "PUT",
        data: body,
        headers: { ...jsonRequestHeaders(body), ...headers },
    });
}

async function apiRequest<T>(config: { signal?: AbortSignal; timeout?: number; url: string; method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; params?: ApiParams; data?: unknown; headers?: Record<string, string> }) {
    let response;
    try {
        response = await axios.request<ApiResponse<T>>({
            url: appApiPath(config.url),
            method: config.method,
            ...(config.signal ? { signal: config.signal } : {}),
            ...(config.timeout ? { timeout: config.timeout } : {}),
            params: config.params,
            paramsSerializer: { serialize: (params) => serializeApiParams(params as ApiParams).toString() },
            data: config.data,
            headers: config.headers,
            validateStatus: () => true,
        });
    } catch (error) {
        if (axios.isAxiosError(error) && ["ECONNABORTED", "ETIMEDOUT"].includes(error.code || "")) throw new Error("请求超时，结果待确认，请重试检查原操作结果");
        throw new Error("接口连接失败，请确认后端服务已启动");
    }

    const result = response.data;
    if (!result || typeof result !== "object") {
        throw new Error(response.status === 404 ? "接口不存在，请确认后端服务已启动" : "接口返回异常，请稍后重试");
    }

    const payload = result as ApiResponse<T>;
    if (response.status < 200 || response.status >= 300 || payload.code !== 0) {
        throw new ApiRequestError(payload.msg || "请求失败", response.status, payload.code, payload.data);
    }

    return payload.data;
}

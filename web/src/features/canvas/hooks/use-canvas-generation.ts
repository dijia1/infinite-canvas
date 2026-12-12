"use client";

import { GenerationTaskQueryError, type GenerationRecoveryAction, type GenerationTaskReplacement } from "@/lib/generation-task-state";

import { hasCanvasImage } from "../components/canvas-node-actions";

import { useEffect, useReducer, useRef, useState } from "react";

import type { ImageRequestSchema } from "@/lib/image-request-schema";
import type { AiConfig } from "@/lib/ai-config";
import { reconcileVideoConfig, type VideoModelStatus } from "@/lib/video-config";
import type { AICapability } from "@/stores/use-config-store";
import type { ReferenceImage } from "@/types/image";
import { VideoQueryTransientError, VideoRequestRejectedError, validateVideoGeneration, getVideoTask, getVideoTaskByClientRequest, resumeVideoTask, type VideoGenerationTask, type VideoGenerationSource } from "@/services/api/video";
import { ImageQueryTransientError, ImageRequestRejectedError, type ImageGenerationTask } from "@/services/api/image";
import { imageMetadata, type StoredCanvasImage } from "@/services/canvas-image-hydration";
import type { UploadedFile } from "@/services/file-storage";
import { imageEditReferenceError } from "@/lib/image-edit-validation";
import {
    buildAngleLabel,
    buildAnglePrompt,
    buildGenerationConfig,
    buildImageGenerationMetadata,
    findRetrySourceNode,
    getGenerationCount,
    referenceUrl,
    sourceNodeReferenceImages,
    withoutLegacyModel,
    type CanvasAngleParameters,
} from "../utils/canvas-generation-utils";
import { fitNodeSize, nodeSizeFromRatio, fitVideoNode, videoNodeSize } from "../utils/canvas-node-size";
import { NODE_DEFAULT_SIZE, getNodeSpec } from "../constants";
import type { CanvasMaskResources } from "../image-mask/mask-resources";
import { CanvasNodeType, type CanvasConnection, type CanvasGenerationMode, type CanvasNodeData, type CanvasNodeMetadata, type Position } from "../types";
import type { NodeGenerationContext } from "../components/canvas-node-generation";

const NODE_STATUS_LOADING = "loading" as const;
const NODE_STATUS_SUCCESS = "success" as const;
const NODE_STATUS_ERROR = "error" as const;

type MutableRef<T> = { current: T };
type StateSetter<T> = (value: T | ((previous: T) => T)) => void;
type MessageApi = { error: (text: string) => void; warning: (text: string) => void };
type TaskIdentity = { scope: string | undefined; nodeId: string; kind: "image" | "video"; taskId?: string; clientRequestId?: string };

export type CanvasGenerationControllerOptions = {
    nodesRef: MutableRef<CanvasNodeData[]>;
    connectionsRef: MutableRef<CanvasConnection[]>;
    effectiveConfig: AiConfig;
    getImageModelSchema?: (providerId: string | undefined) => ImageRequestSchema | undefined;
    getImageModelName?: (providerId: string) => string | undefined;
    getVideoModelStatus?: () => VideoModelStatus | null;
    defaultConfig: AiConfig;
    isAiConfigReady: (capability: AICapability, imageProviderId?: string) => boolean;
    openConfigDialog: (open: boolean) => void;
    message: MessageApi;
    setNodes: StateSetter<CanvasNodeData[]>;
    setConnections: StateSetter<CanvasConnection[]>;
    setSelectedNodeIds: StateSetter<Set<string>>;
    setSelectedConnectionId: StateSetter<string | null>;
    setDialogNodeId: StateSetter<string | null>;
    setAngleNodeId: StateSetter<string | null>;
    setRunningNodeId?: StateSetter<string | null>;
    onImageResultStateChange?: () => void;
    onGeneratedMedia?: () => void;
    createId: () => string;
    createConfigNode: (position: Position, metadata: CanvasNodeMetadata) => CanvasNodeData;
    requestGeneration: (config: AiConfig, prompt: string, clientRequestId: string, replacement?: GenerationTaskReplacement) => Promise<ImageGenerationTask>;
    requestEdit: (config: AiConfig, prompt: string, references: ReferenceImage[], clientRequestId: string, replacement?: GenerationTaskReplacement) => Promise<ImageGenerationTask>;
    getImageTask: (taskId: string, signal?: AbortSignal) => Promise<ImageGenerationTask>;
    getImageTaskByClientRequest: (clientRequestId: string, signal?: AbortSignal) => Promise<ImageGenerationTask>;
    resumeImageTask: (taskId: string, signal?: AbortSignal) => Promise<ImageGenerationTask>;
    requestVideoGeneration: (config: AiConfig, prompt: string, references: ReferenceImage[], clientRequestId?: string, videoMediaIds?: string[], replacement?: GenerationTaskReplacement) => Promise<VideoGenerationTask>;
    getVideoTask?: (id: string, signal?: AbortSignal) => Promise<VideoGenerationTask>;
    resumeVideoTask?: (id: string, signal?: AbortSignal) => Promise<VideoGenerationTask>;
    sessionScope?: string;
    getSessionScope?: () => string;
    getVideoTaskByClientRequest?: (id: string, signal?: AbortSignal) => Promise<VideoGenerationTask>;
    uploadImage: (input: string | Blob, mediaId?: string) => Promise<StoredCanvasImage>;
    uploadMediaFile: (input: Blob, prefix: string) => Promise<UploadedFile>;
    hydrateGenerationContext: (nodeId: string, prompt: string) => Promise<NodeGenerationContext>;
    resolveImageUrl?: (storageKey?: string, fallback?: string) => Promise<string>;
    resolveStoredImageReference?: (storageKey: string) => Promise<string>;
    resolveMetadataReferences?: (metadata: CanvasNodeMetadata) => Promise<ReferenceImage[] | null>;
    resolveMask?: (maskId: string) => ReferenceImage["mask"] | undefined;
    maskResources?: CanvasMaskResources;
};

export type CanvasGenerationController = {
    getImageResultState: (nodeId: string) => "loading" | "error" | undefined;
    getTaskConnectionError: (nodeId: string) => string | undefined;
    stopTaskObservations: (all?: boolean) => void;
    readonly runningNodeId: string | null;
    updateOptions: (options: CanvasGenerationControllerOptions) => void;
    generateFinalVideo: (nodeId: string, source: VideoGenerationSource) => Promise<void>;
    generateNode: (nodeId: string, mode: CanvasGenerationMode, prompt: string) => Promise<void>;
    retryNode: (node: CanvasNodeData, action?: GenerationRecoveryAction, confirmed?: boolean) => Promise<void>;
    generateImageFromTextNode: (node: CanvasNodeData) => void;
    generateAngleNode: (node: CanvasNodeData, params: CanvasAngleParameters, source?: string) => Promise<void>;
    resumePendingImageTasks: () => void;
    clearRunningNode: (nodeIds?: Set<string>) => void;
};

export function createCanvasGenerationController(initialOptions: CanvasGenerationControllerOptions): CanvasGenerationController {
    let options = initialOptions;
    let runningNodeId: string | null = null;
    const imageModelName = (config: AiConfig) => (config.imageProviderId ? options.getImageModelName?.(config.imageProviderId) : undefined);
    const checkCapability = (capability: AICapability, config: AiConfig) => {
        const providerId = capability === "imageEdit" ? config.imageProviderId : undefined;
        if (options.isAiConfigReady(capability, providerId)) return true;
        if (providerId) options.message.error("当前图片模型不可用或不支持改图，请重新选择模型");
        else options.openConfigDialog(true);
        return false;
    };
    const sessionScope = () => options.getSessionScope?.() ?? options.sessionScope;
    const taskIdentity = (nodeId: string, kind: TaskIdentity["kind"]): TaskIdentity => {
        const metadata = options.nodesRef.current.find((node) => node.id === nodeId)?.metadata;
        return { scope: sessionScope(), nodeId, kind, taskId: metadata?.[`${kind}TaskId`], clientRequestId: metadata?.[`${kind}TaskClientRequestId`] };
    };
    const taskCurrent = (identity: TaskIdentity, nodes = options.nodesRef.current, task?: { id: string; clientRequestId?: string }) => {
        if (sessionScope() !== identity.scope) return false;
        const node = nodes.find((item) => item.id === identity.nodeId && item.type === identity.kind);
        if (!node) return false;
        const taskId = node.metadata?.[`${identity.kind}TaskId`];
        const clientRequestId = node.metadata?.[`${identity.kind}TaskClientRequestId`];
        return (
            (taskId === (identity.taskId || task?.id) || (!identity.taskId && !taskId)) &&
            (clientRequestId === (identity.clientRequestId || task?.clientRequestId) || (!identity.clientRequestId && !clientRequestId))
        );
    };
    const taskConnectionErrors = new Map<string, { identity: TaskIdentity; message: string }>();
    const getTaskConnectionError = (nodeId: string) => {
        const current = taskConnectionErrors.get(nodeId);
        return current && taskCurrent(current.identity) ? current.message : undefined;
    };
    const setTaskConnectionError = (identity: TaskIdentity, message?: string) => {
        if (message) taskConnectionErrors.set(identity.nodeId, { identity: taskIdentity(identity.nodeId, identity.kind), message });
        else if (!taskConnectionErrors.delete(identity.nodeId)) return;
        options.onImageResultStateChange?.();
    };
    const activeVideoTaskNodeIds = new Set<string>();
    const taskOperations = new Set<{ controller: AbortController; scope: string | undefined; nodeId: string }>();
    const beginTaskOperation = (nodeId: string) => {
        const operation = { controller: new AbortController(), scope: options.getSessionScope?.() ?? options.sessionScope, nodeId };
        taskOperations.add(operation);
        return operation;
    };
    const stopTaskObservations = (all = false) => {
        const scope = options.getSessionScope?.() ?? options.sessionScope;
        for (const operation of taskOperations) {
            if (all || operation.scope !== scope || !options.nodesRef.current.some((node) => node.id === operation.nodeId)) {
                operation.controller.abort();
                taskOperations.delete(operation);
            }
        }
    };
    const waitForTask = (signal: AbortSignal, delay: number) =>
        new Promise<void>((resolve, reject) => {
            const abort = () => {
                clearTimeout(timer);
                reject(new DOMException("Aborted", "AbortError"));
            };
            const timer = setTimeout(() => {
                signal.removeEventListener("abort", abort);
                resolve();
            }, delay);
            signal.addEventListener("abort", abort, { once: true });
            if (signal.aborted) {
                signal.removeEventListener("abort", abort);
                abort();
            }
        });
    const queryTask = async <T,>(query: () => Promise<T>, signal: AbortSignal, retryDelay = 12_000): Promise<T> => {
        for (let retry = 0; ; retry++) {
            if (signal.aborted) throw new DOMException("Aborted", "AbortError");
            try {
                return await query();
            } catch (error) {
                if (!(error instanceof VideoQueryTransientError || error instanceof ImageQueryTransientError) || retry >= 3 || signal.aborted) throw error;
                await waitForTask(signal, retryDelay * (retry + 1));
            }
        }
    };
    const activeImageTaskNodeIds = new Set<string>();
    // Browser result loading is local UI state, not a provider task status.
    const imageResultStates = new Map<string, { identity: TaskIdentity; task: ImageGenerationTask; status: "loading" | "error" }>();
    const getImageResultState = (nodeId: string) => {
        const state = imageResultStates.get(nodeId);
        return state && taskCurrent(state.identity, options.nodesRef.current, state.task) ? state.status : undefined;
    };
    const setRunningNodeId = (next: string | null) => {
        runningNodeId = next;
        options.setRunningNodeId?.(next);
    };
    const createConnection = (fromNodeId: string, toNodeId: string): CanvasConnection => ({ id: options.createId(), fromNodeId, toNodeId });
    const missingReference = (nodeId: string) => {
        const errorDetails = "参考图片已丢失，无法继续重试";
        options.message.error(errorDetails);
        options.setNodes((prev) => prev.map((item) => (item.id === nodeId ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails } } : item)));
    };
    const resolveMetadataReferences = async (metadata: CanvasNodeMetadata): Promise<ReferenceImage[] | null> => {
        if (options.resolveMetadataReferences) return options.resolveMetadataReferences(metadata);
        if (metadata.generationType !== "edit") return [];
        if (!metadata.references?.length || (!options.resolveImageUrl && !options.resolveStoredImageReference)) return null;
        const references = await Promise.all(
            metadata.references.map(async (url, index) => {
                const isStoredImage = /^(?:image|media|preview):/.test(url);
                const dataUrl = isStoredImage ? await (options.resolveStoredImageReference?.(url) || options.resolveImageUrl!(url, "")) : url;
                const mask = index === 0 ? (metadata.maskId ? options.resolveMask?.(metadata.maskId) : metadata.referenceMasks?.[index]) : undefined;
                return dataUrl
                    ? {
                          id: `${index}`,
                          name: `reference-${index}.png`,
                          type: "image/png",
                          dataUrl,
                          storageKey: isStoredImage ? url : undefined,
                          ...(mask ? { mask } : {}),
                          ...(mask && metadata.maskId ? { maskId: metadata.maskId, sourceNodeId: metadata.sourceNodeId } : {}),
                      }
                    : null;
            }),
        );
        return references.every(Boolean) ? (references as ReferenceImage[]) : null;
    };
    const imageTaskError = (task: ImageGenerationTask) => task.error || (task.status === "uncertain" ? "提交结果待确认，请勿重复生成" : task.status === "paused" ? "图片任务已暂停，可继续检查原任务" : "图片生成失败");
    const setImageTaskState = (identity: TaskIdentity, task: ImageGenerationTask) => {
        options.setNodes((previous) =>
            !taskCurrent(identity, previous, task) ? previous : previous.map((node) =>
                node.id === identity.nodeId
                    ? {
                          ...node,
                          metadata: {
                              ...node.metadata,
                              imageTaskId: task.id,
                              imageTaskStatus: task.status,
                              imageTaskIssue: task.issue,
                              imageTaskClientRequestId: identity.clientRequestId || task.clientRequestId,
                              status: (task.status === "failed" || task.status === "uncertain" || task.status === "paused") ? NODE_STATUS_ERROR : NODE_STATUS_LOADING,
                              errorDetails: (task.status === "failed" || task.status === "uncertain" || task.status === "paused") ? imageTaskError(task) : task.issue ? task.error : undefined,
                          },
                      }
                    : node,
            ),
        );
    };
    const completeImageTaskNode = async (identity: TaskIdentity, rootId: string, task: ImageGenerationTask) => {
        if (!taskCurrent(identity, options.nodesRef.current, task)) return;
        const nodeId = identity.nodeId;
        const image = task.images[0];
        if (!image?.dataUrl) throw new Error("图片任务完成但未返回图片");
        const resultState = { identity, task, status: "loading" as "loading" | "error" };
        imageResultStates.set(nodeId, resultState);
        options.onImageResultStateChange?.();
        let uploaded: StoredCanvasImage;
        try {
            uploaded = await options.uploadImage(image.dataUrl, image.mediaId);
        } catch {
            if (taskCurrent(identity, options.nodesRef.current, task)) resultState.status = "error";
            throw new Error("图片加载失败，请重新加载");
        } finally {
            if (imageResultStates.get(nodeId) === resultState) {
                if (resultState.status !== "error") imageResultStates.delete(nodeId);
                options.onImageResultStateChange?.();
            }
        }
        if (!taskCurrent(identity, options.nodesRef.current, task)) return;
        const imageConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
        const imageSize = fitNodeSize(uploaded.width, uploaded.height, imageConfig.width, imageConfig.height);
        options.setNodes((previous) => {
            if (!taskCurrent(identity, previous, task)) return previous;
            const root = previous.find((node) => node.id === rootId);
            const child = previous.find((node) => node.id === nodeId)!;
            const rootMatches = nodeId === rootId || (child.metadata?.batchRootId === rootId && root?.metadata?.batchChildIds?.includes(nodeId));
            return previous.map((node) => {
                if (node.id !== nodeId && node.id !== rootId) return node;
                const center = { x: node.position.x + node.width / 2, y: node.position.y + node.height / 2 };
                if (node.id === rootId && rootMatches && (nodeId === rootId || !root?.metadata?.primaryImageId)) {
                    return {
                        ...node,
                        position: { x: center.x - imageSize.width / 2, y: center.y - imageSize.height / 2 },
                        width: imageSize.width,
                        height: imageSize.height,
                        metadata: { ...node.metadata, ...imageMetadata(uploaded), imageTaskId: task.id, imageTaskClientRequestId: identity.clientRequestId || task.clientRequestId, primaryImageId: nodeId, errorDetails: undefined },
                    };
                }
                if (node.id === nodeId) {
                    return {
                        ...node,
                        position: { x: center.x - imageSize.width / 2, y: center.y - imageSize.height / 2 },
                        width: imageSize.width,
                        height: imageSize.height,
                        metadata: { ...node.metadata, ...imageMetadata(uploaded), imageTaskId: task.id, imageTaskClientRequestId: identity.clientRequestId || task.clientRequestId, errorDetails: undefined },
                    };
                }
                return node;
            });
        });
    };
    const observeImageTask = async (nodeId: string, rootId: string, initialTask?: ImageGenerationTask, identity = taskIdentity(nodeId, "image")) => {
        const observationKey = JSON.stringify([identity.scope, nodeId, identity.taskId || initialTask?.id, identity.clientRequestId]);
        if (activeImageTaskNodeIds.has(observationKey) || !taskCurrent(identity, options.nodesRef.current, initialTask)) return;
        activeImageTaskNodeIds.add(observationKey);
        const operation = beginTaskOperation(nodeId);
        const signal = operation.controller.signal;
        let task = initialTask;
        try {
            if (!task) {
                const taskID = identity.taskId;
                const clientRequestID = identity.clientRequestId;
                task = taskID ? await queryTask(() => options.getImageTask(taskID, signal), signal, 2_000) : clientRequestID ? await queryTask(() => options.getImageTaskByClientRequest(clientRequestID, signal), signal, 2_000) : undefined;
            }
            while (task && !signal.aborted && taskCurrent(identity, options.nodesRef.current, task)) {
                setImageTaskState(identity, task);
                if (task.status === "succeeded") {
                    await completeImageTaskNode(identity, rootId, task);
                    if (taskCurrent(identity, options.nodesRef.current, task)) options.onGeneratedMedia?.();
                    return;
                }
                if (["failed", "uncertain", "paused"].includes(task.status)) return;
                await waitForTask(signal, 2_000);
                if (!taskCurrent(identity, options.nodesRef.current, task)) return;
                const taskID = task.id;
                task = await queryTask(() => options.getImageTask(taskID, signal), signal, 2_000);
            }
            if (!task) throw new Error("图片任务不存在");
        } catch (error) {
            if (signal.aborted) return;
            if (error instanceof GenerationTaskQueryError) { if (taskCurrent(identity, options.nodesRef.current, task)) setTaskConnectionError(identity, error.message); return; }
            const observedTask = task;
            const errorDetails = error instanceof Error ? error.message : "图片生成失败";
            options.setNodes((previous) => !taskCurrent(identity, previous, observedTask) ? previous : previous.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_ERROR, errorDetails } } : node)));
        } finally {
            taskOperations.delete(operation);
            activeImageTaskNodeIds.delete(observationKey);
        }
    };
    const startImageTask = async (nodeId: string, rootId: string, create: (clientRequestId: string) => Promise<ImageGenerationTask>) => {
        const previousMetadata = options.nodesRef.current.find((node) => node.id === nodeId)?.metadata;
        const clientRequestId = options.createId();
        const identity: TaskIdentity = { scope: sessionScope(), nodeId, kind: "image", clientRequestId };
        options.setNodes((previous) =>
            sessionScope() !== identity.scope ? previous : previous.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, imageTaskClientRequestId: clientRequestId, imageTaskId: undefined, imageTaskStatus: "submitting", imageTaskIssue: undefined, status: NODE_STATUS_LOADING, errorDetails: undefined } } : node)),
        );
        let task: ImageGenerationTask;
        try {
            task = await create(clientRequestId);
        } catch (error) {
            if (!taskCurrent(identity)) return;
            if (error instanceof ImageRequestRejectedError) {
                const errorDetails = error.message || "图片任务提交失败";
                options.setNodes((previous) =>
                    !taskCurrent(identity, previous)
                        ? previous
                        : previous.map((node) =>
                              node.id === nodeId ? { ...node, metadata: { ...node.metadata, imageTaskId: previousMetadata?.imageTaskId, imageTaskClientRequestId: previousMetadata?.imageTaskId ? previousMetadata.imageTaskClientRequestId : undefined, imageTaskStatus: previousMetadata?.imageTaskId ? previousMetadata.imageTaskStatus : "failed", imageTaskIssue: previousMetadata?.imageTaskId ? previousMetadata.imageTaskIssue : undefined, status: NODE_STATUS_ERROR, errorDetails } } : node,
                          ),
                );
                throw error;
            }
            try {
                task = await options.getImageTaskByClientRequest(clientRequestId);
            } catch {
                if (!taskCurrent(identity)) return;
                const errorDetails = error instanceof Error ? error.message : "图片任务提交失败";
                setTaskConnectionError(identity, errorDetails);
                throw error;
            }
        }
        if (!taskCurrent(identity, options.nodesRef.current, task)) return;
        if (task.status === "succeeded" || task.status === "failed" || task.status === "uncertain" || task.status === "paused") {
            await observeImageTask(nodeId, rootId, task, identity);
            return;
        }
        setImageTaskState(identity, task);
        void observeImageTask(nodeId, rootId, task, identity);
    };
    const observeVideoTask = async (nodeId: string, initial?: VideoGenerationTask, identity = taskIdentity(nodeId, "video")) => {
        const observationKey = JSON.stringify([identity.scope, nodeId, identity.taskId || initial?.id, identity.clientRequestId]);
        if (activeVideoTaskNodeIds.has(observationKey) || !taskCurrent(identity, options.nodesRef.current, initial)) return;
        activeVideoTaskNodeIds.add(observationKey);
        const operation = beginTaskOperation(nodeId);
        const signal = operation.controller.signal;
        let task = initial;
        const current = (nodes = options.nodesRef.current, observedTask = task) => !signal.aborted && taskCurrent(identity, nodes, observedTask);
        try {
            const id = identity.taskId;
            const clientID = identity.clientRequestId;
            task =
                initial ||
                (id ? await queryTask(() => (options.getVideoTask || getVideoTask)(id, signal), signal) : clientID ? await queryTask(() => (options.getVideoTaskByClientRequest || getVideoTaskByClientRequest)(clientID, signal), signal) : undefined);
            while (task && current()) {
                const observedTask = task;
                const terminal = ["failed", "uncertain", "paused"].includes(task.status);
                const video = task.videos[0];
                if (task.status === "succeeded" && !video?.mediaId) throw new Error("视频任务完成但未返回媒体引用");
                options.setNodes((previous) =>
                    !current(previous, observedTask) ? previous : previous.map((node) =>
                        node.id === nodeId
                            ? {
                                  ...(observedTask.status === "succeeded" && (video.width || 0) > 0 && (video.height || 0) > 0 ? fitVideoNode(node, { width: video.width!, height: video.height! }, false, node.metadata?.videoSize) : node),
                                  metadata: {
                                      ...node.metadata,
                                      videoTaskId: observedTask.id,
                                      videoTaskClientRequestId: identity.clientRequestId,
                                      videoTaskStatus: observedTask.status,
                                      videoTaskIssue: observedTask.issue,
                                      videoTaskProgress: observedTask.progress,
                                      status: terminal ? NODE_STATUS_ERROR : observedTask.status === "succeeded" ? NODE_STATUS_SUCCESS : NODE_STATUS_LOADING,
                                      errorDetails: terminal ? observedTask.error || (observedTask.status === "uncertain" ? "提交结果不确定，请勿重复生成" : "视频任务已暂停或失败") : observedTask.issue ? observedTask.error : undefined,
                                      ...(observedTask.status === "succeeded" ? { mediaId: video.mediaId, content: undefined, mimeType: "video/mp4", duration: video.duration, naturalWidth: video.width, naturalHeight: video.height } : {}),
                                  },
                              }
                            : node,
                    ),
                );
                if (task.status === "succeeded") options.onGeneratedMedia?.();
                if (terminal || task.status === "succeeded") return;
                await waitForTask(signal, 12_000);
                if (!current()) return;
                const taskId = task.id;
                task = await queryTask(() => (options.getVideoTask || getVideoTask)(taskId, signal), signal);
            }
        } catch (error) {
            if (error instanceof GenerationTaskQueryError) { if (current()) setTaskConnectionError(identity, error.message); return; }
            const observedTask = task;
            if (current())
                options.setNodes((previous) => !current(previous, observedTask) ? previous : previous.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_ERROR, errorDetails: error instanceof Error ? error.message : "读取视频任务失败" } } : node)));
        } finally {
            taskOperations.delete(operation);
            activeVideoTaskNodeIds.delete(observationKey);
        }
    };
    const startVideoTask = async (nodeId: string, config: AiConfig, prompt: string, references: ReferenceImage[], videos: string[], replacement?: GenerationTaskReplacement) => {
        const previousMetadata = options.nodesRef.current.find((node) => node.id === nodeId)?.metadata;
        const clientRequestId = options.createId();
        // Capture the submitted config once; polling/recovery only merge task results.
        const snapshot: CanvasNodeMetadata = {
            generationMode: "video",
            videoMode: config.videoMode,
            sourceDraftTaskId: config.sourceDraftTaskId,
            prompt,
            videoProviderId: config.videoProviderId,
            videoProviderName: options.getVideoModelStatus?.()?.videoModels?.find(model => model.id === config.videoProviderId)?.name,
            vquality: config.vquality,
            videoSize: config.videoSize,
            seconds: config.videoSeconds,
            generateAudio: config.generateAudio,
        };
        const identity: TaskIdentity = { scope: sessionScope(), nodeId, kind: "video", clientRequestId };
        options.setNodes((previous) => sessionScope() !== identity.scope ? previous : previous.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, ...snapshot, videoTaskClientRequestId: clientRequestId, videoTaskId: undefined, videoTaskStatus: "submitting", videoTaskIssue: undefined } } : node)));
        let task: VideoGenerationTask;
        try {
            task = await options.requestVideoGeneration(config, prompt, references, clientRequestId, videos, replacement);
        } catch (error) {
            if (!taskCurrent(identity)) return;
            if (error instanceof VideoRequestRejectedError) {
                options.setNodes((previous) => !taskCurrent(identity, previous) ? previous : previous.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, videoTaskId: previousMetadata?.videoTaskId, videoTaskClientRequestId: previousMetadata?.videoTaskId ? previousMetadata.videoTaskClientRequestId : undefined, videoTaskStatus: previousMetadata?.videoTaskId ? previousMetadata.videoTaskStatus : "failed", videoTaskIssue: previousMetadata?.videoTaskId ? previousMetadata.videoTaskIssue : undefined, status: NODE_STATUS_ERROR, errorDetails: error.message } } : node)));
                throw error;
            }
            const operation = beginTaskOperation(nodeId);
            try {
                task = await queryTask(() => (options.getVideoTaskByClientRequest || getVideoTaskByClientRequest)(clientRequestId, operation.controller.signal), operation.controller.signal);
            } catch {
                if (operation.controller.signal.aborted || !taskCurrent(identity)) return;
                const errorDetails = error instanceof Error ? error.message : "视频任务提交失败";
                setTaskConnectionError(identity, errorDetails);
                throw error;
            } finally {
                taskOperations.delete(operation);
            }
        }
        if (!taskCurrent(identity, options.nodesRef.current, task)) return;
        if (["succeeded", "failed", "uncertain", "paused"].includes(task.status)) await observeVideoTask(nodeId, task, identity);
        else void observeVideoTask(nodeId, task, identity);
    };
    const generateFinalVideo = async (nodeId: string, source: VideoGenerationSource) => {
        if (source.mode !== "draft") return;
        if (options.nodesRef.current.some((n) => n.metadata?.sourceDraftTaskId === source.taskId)) {
            options.message.warning("该样片已有正式片任务，请查看结果或重试原任务");
            return;
        }
        const parent = options.nodesRef.current.find((n) => n.id === nodeId);
        if (!parent) return;
        const id = options.createId();
        const config: AiConfig = {
            ...options.defaultConfig,
            videoMode: "final",
            sourceDraftTaskId: source.taskId,
            videoProviderId: source.providerId,
            vquality: "1080p",
            videoSize: source.size,
            videoSeconds: String(source.seconds),
            generateAudio: String(source.generateAudio),
        };
        const size = videoNodeSize(nodeSizeFromRatio(source.size, 420, 236) || { width: 420, height: 236 });
        const node: CanvasNodeData = {
            id,
            type: CanvasNodeType.Video,
            title: "正式片",
            position: { x: parent.position.x + parent.width + 96, y: parent.position.y },
            ...size,
            metadata: {
                status: "loading",
                generationMode: "video",
                videoMode: "final",
                sourceDraftTaskId: source.taskId,
                videoProviderId: source.providerId,
                vquality: "1080p",
                seconds: String(source.seconds),
                videoSize: source.size,
                generateAudio: String(source.generateAudio),
            },
        };
        options.setNodes((prev) => [...prev, node]);
        options.setConnections((prev) => [...prev, createConnection(nodeId, id)]);
        options.setSelectedNodeIds(new Set([id]));
        await startVideoTask(id, config, "", [], []);
    };
    const resumePendingImageTasks = () => {
        options.nodesRef.current
            .filter((node) => node.type === CanvasNodeType.Video && node.metadata?.status === NODE_STATUS_LOADING && !getTaskConnectionError(node.id) && (node.metadata.videoTaskId || node.metadata.videoTaskClientRequestId))
            .forEach((node) => void observeVideoTask(node.id));
        options.nodesRef.current
            .filter((node) => node.type === CanvasNodeType.Image && node.metadata?.status === NODE_STATUS_LOADING && !getTaskConnectionError(node.id) && (node.metadata.imageTaskId || node.metadata.imageTaskClientRequestId))
            .forEach((node) => void observeImageTask(node.id, node.metadata?.batchRootId || node.id));
    };

    const generateAngleNode = async (node: CanvasNodeData, params: CanvasAngleParameters, source?: string) => {
        const scope = sessionScope();
        const dataUrl = source || node.metadata?.content || "";
        if (!dataUrl) return;
        const generationConfig = { ...buildGenerationConfig(options.effectiveConfig, node, options.defaultConfig), count: "1" };
        if (!checkCapability("imageEdit", generationConfig)) return;
        const childId = options.createId();
        const imageConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
        const title = buildAngleLabel(params);
        const prompt = buildAnglePrompt(params);
        const references = [{ id: node.id, name: `${node.title || node.id}.png`, type: node.metadata?.mimeType || "image/png", dataUrl, storageKey: node.metadata?.storageKey, mediaId: node.metadata?.mediaId }];
        const generationMetadata = buildImageGenerationMetadata("edit", generationConfig, 1, references, imageModelName(generationConfig));
        options.setAngleNodeId(null);
        setRunningNodeId(childId);
        options.setNodes((prev) => [
            ...prev,
            {
                id: childId,
                type: CanvasNodeType.Image,
                title,
                position: { x: node.position.x + node.width + 96, y: node.position.y },
                width: imageConfig.width,
                height: imageConfig.height,
                metadata: { prompt, status: NODE_STATUS_LOADING, ...generationMetadata },
            },
        ]);
        options.setConnections((prev) => [...prev, createConnection(node.id, childId)]);
        options.setSelectedNodeIds(new Set([childId]));
        options.setDialogNodeId(childId);
        try {
            await startImageTask(childId, childId, (clientRequestId) => options.requestEdit(generationConfig, prompt, references, clientRequestId));
        } catch (error) {
            if (sessionScope() === scope) options.message.error(error instanceof Error ? error.message : "生成失败");
        } finally {
            if (sessionScope() === scope && runningNodeId === childId) setRunningNodeId(null);
        }
    };

    const generateNode = async (nodeId: string, mode: CanvasGenerationMode, prompt: string) => {
        const generationScope = options.getSessionScope?.() ?? options.sessionScope;
        const scopeValid = () => sessionScope() === generationScope;
        const sourceNode = options.nodesRef.current.find((node) => node.id === nodeId);
        const generationConfig = reconcileVideoConfig(buildGenerationConfig(options.effectiveConfig, sourceNode, options.defaultConfig), options.getVideoModelStatus?.());
        if (mode === "video" && !checkCapability("video", generationConfig)) return;
        let generationContext: NodeGenerationContext;
        try {
            generationContext = await options.hydrateGenerationContext(nodeId, prompt);
        } catch (error) {
            if (scopeValid()) options.message.error(error instanceof Error ? error.message : "参考素材无法读取");
            return;
        }
        if (!scopeValid()) return;
        const effectivePrompt = generationContext.prompt.trim();
        const markSourceStatus = sourceNode?.type !== CanvasNodeType.Image;
        if (!effectivePrompt) {
            setRunningNodeId(null);
            return;
        }
        const sourceReference = sourceNode?.type === CanvasNodeType.Image && (sourceNode.metadata?.content || sourceNode.metadata?.mediaId) ? sourceNodeReferenceImages(sourceNode, options.maskResources) : [];
        const referenceImages = sourceReference.length ? sourceReference : generationContext.referenceImages;
        if (mode === "image") {
            if (!checkCapability(referenceImages.length ? "imageEdit" : "image", generationConfig)) return;
            const referenceError = referenceImages.length ? imageEditReferenceError(referenceImages, options.getImageModelSchema?.(generationConfig.imageProviderId)) : undefined;
            if (referenceError) {
                options.message.error(referenceError);
                return;
            }
        }
        if (mode === "video") {
            const videos = generationContext.referenceVideos || [];
            const schema = options.getVideoModelStatus?.()?.videoModels?.find((model) => model.id === generationConfig.videoProviderId)?.videoRequestSchema;
            try {
                validateVideoGeneration(
                    generationConfig,
                    referenceImages,
                    videos.map((video) => video.mediaId || ""),
                    schema,
                );
                if (videos.some(video => !video.mediaId)) throw new Error("参考视频尚未上传完成");
                const minDuration = schema?.minReferenceVideoDuration ?? 0;
                if (minDuration > 0 && videos.some(({ duration }) => typeof duration === "number" && duration > 0 && duration < minDuration)) throw new Error(`每段参考视频至少需要 ${minDuration} 秒`);
                const maxDuration = schema?.maxReferenceVideoDuration ?? 15;
                const total = videos.reduce((seconds, video) => seconds + (video.duration || 0), 0);
                if (maxDuration > 0 && total > maxDuration) throw new Error(`参考视频累计不超过 ${maxDuration} 秒`);
                const range = schema?.referenceVideoTotalDuration;
                if (range && videos.length > 0 && videos.every(({ duration }) => typeof duration === "number" && duration > 0)) {
                    const roundingTolerance = 1e-9;
                    if (total <= range.minExclusive + roundingTolerance || total >= range.maxExclusive - roundingTolerance) {
                        throw new Error(`参考视频总时长须大于 ${range.minExclusive} 秒且小于 ${range.maxExclusive} 秒`);
                    }
                }
            } catch (error) {
                options.message.error(error instanceof Error ? error.message : "视频参数无效");
                return;
            }
        }
        setRunningNodeId(nodeId);
        let pendingChildIds: string[] = [];
        let submissionStarted = false;
        if (markSourceStatus) options.setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, prompt, status: NODE_STATUS_LOADING, errorDetails: undefined } } : node)));
        try {
            if (mode === "image") {
                const count = getGenerationCount(generationConfig.count);
                const isConfigNode = sourceNode?.type === CanvasNodeType.Config;
                const isImageNode = sourceNode?.type === CanvasNodeType.Image;
                const isEmptyImageNode = isImageNode && !hasCanvasImage(sourceNode);
                const generationMetadata = buildImageGenerationMetadata(referenceImages.length ? "edit" : "generation", generationConfig, count, referenceImages, imageModelName(generationConfig));
                const parentConfig = NODE_DEFAULT_SIZE[isConfigNode ? CanvasNodeType.Config : isImageNode ? CanvasNodeType.Image : CanvasNodeType.Text];
                const imageConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
                const parentPosition = sourceNode?.position || { x: 0, y: 0 };
                const rootId = isEmptyImageNode ? nodeId : options.createId();
                const childIds = count > 1 ? Array.from({ length: count }, () => options.createId()) : [];
                const targetIds = count > 1 ? childIds : [rootId];
                pendingChildIds = isEmptyImageNode ? childIds : [rootId, ...childIds];
                const rootNode: CanvasNodeData = {
                    id: rootId,
                    type: CanvasNodeType.Image,
                    title: effectivePrompt.slice(0, 32) || "Generated Image",
                    position: { x: isEmptyImageNode ? parentPosition.x : parentPosition.x + parentConfig.width + 96, y: parentPosition.y + parentConfig.height / 2 - imageConfig.height / 2 },
                    width: isEmptyImageNode ? sourceNode?.width || imageConfig.width : imageConfig.width,
                    height: isEmptyImageNode ? sourceNode?.height || imageConfig.height : imageConfig.height,
                    metadata: {
                        prompt: effectivePrompt,
                        status: NODE_STATUS_LOADING,
                        isBatchRoot: count > 1,
                        batchChildIds: count > 1 ? childIds : undefined,
                        batchUsesReferenceImages: referenceImages.length > 0,
                        ...generationMetadata,
                        imageBatchExpanded: count > 1 ? true : undefined,
                    },
                };
                const childNodes = childIds.map(
                    (id, index): CanvasNodeData => ({
                        id,
                        type: CanvasNodeType.Image,
                        title: effectivePrompt.slice(0, 32) || "Generated Image",
                        position: { x: rootNode.position.x + rootNode.width + 120 + (index % 2) * (imageConfig.width + 36), y: rootNode.position.y + Math.floor(index / 2) * (imageConfig.height + 36) },
                        width: imageConfig.width,
                        height: imageConfig.height,
                        metadata: { prompt: effectivePrompt, status: NODE_STATUS_LOADING, batchRootId: count > 1 ? rootId : undefined, ...generationMetadata },
                    }),
                );
                const batchConnections = [...(isEmptyImageNode ? [] : [createConnection(nodeId, rootId)]), ...childIds.map((childId) => createConnection(rootId, childId))];
                options.setNodes((prev) => [
                    ...prev.map((node) =>
                        node.id !== nodeId
                            ? node
                            : isConfigNode
                              ? { ...node, metadata: { ...node.metadata, prompt, status: NODE_STATUS_SUCCESS, errorDetails: undefined } }
                              : isEmptyImageNode
                                ? { ...node, position: rootNode.position, width: rootNode.width, height: rootNode.height, title: rootNode.title, metadata: { ...withoutLegacyModel(node.metadata), ...rootNode.metadata, errorDetails: undefined } }
                                : isImageNode
                                  ? { ...node, metadata: { ...node.metadata, prompt: effectivePrompt, status: NODE_STATUS_SUCCESS, errorDetails: undefined } }
                                  : {
                                        ...node,
                                        type: CanvasNodeType.Text,
                                        title: prompt.slice(0, 32) || "Prompt",
                                        width: parentConfig.width,
                                        height: parentConfig.height,
                                        metadata: { ...node.metadata, content: prompt, prompt, status: NODE_STATUS_SUCCESS, fontSize: 14, errorDetails: undefined },
                                    },
                    ),
                    ...(isEmptyImageNode ? [] : [rootNode]),
                    ...childNodes,
                ]);
                options.setConnections((prev) => [...prev, ...batchConnections]);
                options.setSelectedNodeIds(new Set([nodeId]));
                options.setSelectedConnectionId(null);
                options.setDialogNodeId(nodeId);
                submissionStarted = true;
                const submissionResults = await Promise.allSettled(
                    targetIds.map((targetId) =>
                        startImageTask(targetId, rootId, (clientRequestId) =>
                            referenceImages.length
                                ? options.requestEdit({ ...generationConfig, count: "1" }, effectivePrompt, referenceImages, clientRequestId)
                                : options.requestGeneration({ ...generationConfig, count: "1" }, effectivePrompt, clientRequestId),
                        ),
                    ),
                );
                const failures = submissionResults.filter((result) => result.status === "rejected");
                if (failures.length && scopeValid()) {
                    options.message.error(failures.length === targetIds.length ? "全部图片生成失败" : "部分图片生成失败");
                }
                return;
            }

            if (mode === "video") {
                const ratioSize = nodeSizeFromRatio(generationConfig.videoSize || "", NODE_DEFAULT_SIZE[CanvasNodeType.Video].width, NODE_DEFAULT_SIZE[CanvasNodeType.Video].height);
                const spec = ratioSize ? videoNodeSize(ratioSize) : NODE_DEFAULT_SIZE[CanvasNodeType.Video];
                const isEmptyVideoNode = sourceNode?.type === CanvasNodeType.Video && !sourceNode.metadata?.content && !sourceNode.metadata?.mediaId;
                const videoId = isEmptyVideoNode ? nodeId : options.createId();
                const parent = sourceNode?.position || { x: 0, y: 0 };
                const videoNode: CanvasNodeData = {
                    id: videoId,
                    type: CanvasNodeType.Video,
                    title: effectivePrompt.slice(0, 32) || "Generated Video",
                    position: isEmptyVideoNode ? sourceNode!.position : { x: parent.x + (sourceNode?.width || spec.width) + 96, y: parent.y },
                    width: isEmptyVideoNode ? sourceNode!.width : spec.width,
                    height: isEmptyVideoNode ? sourceNode!.height : spec.height,
                    metadata: {
                        prompt: effectivePrompt,
                        status: NODE_STATUS_LOADING,
                        size: generationConfig.size,
                        seconds: generationConfig.videoSeconds,
                        vquality: generationConfig.vquality,
                        videoSize: generationConfig.videoSize,
                        generateAudio: generationConfig.generateAudio,
                        videoProviderId: generationConfig.videoProviderId,
                        references: generationContext.referenceImages.map(referenceUrl).filter((url): url is string => Boolean(url)),
                    },
                };
                pendingChildIds = [videoId];
                options.setNodes((prev) =>
                    isEmptyVideoNode
                        ? prev.map((node) => (node.id === nodeId ? { ...node, ...videoNode } : node))
                        : [...prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS } } : node)), videoNode],
                );
                if (!isEmptyVideoNode) options.setConnections((prev) => [...prev, createConnection(nodeId, videoId)]);
                const videoInputs = generationContext.referenceVideos || [];
                if (videoInputs.some((video) => !video.mediaId)) throw new Error("参考视频尚未上传完成");
                submissionStarted = true;
                await startVideoTask(
                    videoId,
                    generationConfig,
                    effectivePrompt,
                    referenceImages,
                    videoInputs.map((video) => video.mediaId!),
                );
                return;
            }

            return;
        } catch (error) {
            if (!scopeValid()) return;
            const errorDetails = error instanceof Error ? error.message : "生成失败";
            options.message.error(errorDetails);
            if (!submissionStarted) options.setNodes((prev) =>
                !scopeValid() ? prev : prev.map((node) => (node.id === nodeId || pendingChildIds.includes(node.id) ? (node.id === nodeId && !markSourceStatus ? node : { ...node, metadata: { ...node.metadata, status: NODE_STATUS_ERROR, errorDetails } }) : node)),
            );
        } finally {
            if (scopeValid() && runningNodeId === nodeId) setRunningNodeId(null);
        }
    };

    const activeRecoveryNodes = new Set<string>();
    const retryNode = async (node: CanvasNodeData, action?: GenerationRecoveryAction, confirmed = false) => {
        const recoveryKey = JSON.stringify([sessionScope(), node.id]);
        if (activeRecoveryNodes.has(recoveryKey)) return;
        activeRecoveryNodes.add(recoveryKey);
        try {
            const kind = node.type === CanvasNodeType.Video ? "video" : "image";
            const identity = taskIdentity(node.id, kind);
            const current = (nodes = options.nodesRef.current) => node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video
                ? taskCurrent(identity, nodes)
                : sessionScope() === identity.scope && nodes.some((item) => item.id === node.id && item.type === node.type);
            if (!current()) return;
            setTaskConnectionError(identity);
            const taskId = node.metadata?.[`${kind}TaskId`];
            const clientId = node.metadata?.[`${kind}TaskClientRequestId`];
            if (action !== "regenerate" && (taskId || clientId)) {
                const operation = beginTaskOperation(node.id);
                const signal = operation.controller.signal;
                try {
                    if (kind === "image") {
                        let task = taskId ? await queryTask(() => options.getImageTask(taskId, signal), signal, 2_000) : await queryTask(() => options.getImageTaskByClientRequest(clientId!, signal), signal, 2_000);
                        if (signal.aborted || !current()) return;
                        if (task.status === "paused" && action !== "reconnect") task = await options.resumeImageTask(task.id, signal);
                        if (task.status !== "failed" || action === "reconnect") { await observeImageTask(node.id, node.metadata?.batchRootId || node.id, task, identity); return; }
                    } else {
                        let task = taskId ? await queryTask(() => (options.getVideoTask || getVideoTask)(taskId, signal), signal) : await queryTask(() => (options.getVideoTaskByClientRequest || getVideoTaskByClientRequest)(clientId!, signal), signal);
                        if (signal.aborted || !current()) return;
                        if (task.status === "paused" && action !== "reconnect") task = await (options.resumeVideoTask || resumeVideoTask)(task.id, signal);
                        if (task.status !== "failed" || action === "reconnect") { await observeVideoTask(node.id, task, identity); return; }
                    }
                } catch (error) {
                    if (!signal.aborted && current()) {
                        if (error instanceof GenerationTaskQueryError) setTaskConnectionError(identity, error.message);
                        else options.message.error(error instanceof Error ? error.message : "恢复查询失败");
                    }
                    return;
                } finally { taskOperations.delete(operation); }
            }
            const replacement: GenerationTaskReplacement | undefined = taskId ? { replaceTaskId: taskId, ...(confirmed ? { confirmUncertain: true } : {}) } : undefined;
            if (node.type === CanvasNodeType.Text) {
                options.message.warning("文本节点不支持重新生成");
                return;
            }
            if (node.type === CanvasNodeType.Video && node.metadata?.videoMode === "final") {
                const config = buildGenerationConfig(options.effectiveConfig, node, options.defaultConfig);
                await startVideoTask(node.id, config, "", [], [], replacement);
                return;
            }
            const sourceNode = findRetrySourceNode(node.id, options.nodesRef.current, options.connectionsRef.current) || node;
            const batchRoot = node.metadata?.batchRootId ? options.nodesRef.current.find((item) => item.id === node.metadata?.batchRootId) : null;
            const savedImageMetadata = node.type === CanvasNodeType.Image ? { ...withoutLegacyModel(batchRoot?.metadata), ...withoutLegacyModel(node.metadata) } : undefined;
            const hasSavedImageMetadata = Boolean(savedImageMetadata?.generationType);
            const generationConfig = {
                ...reconcileVideoConfig(buildGenerationConfig(options.effectiveConfig, hasSavedImageMetadata && savedImageMetadata ? { ...node, metadata: savedImageMetadata } : sourceNode, options.defaultConfig), options.getVideoModelStatus?.()),
                count: "1",
            };
            const context = hasSavedImageMetadata ? null : await options.hydrateGenerationContext(sourceNode.id, sourceNode.metadata?.prompt || node.metadata?.prompt || "");
            if (!current()) return;
            const prompt = (savedImageMetadata?.prompt || context?.prompt || "").trim();
            if (!prompt) {
                options.message.warning("找不到提示词，无法重试");
                return;
            }
            const useReferenceImages = savedImageMetadata?.generationType ? savedImageMetadata.generationType === "edit" : Boolean(context?.referenceImages.length);
            const retryCapability = node.type === CanvasNodeType.Video ? "video" : node.type === CanvasNodeType.Image ? (useReferenceImages ? "imageEdit" : "image") : null;
            if (retryCapability && !checkCapability(retryCapability, generationConfig)) return;
            const retryReferenceImages =
                hasSavedImageMetadata && savedImageMetadata
                    ? await resolveMetadataReferences(savedImageMetadata)
                    : useReferenceImages
                      ? context?.referenceImages.length
                          ? context.referenceImages
                          : sourceNodeReferenceImages(batchRoot || sourceNode, options.maskResources)
                      : [];
            if (!current()) return;
            if (useReferenceImages && !retryReferenceImages) {
                missingReference(node.id);
                return;
            }
            if (node.type === CanvasNodeType.Image && useReferenceImages) {
                const referenceError = imageEditReferenceError(retryReferenceImages || [], options.getImageModelSchema?.(generationConfig.imageProviderId));
                if (referenceError) {
                    options.message.error(referenceError);
                    return;
                }
            }
            setRunningNodeId(node.id);
            options.setNodes((prev) => !current(prev) ? prev : prev.map((item) => (item.id === node.id ? { ...item, metadata: { ...withoutLegacyModel(item.metadata), status: NODE_STATUS_LOADING, errorDetails: undefined } } : item)));
            let submissionStarted = false;
            try {
                if (node.type === CanvasNodeType.Video) {
                    submissionStarted = true;
                    await startVideoTask(
                        node.id,
                        generationConfig,
                        prompt,
                        retryReferenceImages || [],
                        (context?.referenceVideos || []).map((video) => {
                            if (!video.mediaId) throw new Error("请先上传参考视频");
                            return video.mediaId;
                        }),
                        replacement,
                    );
                    return;
                }
                const generationMetadata = savedImageMetadata?.generationType
                    ? {
                          ...buildImageGenerationMetadata(savedImageMetadata.generationType, generationConfig, savedImageMetadata.count || 1, [], savedImageMetadata.imageProviderName),
                          references: savedImageMetadata.references,
                          ...(savedImageMetadata.maskId ? { maskId: savedImageMetadata.maskId, sourceNodeId: savedImageMetadata.sourceNodeId } : {}),
                      }
                    : buildImageGenerationMetadata(useReferenceImages ? "edit" : "generation", generationConfig, 1, retryReferenceImages || [], imageModelName(generationConfig));
                options.setNodes((prev) => !current(prev) ? prev : prev.map((item) => (item.id === node.id ? { ...item, type: CanvasNodeType.Image, metadata: { ...withoutLegacyModel(item.metadata), prompt, ...generationMetadata } } : item)));
                submissionStarted = true;
                await startImageTask(node.id, node.metadata?.batchRootId || node.id, (clientRequestId) =>
                    useReferenceImages ? options.requestEdit(generationConfig, prompt, retryReferenceImages || [], clientRequestId, replacement) : options.requestGeneration(generationConfig, prompt, clientRequestId, replacement),
                );
            } catch (error) {
                if (sessionScope() !== identity.scope) return;
                const errorDetails = error instanceof Error ? error.message : "生成失败";
                options.message.error(errorDetails);
                if (!submissionStarted) options.setNodes((prev) => !current(prev) ? prev : prev.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails } } : item)));
            } finally {
                if (sessionScope() === identity.scope && runningNodeId === node.id) setRunningNodeId(null);
            }
        } finally { activeRecoveryNodes.delete(recoveryKey); }
    };

    const generateImageFromTextNode = (node: CanvasNodeData) => {
        const prompt = (node.metadata?.content || node.metadata?.prompt || "").trim();
        if (!prompt) {
            options.message.warning("文本节点为空，无法生图");
            return;
        }
        const sourceNode = options.nodesRef.current.find((item) => item.id === node.id);
        if (!sourceNode) return;
        const nodeSize = getNodeSpec(CanvasNodeType.Config);
        const configNode = options.createConfigNode(
            { x: sourceNode.position.x + sourceNode.width + 96 + nodeSize.width / 2, y: sourceNode.position.y + sourceNode.height / 2 },
            {
                prompt: "",
                size: options.effectiveConfig.size,
                resolution: options.effectiveConfig.resolution,
                count: Number(options.effectiveConfig.count) || 1,
            },
        );
        const nextNodes = options.nodesRef.current.map((item) => (item.id === sourceNode.id ? { ...item, metadata: { ...item.metadata, content: prompt, prompt, status: NODE_STATUS_SUCCESS } } : item)).concat(configNode);
        const nextConnections = [...options.connectionsRef.current, createConnection(sourceNode.id, configNode.id)];
        options.nodesRef.current = nextNodes;
        options.connectionsRef.current = nextConnections;
        options.setNodes(nextNodes);
        options.setConnections(nextConnections);
        options.setSelectedNodeIds(new Set([configNode.id]));
        options.setSelectedConnectionId(null);
        options.setDialogNodeId(configNode.id);
    };
    const clearRunningNode = (nodeIds?: Set<string>) => {
        if (!runningNodeId || (nodeIds && !nodeIds.has(runningNodeId))) return;
        setRunningNodeId(null);
    };

    return {
        getImageResultState,
        getTaskConnectionError,
        stopTaskObservations,
        get runningNodeId() {
            return runningNodeId;
        },
        updateOptions(next) {
            options = next;
            imageResultStates.forEach((state, id) => {
                if (!taskCurrent(state.identity, options.nodesRef.current, state.task)) imageResultStates.delete(id);
            });
        },
        generateNode,
        generateFinalVideo,
        retryNode,
        generateImageFromTextNode,
        generateAngleNode,
        resumePendingImageTasks,
        clearRunningNode,
    };
}

export type UseCanvasGenerationOptions = Omit<CanvasGenerationControllerOptions, "setRunningNodeId">;

export function useCanvasGeneration(options: UseCanvasGenerationOptions) {
    const [runningNodeId, setRunningNodeId] = useState<string | null>(null);
    const [, onImageResultStateChange] = useReducer((version: number) => version + 1, 0);
    const controllerRef = useRef<CanvasGenerationController | null>(null);
    const controllerOptions = { ...options, setRunningNodeId, onImageResultStateChange };
    if (!controllerRef.current) controllerRef.current = createCanvasGenerationController(controllerOptions);
    else controllerRef.current.updateOptions(controllerOptions);
    const controller = controllerRef.current;
    useEffect(() => {
        controller.stopTaskObservations();
    });
    useEffect(() => {
        const stop = () => controller.stopTaskObservations(true);
        const restore = (event: PageTransitionEvent) => {
            if (event.persisted) controller.resumePendingImageTasks();
        };
        window.addEventListener("pagehide", stop);
        window.addEventListener("pageshow", restore);
        return () => {
            window.removeEventListener("pagehide", stop);
            window.removeEventListener("pageshow", restore);
            stop();
        };
    }, [controller]);
    return {
        runningNodeId,
        getImageResultState: controller.getImageResultState,
        getTaskConnectionError: controller.getTaskConnectionError,
        generateNode: controller.generateNode,
        generateFinalVideo: controller.generateFinalVideo,
        retryNode: controller.retryNode,
        generateImageFromTextNode: controller.generateImageFromTextNode,
        generateAngleNode: controller.generateAngleNode,
        resumePendingImageTasks: controller.resumePendingImageTasks,
        clearRunningNode: controller.clearRunningNode,
    };
}

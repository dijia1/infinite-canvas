import { imageStorageKeyForMedia } from "@/services/image-storage";
import type { PrivateFolder, PrivateFolderList, PrivateImage, PrivateImageList } from "@/services/api/private-images";
import type { Asset, PrivateAssetFolder } from "./asset-types";

function sourceLabel(image: PrivateImage) {
    if (image.receivedFromShare) return "来自分享";
    if (image.source === "generated") return "AI 生成";
    return "我的上传";
}

function toFolder(folder: PrivateFolder): PrivateAssetFolder {
    return {
        id: folder.id,
        name: folder.title,
        parentId: folder.parentId || undefined,
        createdAt: folder.createdAt,
        updatedAt: folder.createdAt,
    };
}

export function privateCatalogToAssetState(images: PrivateImageList, folders: PrivateFolderList): { assets: Asset[]; folders: PrivateAssetFolder[] } {
    return {
        folders: folders.items.map(toFolder),
        assets: images.items.map((image): Asset => ({
            id: image.id,
            kind: image.contentType.startsWith("video/") ? "video" as const : "image" as const,
            title: image.title,
            coverUrl: "",
            tags: [],
            source: sourceLabel(image),
            folderId: image.folderId || undefined,
            data: image.contentType.startsWith("video/") ? {
                url: "", width: image.width, height: image.height, bytes: image.bytes, mimeType: image.contentType, duration: image.duration,
            } : {
                dataUrl: "", storageKey: imageStorageKeyForMedia(image.id), width: image.width, height: image.height, bytes: image.bytes, mimeType: image.contentType,
            },
            metadata: {
                mediaId: image.id,
                mediaSource: image.source,
                ...(image.receivedFromShare ? { receivedFromShare: true } : {}),
                ...(image.expiresAt ? { expiresAt: image.expiresAt } : {}),
                uploadState: "uploaded",
            },
            createdAt: image.createdAt,
            updatedAt: image.createdAt,
        } as Asset)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    };
}

export type AssetKind = "text" | "image" | "video";
export type PrivateAssetFolder = {
    id: string;
    name: string;
    parentId?: string;
    createdAt: string;
    updatedAt: string;
};
export type TextAsset = AssetBase<"text"> & { data: { content: string } };
export type ImageAsset = AssetBase<"image"> & { data: { dataUrl: string; storageKey?: string; width: number; height: number; bytes: number; mimeType: string } };
export type VideoAsset = AssetBase<"video"> & { data: { url: string; storageKey?: string; width: number; height: number; bytes: number; mimeType: string; duration?: number } };
export type MediaAsset = ImageAsset | VideoAsset;
export type Asset = TextAsset | ImageAsset | VideoAsset;

type AssetBase<T extends AssetKind> = {
    id: string;
    kind: T;
    title: string;
    coverUrl: string;
    tags: string[];
    source?: string;
    note?: string;
    folderId?: string;
    createdAt: string;
    updatedAt: string;
    metadata?: Record<string, unknown>;
};
